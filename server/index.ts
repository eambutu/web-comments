import express from 'express';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { createReviewServer } from './review';
import { ImportAudit, ImportError, importDocument } from './import-document';
import { archivePolicy, figurePolicy, videoPath } from '../shared/article-archive';
import { upload } from '../shared/snapshot-storage';
import { articleModes } from '../shared/article-mode';

function env(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`Set ${key} before starting Web Comments.`);
  return value;
}
const origin = new URL(process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL || env('PUBLIC_ORIGIN')).origin;
const supabaseUrl = new URL(env('SUPABASE_URL')).origin;
const publishableKey = env('SUPABASE_PUBLISHABLE_KEY');
const clientId = process.env.MCP_OAUTH_CLIENT_ID || null;
const articleMode=z.enum(articleModes).default('both').parse(process.env.ARTICLE_LAYOUT_MODE);
const authOptions = {persistSession:false,autoRefreshToken:false};
const publicDb = createClient(supabaseUrl,publishableKey,{auth:authOptions});
const accountInput = z.object({
  login:z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{2,31}$/),
  password:z.string().min(1).refine(value => Buffer.byteLength(value,'utf8') <= 72),
});

const app = express();
app.disable('x-powered-by');
app.use(express.json({limit:'256kb'}));

const metadata = {
  resource: origin + '/mcp',
  authorization_servers: [supabaseUrl + '/auth/v1'],
  bearer_methods_supported: ['header'],
};
app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (_req,res) => res.json(metadata));
app.get('/healthz', async (_req,res) => {
  const {data,error} = await publicDb.rpc('wc_public_health').abortSignal(AbortSignal.timeout(5000));
  if (data !== true || error) {
    console.warn('Database readiness check failed',error?.code ?? '');
    res.status(503).json({ok:false});
    return;
  }
  res.json({ok:true});
});
app.get('/config.json', (_req,res) => {
  res.set('Cache-Control','no-store');
  res.json({supabaseUrl,publishableKey,origin,clientId,articleMode});
});
// Keep older clients able to sign into accounts created with usernames.
app.post('/auth/username-login', async (req,res) => {
  res.set('Cache-Control','no-store');
  const input = accountInput.safeParse(req.body);
  if (!input.success) {
    res.status(400).json({error:'Invalid username or password.'});
    return;
  }
  const response = await fetch(supabaseUrl+'/functions/v1/web-comments-enroll',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'username-login',...input.data}),signal:AbortSignal.timeout(15000),
  }).catch(() => null);
  if (response?.status === 200) {
    const tokens = await response.json().catch(() => null);
    if (typeof tokens?.access_token === 'string' && typeof tokens?.refresh_token === 'string') {
      res.json({access_token:tokens.access_token,refresh_token:tokens.refresh_token});
      return;
    }
  } else if (response?.status === 401) {
    res.status(401).json({error:'Invalid username or password.'});
    return;
  } else if (response?.status === 429) {
    res.status(429).json({error:'Too many attempts. Try again in a few minutes.'});
    return;
  }
  res.status(502).json({error:'Sign-in is temporarily unavailable. Try again shortly.'});
});
const activeImports=new Set<string>();
app.post('/api/import', async (req,res) => {
  res.set('Cache-Control','no-store');
  const token=req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token || token.length>16000) {
    res.status(401).json({error:'Sign in to import a document.'});
    return;
  }
  const {data:{user}}=await publicDb.auth.getUser(token);
  if (!user || user.is_anonymous || !user.email_confirmed_at) {
    res.status(401).json({error:'Sign in with a confirmed email to import a document.'});
    return;
  }
  const input=z.object({url:z.string().trim().min(1).max(2048),mode:z.enum(articleModes).optional(),
    archive:z.boolean().optional()}).safeParse(req.body);
  if (!input.success) {
    res.status(400).json({error:'Enter a public article or PDF link.'});
    return;
  }
  if (activeImports.has(user.id) || activeImports.size>=4) {
    res.status(429).json({error:'An import is already in progress. Try again in a moment.'});
    return;
  }
  activeImports.add(user.id);
  // One log line per import names each asset that was not saved and why. It holds
  // only public asset URLs and failure codes, never the account or document text.
  const audit=new ImportAudit();
  const started=Date.now();
  const cpu=process.cpuUsage();
  let outcome='error';
  try {
    // Older clients requested the second representation with archive:true.
    const requested=input.data.mode ?? (input.data.archive?'both':'reader');
    const result=await audit.time('import',importDocument(input.data.url,articleMode==='both'?requested:articleMode,audit));
    outcome=result.kind;
    if (result.kind==='pdf') {
      res.type('application/pdf').set('X-Web-Comments-Source',result.url).send(result.body);
    } else {
      const {videoFiles,...snapshot}=result;
      if (videoFiles?.length) {
        const db=createClient(supabaseUrl,publishableKey,{
          auth:authOptions,global:{headers:{Authorization:'Bearer '+token}},
        });
        try {
          await audit.time('videoUpload',(async ()=>{
            for (const {video,body} of videoFiles) await upload(db,videoPath(user.id,video.digest),body,'video/mp4');
          })());
        } catch {
          throw new ImportError('Could not save the private video attachments. Try importing the link again.',502);
        }
      }
      const json=JSON.stringify(snapshot);
      audit.timing.responseBytes=Buffer.byteLength(json);
      res.type('application/json').send(json);
    }
  } catch (error) {
    if (!(error instanceof ImportError)) throw error;
    outcome=error.reason;
    res.status(error.status).json({error:error.message});
  } finally {
    activeImports.delete(user.id);
    const used=process.cpuUsage(cpu);
    audit.timing.cpu=Math.round((used.user+used.system)/1000);
    logImport(input.data.url,outcome,Date.now()-started,audit);
  }
});
function logImport(url:string,outcome:string,ms:number,audit:ImportAudit) {
  let source='(invalid URL)';
  try { const parsed=new URL(url);source=parsed.origin+parsed.pathname; } catch {}
  const missing=audit.assets.filter(asset=>asset.outcome==='missing')
    .map(({layout,kind,code,source,detail})=>({layout,kind,code,source,detail:detail.slice(0,160)}));
  const saved=audit.assets.filter(asset=>asset.outcome==='saved').length;
  console.log('import '+JSON.stringify({source,outcome,ms,timing:audit.timing,hosts:audit.hosts,saved,
    missing:missing.slice(0,40),missingCount:missing.length,errors:audit.errors}));
}
app.use('/assets', express.static(fileURLToPath(new URL('./web/assets/',import.meta.url))));
app.get('/archive-frame',(_req,res)=>{
  res.set('Content-Security-Policy',archivePolicy+"; sandbox allow-same-origin; frame-ancestors 'self'");
  res.set('Referrer-Policy','no-referrer');
  res.type('html').send('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
});
// Script-drawn figures from saved layouts run here: an opaque origin with no network
// access. The library posts one figure's markup, CSS and script after the frame loads.
const figureFrame='<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}'+
  '[data-wc-ancestor]{margin:0!important;padding:0!important;border:0!important;max-width:none!important;width:auto!important;'+
  'display:block!important;position:static!important}[data-wc-host]{margin:0!important}</style></head><body><script>'+
  'addEventListener("message",function start(event){'+
  'if(event.source!==parent||!event.data||typeof event.data.script!=="string")return;removeEventListener("message",start);'+
  'var d=event.data;document.documentElement.className=d.htmlClass;document.body.className=d.bodyClass;'+
  'var style=document.createElement("style");style.textContent=d.css;document.head.prepend(style);'+
  'document.body.innerHTML=d.markup;'+
  'var report=function(){parent.postMessage({wcFigure:d.token,height:Math.ceil(document.body.getBoundingClientRect().height)},"*")};'+
  'new ResizeObserver(report).observe(document.body);'+
  'var script=document.createElement("script");script.textContent=d.script;document.body.appendChild(script);report();'+
  '});</script></body></html>';
app.get('/figure-frame',(_req,res)=>{
  res.set('Content-Security-Policy',figurePolicy+"; sandbox allow-scripts; frame-ancestors 'self'");
  res.set('Referrer-Policy','no-referrer');
  res.set('Cache-Control','public, max-age=3600');
  res.type('html').send(figureFrame);
});
app.get('/downloads/chrome-extension.zip', (_req,res) => {
  res.download(fileURLToPath(new URL('./web/chrome-extension.zip',import.meta.url)),'web-comments-chrome-extension.zip');
});
app.get(['/oauth/consent','/library','/playground','/signup','/sign-in','/extension/sign-in','/p/:id','/'], (req,res) => {
  if (/\/(?:sign-in|signup)\/?$/.test(req.path)) res.set('Cache-Control','no-store');
  const realtime = supabaseUrl.replace(/^http(s?):/, 'ws$1:');
  const path=req.path.replace(/\/$/,'');
  const images=path==='/library'?"img-src data:; frame-src 'self'; ":'';
  res.set('Content-Security-Policy', `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; worker-src 'self'; ${images} connect-src ${supabaseUrl} ${realtime} 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
  res.set('Referrer-Policy','no-referrer');
  const page=path==='/library'?'library.html':path==='/playground'?'playground.html':'index.html';
  res.sendFile(fileURLToPath(new URL('./web/'+page,import.meta.url)));
});

app.all('/mcp', async (req,res) => {
  if (!clientId) {
    res.status(503).json({error:'The ChatGPT OAuth connection has not been configured.'});
    return;
  }
  const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  const supabase = createClient(supabaseUrl,publishableKey,{
    auth:authOptions,
    global:{headers:{Authorization:`Bearer ${token ?? ''}`}},
  });
  const auth = token ? await supabase.auth.getClaims(token) : null;
  const claims = auth?.data?.claims;
  const user = claims && token && claims.client_id === clientId ? (await supabase.auth.getUser(token)).data.user : null;
  if (!user || claims?.client_id !== clientId
      || claims?.iss !== supabaseUrl + '/auth/v1' || claims?.role !== 'authenticated'
      || claims?.aud !== 'authenticated' || claims?.sub !== user.id) {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
    res.status(401).json({error:'A Web Comments OAuth token for the configured client is required.'});
    return;
  }
  const server = createReviewServer(supabase,origin);
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  res.on('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req,res,req.body);
});
app.use(((error,_req,res,_next) => {
  console.error('Web Comments request failed',error.code ?? error.status ?? 'unknown');
  if (!res.headersSent) res.status(500).json({error:'Web Comments could not complete this request.'});
}) satisfies express.ErrorRequestHandler);
app.listen(Number(process.env.PORT ?? 8787),'0.0.0.0',() => {
  // The CPU quota explains import times on small instances.
  const quota=(()=>{ try { return readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(); } catch { return 'unknown'; } })();
  console.log('Web Comments is ready. Article layout mode is '+articleMode+'. CPUs '+availableParallelism()+', cgroup cpu.max '+quota+'.');
});
