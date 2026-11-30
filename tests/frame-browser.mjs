import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { articleSnapshots } from '../dist/import-document.js';

// Publisher markup that the saved-layout sanitizer used to drop: ids that share a name
// with a form or document property (Goodfire's "#method" heading), video posters, and
// buttons. Muted autoplay loops start playing, as on the original page.
const mp4=await readFile(new URL('./fixtures/motion.mp4',import.meta.url));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4v5QBghjgLABofgnZwwDl1wAAAABJRU5ErkJggg==','base64');
const source=`<html><head><style>#method{color:rgb(1, 2, 3)} #title{color:rgb(4, 5, 6)} .menu button{border:2px solid rgb(7, 8, 9)}</style></head><body><article>
<h1>Frame fixture</h1><nav class="menu"><button type="button">Product</button></nav>
<h2 id="method">Method</h2><h3 id="title">Title</h3><a href="#method">Jump to method</a>
<figure id="explainer"><video src="explainer.mp4" poster="cover.png" preload="metadata"></video></figure>
<figure id="loop"><video src="loop.mp4" autoplay loop muted playsinline></video></figure></article></body></html>`;
const result=await articleSnapshots(source,new URL('https://publication.example/research/frame'),async (url,kind)=>
  kind==='video'?{url,body:mp4,contentType:'video/mp4'}:kind==='image'?{url,body:png,contentType:'image/png'}:null);
const videoFiles=Object.fromEntries((result.videoFiles ?? []).map(({video,body})=>[video.digest,body.toString('base64')]));

const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port;
const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','pipe'],
  env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'local-fixture'}});
let browser;
try {
  await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');})]);
  const harness=await build({stdin:{contents:`
    import { mountArchive } from './src/archive-frame';
    const {archive,videoFiles}=JSON.parse(document.getElementById('archive').textContent);
    const frame=document.querySelector('iframe');
    frame.addEventListener('load',()=>{
      mountArchive(frame,archive,async video=>new Blob([Uint8Array.from(atob(videoFiles[video.digest]),c=>c.charCodeAt(0))],{type:'video/mp4'}));
      document.body.dataset.ready='1';
    });
    frame.src='/archive-frame';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',target:'chrome120'});
  const page=`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}iframe{width:100%;height:900px;border:0;display:block}</style></head><body>
    <iframe sandbox="allow-same-origin"></iframe>
    <script id="archive" type="application/json">${JSON.stringify({archive:result.archive,videoFiles}).replaceAll('<','\\u003c')}</script>
    <script>${harness.outputFiles[0].text}</script></body></html>`;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const tab=await browser.newPage({viewport:{width:1000,height:900}});
  tab.setDefaultTimeout(10000);
  await tab.route('**/*',route=>{
    const address=new URL(route.request().url());
    if (address.href===origin+'/harness') return route.fulfill({contentType:'text/html',body:page});
    if (address.origin===origin && address.pathname==='/archive-frame') return route.continue();
    return route.abort();
  });
  await tab.goto(origin+'/harness');
  await tab.locator('body[data-ready]').waitFor();
  const frame=tab.frames().find(frame=>frame.url().endsWith('/archive-frame'));
  const color=selector=>frame.evaluate(selector=>getComputedStyle(document.querySelector(selector)).color,selector);
  assert.equal(await color('#method'),'rgb(1, 2, 3)');
  assert.equal(await color('#title'),'rgb(4, 5, 6)');
  assert.equal(await frame.evaluate(()=>document.querySelector('a[href="#method"]')?.getAttribute('href')),'#method');
  assert.equal(await frame.evaluate(()=>getComputedStyle(document.querySelector('.menu button')).borderTopColor),'rgb(7, 8, 9)');
  assert.equal(await frame.evaluate(()=>document.querySelector('.menu button').textContent),'Product');
  assert.match(await frame.evaluate(()=>document.querySelector('#explainer video').getAttribute('poster') ?? ''),/^data:image\/png;base64,/);
  // Players attach when near the viewport. The looping figure plays on its own.
  await tab.waitForFunction(()=>{
    const video=document.querySelector('iframe').contentDocument.querySelector('#loop video');
    return video && !video.paused && video.currentTime>0;
  });
  assert.equal(await frame.evaluate(()=>document.querySelector('#explainer video').paused),true,'only muted autoplay loops start');
  console.log('Saved frame keeps publisher ids, posters and buttons, and plays muted autoplay loops.');
} finally {
  await browser?.close();
  service.kill();
}
