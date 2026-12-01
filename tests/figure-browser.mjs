import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { articleSnapshots } from '../dist/import-document.js';

// Replays a script-drawn canvas figure in the saved layout. The publisher script runs in
// its own sandboxed frame over the figure's slot, without network access. Pass --archive
// with a saved bundle (JSON) to check a real capture, and --screenshot to save one.
const {values}=parseArgs({options:{archive:{type:'string'},screenshot:{type:'string'},selector:{type:'string'}}});

const url=new URL('https://publication.example/research/story');
const source=`<html><head><title>Counter</title><style>
.counter-figure {max-width:420px;margin:24px auto} .counter-stage {position:relative}
.counter-stage canvas {display:block;width:100%;height:auto} .counter-value {position:absolute;right:8px;top:8px;font:700 18px system-ui}
</style></head><body><article><h1>Counter</h1><p>The figure below is drawn by a publisher script.</p>
<figure id="counter" class="counter-figure"><div class="counter-stage"><canvas width="420" height="160"></canvas>
<div class="counter-value"></div></div><figcaption>Figure 1. Frames drawn so far.</figcaption></figure>
<script>(function(){var fig=document.getElementById('counter');var ctx=fig.querySelector('canvas').getContext('2d');var n=0;
function draw(){n++;ctx.fillStyle='rgb('+(40+n%200)+',110,90)';ctx.fillRect(0,0,420,160);fig.querySelector('.counter-value').textContent=n;
if(n===3){try{fetch('https://publication.example/beacon').catch(function(){});}catch(e){}}requestAnimationFrame(draw);}draw();})();</script>
<p>Text after the figure.</p>
<figure id="late" class="counter-figure"><canvas width="420" height="120" style="display:none"></canvas></figure>
<script>(function(){var c=document.querySelector('#late canvas');
requestAnimationFrame(function(){c.getContext('2d').fillRect(0,0,420,120);c.style.display='block';});})();</script>
<p>Text after the late figure.</p></article></body></html>`;

const archive=values.archive?JSON.parse(await readFile(values.archive,'utf8')):
  (await articleSnapshots(source,url,async()=>null)).archive;
assert.ok(archive.figures?.length,'the saved layout should carry a script figure');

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
  const policy=(await fetch(origin+'/figure-frame')).headers.get('Content-Security-Policy');
  assert.match(policy,/sandbox allow-scripts/);
  assert.doesNotMatch(policy,/allow-same-origin/);
  assert.match(policy,/default-src 'none'/);

  const harness=await build({stdin:{contents:`
    import { mountArchive } from './src/archive-frame';
    import { mountFigures } from './src/archive-figures';
    const archive=JSON.parse(document.getElementById('archive').textContent);
    const shell=document.querySelector('.archive-shell'),frame=shell.querySelector('iframe');
    frame.addEventListener('load',()=>{ mountArchive(frame,archive);mountFigures(frame,shell,archive.figures);document.body.dataset.ready='1'; });
    frame.src='/archive-frame';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',target:'chrome120'});
  const page=`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}
    .archive-shell{position:relative;overflow:hidden}.article-archive{width:100%;height:900px;border:0;display:block}
    .archive-figure{position:absolute;border:0;background:transparent}</style></head><body>
    <div class="archive-shell"><iframe class="article-archive" sandbox="allow-same-origin"></iframe></div>
    <script id="archive" type="application/json">${JSON.stringify(archive).replaceAll('<','\\u003c')}</script>
    <script>${harness.outputFiles[0].text}</script></body></html>`;

  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const tab=await browser.newPage({viewport:{width:1180,height:900}});
  tab.setDefaultTimeout(10000);
  const outside=[];
  await tab.route('**/*',route=>{
    const address=new URL(route.request().url());
    if (address.href===origin+'/harness') return route.fulfill({contentType:'text/html',body:page});
    if (address.origin===origin && ['/archive-frame','/figure-frame'].includes(address.pathname)) return route.continue();
    outside.push(address.href);
    return route.abort();
  });
  await tab.goto(origin+'/harness');
  await tab.locator('body[data-ready]').waitFor();
  const saved=tab.frameLocator('iframe.article-archive');
  const slot=saved.locator('[data-wc-figure-slot]').first();
  await slot.scrollIntoViewIfNeeded();
  const overlay=tab.locator('iframe.archive-figure').first();
  await overlay.waitFor({state:'visible'});
  await tab.waitForFunction(()=>document.querySelector('iframe.archive-figure')?.style.opacity==='');
  await tab.waitForTimeout(300);
  const figure=tab.frameLocator('iframe.archive-figure').first();
  assert.equal(await figure.locator('body').evaluate(body=>body.ownerDocument.defaultView.origin),'null');
  if (!values.archive) {
    const first=Number(await figure.locator('.counter-value').textContent());
    await tab.waitForTimeout(300);
    assert.ok(Number(await figure.locator('.counter-value').textContent())>first,'the publisher script should keep drawing');
    assert.equal(await saved.locator('figcaption').textContent(),'Figure 1. Frames drawn so far.');
    assert.equal(await saved.locator('script').count(),0);
  }
  // The frame covers the slot, and the placeholder under it is hidden.
  const [slotBox,overlayBox,frameBox]=await Promise.all([slot.boundingBox(),overlay.boundingBox(),tab.locator('iframe.article-archive').boundingBox()]);
  assert.ok(slotBox.height>40,'the slot takes the figure height');
  for (const key of ['x','y','width','height']) assert.ok(Math.abs(slotBox[key]-overlayBox[key])<=1,key+' '+slotBox[key]+' '+overlayBox[key]);
  assert.ok(overlayBox.y>=frameBox.y-overlayBox.height);
  assert.equal(await saved.locator('[data-wc-placeholder]').first().evaluate(node=>getComputedStyle(node).visibility),'hidden');
  // Scrolling the saved layout moves the figure with its slot.
  await saved.locator('body').evaluate(body=>body.ownerDocument.defaultView.scrollBy(0,60));
  await tab.waitForTimeout(100);
  const [movedSlot,movedOverlay]=await Promise.all([slot.boundingBox(),overlay.boundingBox()]);
  assert.ok(Math.abs(movedSlot.y-movedOverlay.y)<=1,'the figure follows scrolling');
  // A figure that draws nothing until its first animation frame still appears: its
  // frame must keep rendering before it reports a size, so it is transparent, not hidden.
  if (!values.archive) {
    const late=saved.locator('#late');
    await late.scrollIntoViewIfNeeded();
    await tab.waitForFunction(()=>[...document.querySelectorAll('iframe.archive-figure')].filter(o=>o.style.opacity==='').length===2,null,{timeout:4000});
    assert.equal(await late.locator('[data-wc-placeholder]').evaluate(node=>getComputedStyle(node).visibility),'hidden');
  }
  assert.deepEqual(outside,[],'the figure frame made no network requests');
  if (values.screenshot) {
    if (values.selector) await saved.locator(values.selector).first().evaluate(node=>node.scrollIntoView({block:'center'}));
    await tab.waitForTimeout(600);
    await tab.screenshot({path:values.screenshot});
  }
  console.log('Verified the script figure in the saved layout'+(values.archive?' for '+values.archive:''));
} finally {
  await browser?.close();
  service.kill();
}
