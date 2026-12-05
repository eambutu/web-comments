import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseHTML } from 'linkedom';
import { chromium, devices } from 'playwright-core';

// Screenshots of the two top-control prototypes (?topbar=bar and ?topbar=autohide) on a desktop window and a phone,
// against the same local stand-in for Supabase as scripts/mobile-tour.mjs. Articles come from `npm run import:preview`:
//   npm run import:preview -- --out /tmp/previews URL [URL ...]
//   npm run build && node scripts/topbar-tour.mjs --previews /tmp/previews --out dist/topbar-tour
const {values}=parseArgs({options:{
  previews:{type:'string',default:'dist/import-previews'},
  out:{type:'string',default:'dist/topbar-tour'},
  browser:{type:'string'},
}});
const out=resolve(values.out);
await rm(out,{recursive:true,force:true});
await mkdir(out,{recursive:true});
const digest=value=>createHash('sha256').update(value).digest('hex');

// Saved layouts from the import previews.
const report=JSON.parse(await readFile(join(values.previews,'report.json'),'utf8')).filter(row=>row.page);
const owner=randomUUID();
const pages=[];
for (const [index,row] of report.entries()) {
  const html=await readFile(join(values.previews,row.page),'utf8');
  const archive=JSON.stringify(JSON.parse(html.match(/<script id="snapshot" type="application\/json">([\s\S]*?)<\/script>/)[1]).archive);
  const text=parseHTML(JSON.parse(archive).html).document.body?.textContent || row.title;
  const markup='<p>'+row.title+'</p>';
  pages.push({id:randomUUID(),version:randomUUID(),kind:'html',source:row.source,title:row.title,archive,text,markup,
    importedAt:new Date(Date.now()-index*86400000-3600000).toISOString(),
    fingerprint:digest(JSON.stringify([digest(text),'html',true,'',null,digest(markup),digest(archive)]))});
}
if (values.pdf) {
  const bytes=await readFile(values.pdf);
  const hash=digest(bytes);
  pages.push({id:randomUUID(),version:randomUUID(),kind:'pdf',source:'https://arxiv.org/pdf/1706.03762',title:'Attention Is All You Need',
    bytes,text:'pdf',markup:null,pdfPath:owner+'/'+hash+'.pdf',importedAt:new Date(Date.now()-9*86400000).toISOString(),
    fingerprint:digest(JSON.stringify([digest('pdf'),'pdf',true,'',hash]))});
}
if (!pages.length) throw Error('No saved layouts in '+values.previews+'. Run npm run import:preview first.');

const state={threads:[],messages:[],summaries:[],prompt:null,requestedAt:null};
const row=page=>({page_id:page.id,version_id:page.version,owner,title:null,imported_at:page.importedAt,folder_id:null,
  wc_pages:{source_url:page.source},snapshot_html:page.markup,
  wc_versions:{title:page.title,kind:page.kind,complete:true,extraction_note:'',content_hash:digest(page.text),inline_text:page.text,
    text_path:null,pdf_path:page.pdfPath ?? null,fingerprint:page.fingerprint}});
const param=(address,name)=>(address.searchParams.get(name) ?? '').replace(/^eq\./,'');

const socket=createServer();
socket.listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port;
const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','inherit'],
  env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'local-fixture'}});
process.on('exit',()=>service.kill());
process.on('uncaughtException',error=>{console.error(error);process.exit(1);});
process.on('unhandledRejection',error=>{console.error(error);process.exit(1);});
await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');})]);

const exp=Math.floor(Date.now()/1000)+3600;
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',app_metadata:{provider:'email'},user_metadata:{}};
const session={access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user};

async function backend(page,{signedIn=true}={}) {
  if (signedIn) await page.addInitScript(value=>localStorage.setItem('sb-127-auth-token',JSON.stringify(value)),session);
  await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
  await page.route('**/*',async route=>{
    const req=route.request(),address=new URL(req.url()),path=address.pathname;
    const json=(data,status=200)=>route.fulfill({status,json:data});
    if (address.origin!==origin) return route.abort();
    if (path==='/auth/v1/user') return signedIn?json(user):json({message:'no session'},401);
    if (path==='/api/icons') return json({icons:{}});
    if (path==='/rest/v1/wc_library') {
      const id=param(address,'page_id');
      return json(id?pages.filter(page=>page.id===id).map(row):pages.map(row));
    }
    if (path==='/rest/v1/wc_folders') return json([]);
    if (path.startsWith('/storage/v1/object/')) {
      const page=pages.find(page=>path.includes(page.fingerprint) || page.pdfPath && path.endsWith(page.pdfPath));
      if (!page) return json({error:'not found'},404);
      return page.kind==='pdf'?route.fulfill({status:200,body:page.bytes,contentType:'application/pdf'})
        :route.fulfill({status:200,body:page.archive,contentType:'application/json'});
    }
    if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
    if (path==='/rest/v1/wc_pages') {
      const source=param(address,'source_url'),id=param(address,'id');
      const page=pages.find(page=>page.source===source || page.id===id) ?? pages[0];
      return json([{id:page.id,latest_version:page.version,summary_requested_at:state.requestedAt}]);
    }
    if (path==='/rest/v1/wc_summaries') {
      const id=param(address,'page_id');
      return json(state.summaries.filter(summary=>!id || summary.page_id===id).slice(-1));
    }
    if (path==='/rest/v1/wc_summary_settings') return json(state.prompt?[{prompt:state.prompt}]:[]);
    if (path==='/rest/v1/wc_threads') {
      const id=param(address,'page_id'),onSummary=address.searchParams.get('summary_id')==='not.is.null';
      return json(state.threads.filter(thread=>(!id || thread.page_id===id) && (!onSummary || thread.summary_id)));
    }
    if (path==='/rest/v1/wc_messages') {
      const id=param(address,'page_id');
      return json(state.messages.filter(message=>!id || message.page_id===id));
    }
    if (path==='/rest/v1/rpc/wc_capture' || path==='/rest/v1/rpc/wc_save_import') {
      const input=req.postDataJSON(),page=pages.find(page=>page.source===input.source) ?? pages[0];
      return json({page_id:page.id,version_id:page.version});
    }
    if (path==='/rest/v1/rpc/wc_add_message' || path==='/rest/v1/rpc/wc_add_summary_comment') {
      const input=req.postDataJSON();
      let thread=input.thread;
      const pageId=input.page ?? state.summaries.find(summary=>summary.id===input.summary)?.page_id;
      if (!thread) {
        thread=randomUUID();
        state.threads.push({id:thread,page_id:pageId,version_id:input.version,summary_id:input.summary ?? null,anchor:input.selection,
          resolved:false,created_at:new Date().toISOString()});
      }
      state.messages.push({id:input.message_id,thread_id:thread,page_id:pageId,body:input.message,role:'user',question:true,
        reply_to:null,ai_requested:input.ask_ai,created_at:new Date().toISOString()});
      return json(input.message_id);
    }
    if (path==='/rest/v1/rpc/wc_set_summary_prompt') {state.prompt=req.postDataJSON().prompt || null;return json(null);}
    if (path==='/rest/v1/rpc/wc_request_summary') {state.requestedAt=new Date(Date.now()+1000).toISOString();return json(null);}
    if (path==='/rest/v1/rpc/wc_set_resolved') {
      const input=req.postDataJSON();
      for (const thread of state.threads) if (thread.id===input.thread) thread.resolved=input.state;
      return json(null);
    }
    if (path.startsWith('/rest/v1/rpc/')) return json(null);
    return route.continue();
  });
}

const browser=await chromium.launch({headless:true,executablePath:values.browser ?? process.env.CHROMIUM_PATH});
const phone=(({defaultBrowserType,...device})=>({...device,viewport:{width:390,height:740}}))(devices['iPhone 13']);
const desktop={viewport:{width:1280,height:800},deviceScaleFactor:2};
const html=pages.filter(page=>page.kind==='html');

async function visit(device,mode,run) {
  const context=await browser.newContext(device);
  const page=await context.newPage();
  page.setDefaultTimeout(15000);
  await backend(page);
  const shot=async name=>{await page.waitForTimeout(450);await page.screenshot({path:join(out,name+'.png')});console.log('  '+name);};
  const open=async entry=>{
    await page.goto(origin+'/library?topbar='+mode+'&document='+entry.id);
    await page.locator('[data-web-comments-layer]').waitFor({state:'attached'}).catch(()=>{});
    await page.waitForTimeout(900);
  };
  const scroll=async pixels=>{
    await page.evaluate(pixels=>{
      const frame=document.querySelector('iframe.article-archive');
      (frame?.contentWindow ?? window).scrollBy({top:pixels});
    },pixels);
    await page.waitForTimeout(500);
  };
  try {await run({page,shot,open,scroll});}
  finally {await context.close();}
}

for (const [index,entry] of html.entries()) {
  const n=index+1;
  console.log(entry.title);
  // Auto-hide on a desktop window: shown on arrival (which is how every page looks today), hidden while reading,
  // back when the pointer nears the top.
  await visit(desktop,'autohide',async({page,shot,open,scroll})=>{
    await page.mouse.move(640,500);
    await open(entry);
    await shot(`desktop-${n}-0-today`);
    await page.waitForTimeout(1800);
    await shot(`desktop-${n}-A1-autohide-reading`);
    await page.mouse.move(640,300);await page.mouse.move(640,24,{steps:6});
    await shot(`desktop-${n}-A2-autohide-pointer-at-top`);
    await page.mouse.move(640,500,{steps:4});await page.waitForTimeout(900);
    await scroll(900);
    await shot(`desktop-${n}-A3-autohide-scrolled`);
  });
  await visit(desktop,'bar',async({page,shot,open,scroll})=>{
    await page.mouse.move(640,500);
    await open(entry);
    await page.waitForTimeout(1200);
    await shot(`desktop-${n}-B1-bar`);
    await scroll(900);
    await shot(`desktop-${n}-B2-bar-scrolled`);
  });
  await visit(phone,'autohide',async({page,shot,open,scroll})=>{
    await open(entry);
    await page.waitForTimeout(1800);
    await shot(`phone-${n}-A1-autohide-reading`);
    await scroll(700);
    await shot(`phone-${n}-A2-autohide-scrolled-down`);
    await scroll(-120);
    await shot(`phone-${n}-A3-autohide-scrolled-up`);
  });
  await visit(phone,'bar',async({page,shot,open,scroll})=>{
    await open(entry);
    await page.waitForTimeout(1200);
    await shot(`phone-${n}-B1-bar`);
    await scroll(700);
    await shot(`phone-${n}-B2-bar-scrolled`);
  });
}
await browser.close();
process.exit(0);
