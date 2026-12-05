import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { importDocument } from '../dist/import-document.js';

// Simple visual check of live imports. For each case in import-asset-sites.json with a
// "visual" list, this imports the page, opens the original and the saved layout at the
// same viewport, scrolls both to each anchor and compares downscaled screenshots.
// A large difference means the saved layout lost styling, fonts, figures or layout.
// Side-by-side images and an index page are written to --out for review.
//
//   npm run test:visual -- [--out dir] [URL ...]
//
// Each anchor is {"selector": CSS selector, "index": which match (default 0),
// "maxDiff": 0..1 (default 0.08)}. "hideOriginal" hides selectors such as a cookie
// banner on the original only. The
// difference is the share of pixels in 160-pixel-wide grayscale thumbnails whose
// luminance differs by more than 32 of 255, so antialiasing changes stay well below it
// while missing styles, fonts, figures or shifted layout do not.
const {values,positionals}=parseArgs({allowPositionals:true,options:{out:{type:'string',default:'dist/visual'},sites:{type:'string'}}});
const sites=JSON.parse(await readFile(values.sites || new URL('./import-asset-sites.json',import.meta.url),'utf8'))
  .filter(site=>site.visual && (!positionals.length || positionals.includes(site.url)));
if (!sites.length) throw Error('No visual cases match.');
const out=resolve(values.out);
await mkdir(out,{recursive:true});
const viewport={width:1280,height:900};
const step=message=>process.env.VISUAL_DEBUG && console.error('  · '+message);

const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port;
const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','pipe'],
  env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'local-fixture'}});
const harness=(await build({stdin:{contents:`
  import { mountArchive } from './src/archive-frame';
  import { mountFigures } from './src/archive-figures';
  const {archive,videoFiles}=JSON.parse(document.getElementById('archive').textContent);
  const shell=document.querySelector('.archive-shell'),frame=shell.querySelector('iframe');
  frame.addEventListener('load',()=>{
    mountArchive(frame,archive,async video=>{
      const bytes=Uint8Array.from(atob(videoFiles[video.digest] ?? ''),c=>c.charCodeAt(0));
      return new Blob([bytes],{type:'video/mp4'});
    });
    if (archive.figures?.length) mountFigures(frame,shell,archive.figures);
    document.body.dataset.ready='1';
  });
  frame.src='/archive-frame';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'iife',target:'chrome120'})).outputFiles[0].text;

// Downscale both captures in the browser and measure their difference.
async function compare(tab,a,b,diffPath) {
  const result=await tab.evaluate(async ([a,b])=>{
    const load=async data=>{ const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();return image; };
    const [left,right]=await Promise.all([load(a),load(b)]);
    const width=160,height=Math.round(160*left.naturalHeight/left.naturalWidth);
    const pixels=image=>{
      const canvas=new OffscreenCanvas(width,height),context=canvas.getContext('2d');
      context.drawImage(image,0,0,width,height);
      const data=context.getImageData(0,0,width,height).data,gray=new Float32Array(width*height);
      for (let i=0;i<gray.length;i++) gray[i]=0.299*data[i*4]+0.587*data[i*4+1]+0.114*data[i*4+2];
      return gray;
    };
    const [p,q]=[pixels(left),pixels(right)];
    let changed=0;
    for (let i=0;i<p.length;i++) if (Math.abs(p[i]-q[i])>32) changed++;
    // A side-by-side sheet with the difference in the middle.
    const w=left.naturalWidth,h=left.naturalHeight,sheet=new OffscreenCanvas(w*3/2,h/2),context=sheet.getContext('2d');
    context.drawImage(left,0,0,w/2,h/2);
    context.drawImage(right,w,0,w/2,h/2);
    const diff=new OffscreenCanvas(width,height),dc=diff.getContext('2d'),img=dc.createImageData(width,height);
    for (let i=0;i<p.length;i++) { const v=Math.min(255,Math.abs(p[i]-q[i])*3);img.data.set([255,255-v,255-v,255],i*4); }
    dc.putImageData(img,0,0);
    context.imageSmoothingEnabled=false;
    context.drawImage(diff,w/2,0,w/2,h/2);
    const blob=await sheet.convertToBlob({type:'image/png'});
    const bytes=new Uint8Array(await blob.arrayBuffer());
    let binary='';
    for (let i=0;i<bytes.length;i+=32768) binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
    return {score:changed/p.length,sheet:btoa(binary)};
  },[a.toString('base64'),b.toString('base64')]);
  await writeFile(diffPath,Buffer.from(result.sheet,'base64'));
  return result.score;
}

// Lazy images and scroll-triggered styles load as the page scrolls. The saved frame
// cannot run timers (its sandbox has no scripts), so the waits happen out here.
async function scrollThrough(target,page) {
  const height=await target.evaluate(()=>document.scrollingElement.scrollHeight);
  for (let y=0;y<height;y+=700) {
    await target.evaluate(y=>document.scrollingElement.scrollTo(0,y),y);
    await page.waitForTimeout(40);
  }
  await target.evaluate(()=>document.scrollingElement.scrollTo(0,0));
}
async function anchor(target,page,selector,index) {
  const found=await target.evaluate(([selector,index])=>{
    const node=document.querySelectorAll(selector)[index];
    node?.scrollIntoView({block:'start'});
    return !!node;
  },[selector,index]);
  // Sticky headers and lazy figures settle after scrolling.
  await page.waitForTimeout(1000);
  return found;
}

let browser,failed=0;
const rows=[];
try {
  await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');})]);
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
  const context=await browser.newContext({viewport,deviceScaleFactor:1});
  const staticContext=await browser.newContext({viewport,deviceScaleFactor:1,javaScriptEnabled:false});
  const tool=await context.newPage();
  for (const [index,site] of sites.entries()) {
    const name=String(index+1).padStart(2,'0')+'-'+new URL(site.url).hostname.replace(/^www\./,'').split('.')[0];
    const row={url:site.url,anchors:[]};
    rows.push(row);
    try {
      const started=Date.now();
      const result=await importDocument(site.url);
      row.importSeconds=(Date.now()-started)/1000;
      step('imported in '+row.importSeconds+' s');
      const videoFiles=Object.fromEntries((result.videoFiles ?? []).map(({video,body})=>[video.digest,body.toString('base64')]));
      const page=`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}
        .archive-shell{position:relative;overflow:hidden}.article-archive{width:100%;height:${viewport.height}px;border:0;display:block}
        .archive-figure{position:absolute;border:0;background:transparent}</style></head><body>
        <div class="archive-shell"><iframe class="article-archive" sandbox="allow-same-origin"></iframe></div>
        <script id="archive" type="application/json">${JSON.stringify({archive:result.archive,videoFiles}).replaceAll('<','\\u003c')}</script>
        <script>${harness}</script></body></html>`;

      // "reference": "static" renders the server HTML with its own stylesheets and
      // images but no scripts, for publishers that serve automated browsers a challenge
      // page instead of the article. Requests go out like the importer's own.
      const original=site.reference==='static'?await staticContext.newPage():await context.newPage();
      if (site.reference==='static') await original.route('**/*',async route=>{
        const request=route.request();
        if (request.method()!=='GET') return route.abort();
        try {
          const response=await fetch(request.url(),{headers:{'User-Agent':'WebComments/1.0 (visual test)'},signal:AbortSignal.timeout(20000)});
          await route.fulfill({status:response.status,contentType:response.headers.get('content-type') ?? undefined,body:Buffer.from(await response.arrayBuffer())});
        } catch { await route.abort(); }
      });
      await original.goto(site.url,{waitUntil:'load',timeout:60000});
      await original.waitForLoadState('networkidle',{timeout:15000}).catch(()=>{});
      // Goodfire's CSP blocks an added style element. Element styles are not blocked.
      if (site.hideOriginal) await original.evaluate(selector=>document.querySelectorAll(selector)
        .forEach(node=>node.style.setProperty('display','none','important')),site.hideOriginal);
      step('original loaded');
      await scrollThrough(original,original);
      step('original scrolled');

      const saved=await context.newPage();
      await saved.route('**/*',route=>{
        const address=new URL(route.request().url());
        if (address.href===origin+'/harness') return route.fulfill({contentType:'text/html',body:page});
        if (address.origin===origin && ['/archive-frame','/figure-frame'].includes(address.pathname)) return route.continue();
        return route.abort();
      });
      await saved.goto(origin+'/harness');
      await saved.locator('body[data-ready]').waitFor({timeout:20000});
      const frame=saved.frames().find(frame=>frame.url().endsWith('/archive-frame'));
      step('saved layout mounted');
      if (process.env.VISUAL_DEBUG) step(JSON.stringify(await frame.evaluate(()=>[...document.querySelectorAll('video')].map(v=>({poster:v.getAttribute('poster')?.length,src:v.src.slice(0,30),ready:v.readyState,size:[v.clientWidth,v.clientHeight]})))));
      await scrollThrough(frame,saved);
      // Script figures start as they scroll near and grow their slots when they first draw.
      // Wait for them so later anchors are not pushed down after scrolling into place.
      await saved.waitForFunction(()=>[...document.querySelectorAll('iframe.archive-figure')].every(o=>o.style.opacity===''),null,{timeout:10000}).catch(()=>{});

      for (const [position,{selector,index=0,maxDiff=0.08}] of site.visual.entries()) {
        const entry={selector:selector+(index?' #'+(index+1):''),maxDiff};
        row.anchors.push(entry);
        const found=[await anchor(original,original,selector,index),await anchor(frame,saved,selector,index)];
        if (!found[0] || !found[1]) {
          entry.error=(found[0]?'saved layout':'original')+' has no '+selector;
          failed++;
          continue;
        }
        const [a,b]=[await original.screenshot(),await saved.screenshot()];
        entry.sheet=name+'-'+(position+1)+'.png';
        entry.score=await compare(tool,a,b,join(out,entry.sheet));
        if (entry.score>maxDiff) failed++;
      }
      await Promise.all([original.close(),saved.close()]);
    } catch (error) {
      row.error=error.message;
      failed++;
    }
    for (const entry of row.anchors) {
      console.log((entry.error || entry.score>entry.maxDiff?'FAIL ':'ok   ')+site.url+' '+entry.selector+' '+
        (entry.error ?? entry.score.toFixed(3)+' (max '+entry.maxDiff+')'));
    }
    if (row.error) console.log('FAIL '+site.url+' '+row.error);
  }
} finally {
  await browser?.close();
  service.kill();
}
const escape=value=>String(value).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
await writeFile(join(out,'report.json'),JSON.stringify(rows,null,2)+'\n');
await writeFile(join(out,'index.html'),'<!doctype html><meta charset="utf-8"><title>Visual import check</title>'+
  '<style>body{font:15px system-ui;margin:2rem}img{width:100%;border:1px solid #ccc}figure{margin:1.5rem 0}</style>'+
  '<h1>Original · difference · saved layout</h1>'+rows.map(row=>'<h2>'+escape(row.url)+'</h2>'+(row.error?'<p>'+escape(row.error)+'</p>':'')+
    row.anchors.map(entry=>'<figure>'+(entry.sheet?'<img src="'+escape(entry.sheet)+'" alt="">':'')+
      '<figcaption>'+escape(entry.selector)+' · '+escape(entry.error ?? entry.score.toFixed(3)+' (max '+entry.maxDiff+')')+'</figcaption></figure>').join('')).join(''));
console.log('Review → '+join(out,'index.html'));
if (failed) {
  console.error(failed+' visual check(s) failed.');
  process.exitCode=1;
}
