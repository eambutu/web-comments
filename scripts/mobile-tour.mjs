import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseHTML } from 'linkedom';
import { chromium, devices } from 'playwright-core';

// A phone-sized tour of every web app surface, with screenshots and screen recordings,
// against a local stand-in for Supabase. Articles come from `npm run import:preview`:
//   npm run import:preview -- --out dist/import-previews URL [URL ...]
//   npm run build && node scripts/mobile-tour.mjs --previews dist/import-previews --out dist/mobile-tour [--pdf file.pdf]
const {values}=parseArgs({options:{
  previews:{type:'string',default:'dist/import-previews'},
  out:{type:'string',default:'dist/mobile-tour'},
  pdf:{type:'string'},
  browser:{type:'string'},
  only:{type:'string'},
}});
const out=resolve(values.out);
await rm(out,{recursive:true,force:true});
await mkdir(join(out,'video-raw'),{recursive:true});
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

function reply(thread,body) {
  const question=state.messages.findLast(message=>message.thread_id===thread.id && message.role==='user');
  state.messages.push({id:randomUUID(),thread_id:thread.id,page_id:thread.page_id,body,role:'assistant',question:false,reply_to:question.id,
    agent:'Claude',chat_url:'https://claude.ai/chat/fixture',created_at:new Date().toISOString()});
}

const phone=(({defaultBrowserType,...device})=>({...device,viewport:{width:390,height:740}}))(devices['iPhone 13']);
const browser=await chromium.launch({headless:true,executablePath:values.browser ?? process.env.CHROMIUM_PATH});
const shots=[];

// Records a page through the DevTools screencast and encodes the frames with the system ffmpeg,
// at their real timing, so it needs no Playwright video download.
async function record(page,name) {
  const cdp=await page.context().newCDPSession(page);
  const dir=join(out,'video-raw',name);
  await mkdir(dir,{recursive:true});
  const frames=[];
  cdp.on('Page.screencastFrame',({data,sessionId,metadata})=>{
    const file=join(dir,String(frames.length).padStart(5,'0')+'.jpg');
    frames.push({file,time:metadata.timestamp ?? Date.now()/1000});
    void writeFile(file,Buffer.from(data,'base64'));
    void cdp.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});
  });
  await cdp.send('Page.startScreencast',{format:'jpeg',quality:85,everyNthFrame:1});
  return {async stop() {
    await cdp.send('Page.stopScreencast').catch(()=>{});
    await new Promise(done=>setTimeout(done,300));
    if (frames.length<2) return;
    const list=frames.map((frame,index)=>`file '${frame.file}'\nduration ${Math.max(.02,((frames[index+1]?.time ?? frame.time+1)-frame.time)).toFixed(3)}`);
    list.push(`file '${frames.at(-1).file}'`);
    await writeFile(join(dir,'frames.txt'),list.join('\n')+'\n');
    const encode=spawn('ffmpeg',['-y','-loglevel','error','-f','concat','-safe','0','-i',join(dir,'frames.txt'),
      '-vf','scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30','-pix_fmt','yuv420p','-movflags','+faststart',join(out,name+'.mp4')],{stdio:'inherit'});
    const [code]=await once(encode,'exit');
    if (code) console.error('  ffmpeg could not encode '+name);
  }};
}

// Each flow gets its own recording. Taps draw a dot so the video shows where the finger went.
async function flow(name,run,{signedIn=true,landscape=false}={}) {
  if (values.only && !values.only.split(',').includes(name)) return;
  const size=landscape?{width:740,height:390}:phone.viewport;
  const context=await browser.newContext({...phone,viewport:size,screen:size});
  const page=await context.newPage();
  const recording=await record(page,name);
  page.setDefaultTimeout(15000);
  await backend(page,{signedIn});
  const pause=ms=>page.waitForTimeout(ms);
  const shot=async label=>{
    await pause(350);
    const file=String(shots.length+1).padStart(2,'0')+'-'+label+'.png';
    await page.screenshot({path:join(out,file)});
    shots.push(file);console.log('  '+file);
  };
  async function dot(x,y) {
    await page.evaluate(([x,y])=>{
      const mark=document.createElement('div');
      mark.style.cssText=`position:fixed;left:${x-18}px;top:${y-18}px;width:36px;height:36px;border-radius:50%;background:rgba(66,99,235,.35);`+
        'border:2px solid rgba(66,99,235,.8);z-index:2147483647;pointer-events:none;transition:opacity .5s .3s;';
      document.documentElement.append(mark);
      requestAnimationFrame(()=>requestAnimationFrame(()=>{mark.style.opacity='0';}));
      setTimeout(()=>mark.remove(),1000);
    },[x,y]);
  }
  async function tap(target) {
    let x,y;
    if (Array.isArray(target)) [x,y]=target;
    else {
      await target.scrollIntoViewIfNeeded();
      const box=await target.boundingBox();
      if (!box) throw Error('Nothing to tap');
      x=box.x+box.width/2;y=box.y+box.height/2;
    }
    await dot(x,y);
    await page.touchscreen.tap(x,y);
    await pause(500);
  }
  // Selects a phrase inside the saved layout, the way a long press and drag would.
  async function select(phrase) {
    await page.evaluate(phrase=>{
      const summary=document.querySelector('.app-summary');
      const frame=document.querySelector('iframe.article-archive');
      const doc=summary || !frame?document:frame.contentDocument;
      const walker=doc.createTreeWalker(summary ?? doc.body,NodeFilter.SHOW_TEXT);
      for (let node=walker.nextNode();node;node=walker.nextNode()) {
        const at=node.data.indexOf(phrase);
        if (at<0) continue;
        node.parentElement.scrollIntoView({block:'center'});
        const range=doc.createRange();
        range.setStart(node,at);range.setEnd(node,at+phrase.length);
        doc.getSelection().removeAllRanges();doc.getSelection().addRange(range);
        return;
      }
      throw Error('Phrase not found: '+phrase);
    },phrase);
    await pause(700);
  }
  async function scroll(pixels) {
    await page.evaluate(pixels=>{
      const frame=document.querySelector('iframe.article-archive');
      const target=frame?.contentWindow ?? document.querySelector('.app-summary') ?? window;
      target.scrollBy({top:pixels,behavior:'smooth'});
    },pixels);
    await pause(900);
  }
  async function openPage(page_) {
    await page.goto(origin+'/library?document='+page_.id);
    await page.locator('[data-web-comments-layer]').waitFor({state:'attached'}).catch(()=>{});
    await pause(2500);
  }
  const layer=page.locator('[data-web-comments-layer]');
  console.log(name);
  try {
    await run({page,shot,tap,select,scroll,pause,openPage,layer});
  } catch (error) {
    console.error('  '+name+' stopped: '+error.message.split('\n')[0]);
    await page.screenshot({path:join(out,'error-'+name+'.png')});
  } finally {
    await recording.stop();
    await context.close();
  }
}

const card=page=>page.locator('.wc-card-surface');
// An empty spot on the page near the top, clear of the card and the controls.
const away=[195,110];
const comment=async (page,tap,text)=>{
  const field=card(page).getByLabel('Comment',{exact:true});
  await field.waitFor();
  await field.pressSequentially(text,{delay:18});
  await field.press('Enter');
  await page.waitForTimeout(900);
};
const html=pages.filter(page=>page.kind==='html');
const first=html[0];

await flow('sign-in',async({page,shot})=>{
  await page.goto(origin+'/library');
  await page.getByRole('heading').first().waitFor();
  await shot('sign-in');
},{signedIn:false});

await flow('pages',async({page,shot,tap,scroll,openPage})=>{
  for (const [index,entry] of html.entries()) {
    await openPage(entry);
    await shot('page-'+(index+1)+'-top');
    if (index===0) {await scroll(700);await shot('page-1-scrolled');}
  }
  const pdf=pages.find(page=>page.kind==='pdf');
  if (pdf) {await openPage(pdf);await page.waitForTimeout(2500);await shot('pdf');}
});

await flow('drawer',async({page,shot,tap,pause,openPage})=>{
  await openPage(first);
  await tap(page.locator('.wc-drawer-tab'));
  await shot('drawer-open');
  const more=page.locator('.wc-doc-more').nth(1);
  if (await more.isVisible()) {await tap(more);await shot('drawer-row-menu');await page.keyboard.press('Escape');await pause(300);}
  else {
    // Long press is how Android opens the row menu when ⋯ is hidden; iOS has no equivalent.
    await page.locator('.wc-doc-row').nth(1).dispatchEvent('contextmenu');await pause(500);await shot('drawer-row-menu-long-press');
    await page.keyboard.press('Escape');
  }
  if (!await page.locator('.wc-drawer-import').isVisible()) await tap(page.locator('.wc-drawer-tab'));
  await page.locator('.wc-drawer-import').waitFor();
  await tap(page.locator('.wc-drawer-import'));
  await page.getByLabel('Link to import').pressSequentially('https://example.com/article',{delay:15});
  await shot('drawer-import-link');
  await page.getByLabel('Cancel import').click();
  await pause(400);
  if (!await page.locator('.wc-doc-open').first().isVisible()) await tap(page.locator('.wc-drawer-tab'));
  await tap(page.locator('.wc-doc-open').nth(2));
  await pause(2500);
  await shot('drawer-switched-page');
});

await flow('comment',async({page,shot,tap,select,scroll,pause,openPage,layer})=>{
  await openPage(first);
  const phrases=(process.env.PHRASES ?? 'Beyond checking what LMs do|narrow shortcuts|eval awareness').split('|');
  await select(phrases[0]);
  await shot('select-text');
  await tap(layer.locator('.wc-selection-bar button').first());
  await shot('composer');
  await comment(page,tap,'Is this claim backed by the experiments later on?');
  await shot('thread-posted');
  const [thread]=state.threads;
  reply(thread,'Partly. Section 4 shows that propensity measured on short coding tasks predicts reward hacking on the long-horizon agentic suite (r≈0.7 across 14 checkpoints), which supports the claim that traits generalize. But "control what they learn" is mostly argued, not shown: the interventions in Section 5 reduce hacking on held-out tasks by about a third, and the authors note the effect shrinks for the largest model.\n\nIf you want, I can pull the exact numbers from Table 2.');
  await page.waitForFunction(()=>document.querySelector('[data-web-comments-layer]')?.shadowRoot?.textContent?.includes('Table 2')
    || document.querySelector('.wc-card-surface')?.textContent?.includes('Table 2'),null,{timeout:15000});
  await pause(600);
  await shot('thread-ai-reply');
  const replyBox=card(page).getByPlaceholder(/Reply/);
  if (await replyBox.count()) {await tap(replyBox);await shot('thread-reply-focused');}
  for (const [index,text] of [[1,'What does “narrow” mean here?'],[2,'Link to the eval awareness paper?']]) {
    if (!phrases[index]) continue;
    await tap(away);
    await select(phrases[index]);
    await tap(layer.locator('.wc-selection-bar button').first());
    await comment(page,tap,text);
  }
  await tap(away);
  await page.evaluate(()=>{getSelection()?.removeAllRanges();document.querySelector('iframe.article-archive')?.contentDocument?.getSelection()?.removeAllRanges();});
  await scroll(-200);
  await shot('page-with-threads');
  await tap(layer.locator('.wc-threads-pill'));
  await shot('threads-list');
  const row=layer.locator('.wc-thread-row').first();
  if (await row.count()) {await tap(row);await pause(800);await shot('thread-from-list');}
  await tap(away);
  // Tapping a highlight opens its thread.
  const mark=await page.evaluate(phrase=>{
    const frame=document.querySelector('iframe.article-archive');const doc=frame.contentDocument;
    const walker=doc.createTreeWalker(doc.body,NodeFilter.SHOW_TEXT);
    for (let node=walker.nextNode();node;node=walker.nextNode()) {
      const at=node.data.indexOf(phrase);if (at<0) continue;
      const range=doc.createRange();range.setStart(node,at);range.setEnd(node,at+3);
      const box=range.getBoundingClientRect(),outer=frame.getBoundingClientRect();
      return [outer.left+box.left+box.width/2,outer.top+box.top+box.height/2];
    }
  },phrases[1]);
  if (mark) {await tap(mark);await pause(600);await shot('thread-from-highlight');}
  await tap(page.getByRole('button',{name:/Resolve/}).first()).catch(()=>{});
  await pause(600);
  await shot('thread-resolved');
});

await flow('share',async({page,shot,tap,openPage})=>{
  await openPage(first);
  const more=page.getByRole('button',{name:'Page actions'});
  if (await more.count()) {await tap(more);await shot('page-actions-menu');await tap(page.getByRole('menuitem',{name:/Copy share link|Share/}));}
  else await tap(page.locator('.app-actions').getByText('Share'));
  await shot('share-copied');
});

await flow('summary',async({page,shot,tap,select,pause,openPage,layer})=>{
  const target=html[1] ?? first;
  await openPage(target);
  await tap(page.getByRole('tab',{name:'Summary'}));
  await pause(800);
  await shot('summary-empty');
  await tap(page.getByRole('button',{name:'Edit summary prompt'}));
  await shot('summary-prompt-editor');
  state.summaries.push({id:randomUUID(),page_id:target.id,version_id:target.version,agent:'Claude',chat_url:'https://claude.ai/chat/fixture',prompt:null,
    created_at:new Date(Date.now()-5*60000).toISOString(),body:`## Key points
- The paper replaces a model's MLP neurons with a **cross-layer transcoder** whose features are easier to interpret.
- Attribution graphs trace which features drive a given output, token by token.
- The replacement model matches the original's output on about half of prompts at the top token.

## Anecdotes
- Tracing "the capital of the state containing Dallas" shows the model first finding *Texas*, then *Austin*.

## Proof points
- Graphs were checked with interventions: suppressing a traced feature changed the output as predicted.
- Results hold across 18-layer and larger models.

## Background
- **Transcoder:** a sparse model trained to reproduce an MLP layer's output from its input.`});
  await page.reload();
  await page.getByRole('heading',{name:'Key points'}).waitFor();
  await pause(600);
  await shot('summary');
  await select('Attribution graphs trace which features drive a given output');
  await tap(layer.locator('.wc-selection-bar button').first());
  await comment(page,tap,'Which prompts did they test this on?');
  await shot('summary-comment');
  await tap(away);
  await tap(page.getByRole('tab',{name:'Page'}));
  await pause(1200);
  await shot('back-to-page');
});

await flow('landscape',async({shot,openPage,scroll})=>{
  await openPage(first);
  await shot('landscape');
  await scroll(500);
  await shot('landscape-scrolled');
},{landscape:true});

await browser.close();
service.kill();

await rm(join(out,'video-raw'),{recursive:true,force:true});
console.log('Mobile tour: '+shots.length+' screenshots in '+out);
