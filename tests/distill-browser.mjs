import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { articleSnapshots } from '../dist/import-document.js';
import { distillLoader, distillSource, distillUrl } from './fixtures/distill.mjs';

// Opens a saved Distill article in the real saved-layout frame. Publisher elements such as
// d-article must survive sanitization for the template CSS to apply, and hover boxes open
// with CSS alone. Pass --screenshot to save one.
const {values}=parseArgs({options:{screenshot:{type:'string'}}});
const {archive}=await articleSnapshots(distillSource,distillUrl,distillLoader(readFile));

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
    const archive=JSON.parse(document.getElementById('archive').textContent);
    const frame=document.querySelector('iframe');
    frame.addEventListener('load',()=>{ mountArchive(frame,archive);document.body.dataset.ready='1'; });
    frame.src='/archive-frame';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',target:'chrome120'});
  const page=`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}iframe{width:100%;height:900px;border:0;display:block}</style></head><body>
    <iframe sandbox="allow-same-origin"></iframe>
    <script id="archive" type="application/json">${JSON.stringify(archive).replaceAll('<','\\u003c')}</script>
    <script>${harness.outputFiles[0].text}</script></body></html>`;

  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const tab=await browser.newPage({viewport:{width:1180,height:900}});
  tab.setDefaultTimeout(10000);
  const outside=[];
  await tab.route('**/*',route=>{
    const address=new URL(route.request().url());
    if (address.href===origin+'/harness') return route.fulfill({contentType:'text/html',body:page});
    if (address.origin===origin && address.pathname==='/archive-frame') return route.continue();
    outside.push(address.href);
    return route.abort();
  });
  await tab.goto(origin+'/harness');
  await tab.locator('body[data-ready]').waitFor();
  const saved=tab.frameLocator('iframe');
  const state=await saved.locator('body').evaluate(async body=>{
    const doc=body.ownerDocument,view=doc.defaultView;
    await doc.fonts.ready;
    const style=(selector,prop)=>{ const node=doc.querySelector(selector);return node && view.getComputedStyle(node)[prop]; };
    const image=doc.querySelector('.sn-figma-div svg image');
    return {
      articleDisplay:style('d-article','display'),
      hiddenTitle:style('d-title','display'),
      titleSize:style('d-title.real-title h1','fontSize'),
      modal:doc.querySelector('modal')?.localName,
      paragraphColor:style('d-article p','color'),
      citation:doc.querySelector('d-article p > d-cite .citation-number')?.textContent,
      hoverDisplay:style('d-article p > d-cite d-hover-box','display'),
      katexFont:[...doc.fonts].some(font=>font.family.replace(/"/g,'')==='KaTeX_Main' && font.status==='loaded'),
      blockMath:style('d-math[block]','display'),
      imageHref:image?.getAttribute('href')?.slice(0,22),
      imageDecoded:await (async ()=>{
        const probe=new view.Image();
        probe.src=image?.getAttribute('href') ?? '';
        try { await probe.decode();return probe.naturalWidth; } catch { return 0; }
      })(),
      patternUse:!!doc.querySelector('pattern use[href^="#image_"]'),
      references:doc.querySelectorAll('d-citation-list li').length,
      footnotes:doc.querySelectorAll('d-footnote-list li').length,
    };
  });
  assert.equal(state.articleDisplay,'grid');
  assert.equal(state.hiddenTitle,'none');
  assert.equal(state.titleSize,'50px');
  assert.equal(state.modal,'modal');
  assert.equal(state.paragraphColor,'rgb(20, 30, 40)');
  assert.equal(state.citation,'[1, 2]');
  assert.equal(state.hoverDisplay,'none');
  assert.ok(state.katexFont,'KaTeX fonts load from the bundle');
  assert.equal(state.blockMath,'block');
  assert.equal(state.imageHref,'data:image/png;base64,');
  assert.equal(state.imageDecoded,32);
  assert.ok(state.patternUse,'pattern fills keep their local image reference');
  assert.equal(state.references,2);
  assert.equal(state.footnotes,1);

  const number=saved.locator('d-article p > d-cite .citation-number').first();
  await number.hover();
  const box=saved.locator('d-article p > d-cite d-hover-box').first();
  await box.locator('.panel').waitFor({state:'visible'});
  const [numberBox,panel]=await Promise.all([number.boundingBox(),box.locator('.panel').boundingBox()]);
  assert.ok(panel.y>=numberBox.y+numberBox.height-1,'the box opens below the citation');
  assert.match(await box.textContent(),/Zoom In: An Introduction to Circuits/);
  if (values.screenshot) await tab.screenshot({path:values.screenshot});
  assert.deepEqual(outside,[]);
  console.log('Distill saved layout: template grid, KaTeX, citations, footnotes, figures and hover boxes verified.');
} finally {
  await browser?.close();
  service.kill();
}
