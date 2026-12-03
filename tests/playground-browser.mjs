import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

// The playground: the in-page comment flow on the sample page, and the component gallery,
// which is compared with saved screenshots so a style drift fails here.
// Set UPDATE_GALLERY=1 to accept intended changes; diffs go to PLAYGROUND_SCREENSHOTS.
const baselines=new URL('./fixtures/gallery/',import.meta.url);
const update=process.env.UPDATE_GALLERY==='1';
const screenshotDir=process.env.PLAYGROUND_SCREENSHOTS;
const socket=createServer();
socket.listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port;
const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','inherit'],env:{...process.env,
  PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:'http://127.0.0.1:9',SUPABASE_PUBLISHABLE_KEY:'playground'}});

// Share of pixels where any color channel differs by more than 16 of 255.
async function difference(page,a,b) {
  return page.evaluate(async ([a,b])=>{
    // Decoded from bytes, because the page's CSP allows no image URLs.
    const load=data=>createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'}));
    const [left,right]=await Promise.all([load(a),load(b)]);
    if (left.width!==right.width || left.height!==right.height) return 1;
    const read=image=>{
      const canvas=new OffscreenCanvas(image.width,image.height),context=canvas.getContext('2d');
      context.drawImage(image,0,0);
      return context.getImageData(0,0,image.width,image.height).data;
    };
    const [p,q]=[read(left),read(right)];
    let changed=0;
    for (let i=0;i<p.length;i+=4) {
      if (Math.max(Math.abs(p[i]-q[i]),Math.abs(p[i+1]-q[i+1]),Math.abs(p[i+2]-q[i+2]))>16) changed++;
    }
    return changed/(p.length/4);
  },[a.toString('base64'),b.toString('base64')]);
}

let browser;
try {
  await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Playground service exited');})]);
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true});
  const page=await browser.newPage({viewport:{width:1360,height:850}});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if (message.type()==='error') errors.push(message.text());});
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const card=page.locator('.wc-card-surface');
  const bar=page.locator('[data-web-comments-layer] .wc-selection-bar button');
  const quote='Tree canopies cool sidewalks through shade and evaporation.';
  const highlighted=()=>page.evaluate(()=>[...CSS.highlights.get('web-comments-playground') ?? []].map(range=>range.toString()));

  await page.goto(origin+'/playground');
  await page.locator('[data-web-comments-layer]').waitFor({state:'attached'});
  assert.equal(await card.isHidden(),true);
  // Only passages inside the sample page take comments.
  await page.locator('.playground-header h1').evaluate(node=>getSelection().selectAllChildren(node));
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  assert.equal(await bar.count(),0);

  // Select, then C, type and Enter: three steps to a comment.
  await button('Select a sample passage').click();
  await bar.waitFor();
  assert.equal((await bar.textContent()).trim(),'CommentC');
  await page.keyboard.press('c');
  const draft=card.getByLabel('Comment',{exact:true});
  assert.equal(await draft.evaluate(node=>node===document.activeElement),true);
  assert.equal(await card.locator('blockquote').count(),0);
  await draft.fill('How do trees cool the sidewalk?');
  await draft.press('Enter');
  const thread=card.getByRole('region',{name:'Comment thread'});
  await thread.getByText('How do trees cool the sidewalk?',{exact:true}).waitFor();
  assert.ok((await highlighted()).includes(quote));

  // Every comment asks for an AI reply. × skips it and the quiet link restores it.
  await thread.getByText('AI will reply here next time').waitFor();
  await thread.getByRole('button',{name:'Skip AI reply'}).click();
  await thread.getByRole('button',{name:'Ask AI to reply'}).click();
  await thread.getByRole('button',{name:'Skip AI reply'}).waitFor();

  // A reply names the assistant that wrote it and hides the ghost row.
  await button('Preview replies').click();
  await page.getByRole('button',{name:/^Open comment 1,/}).click();
  await thread.getByText('Claude',{exact:true}).waitFor();
  assert.equal(await thread.getByText('AI will reply here next time').count(),0);
  await thread.getByLabel('Reply',{exact:true}).fill('Let’s compare a shaded crossing at midday.');
  await thread.getByLabel('Reply',{exact:true}).press('Enter');
  await thread.getByText('Let’s compare a shaded crossing at midday.',{exact:true}).waitFor();
  await thread.getByText('AI will reply here next time').waitFor();

  // The card stays with its passage: scrolling moves both by the same amount.
  const offset=()=>page.evaluate(()=>{
    const quote=[...CSS.highlights.get('web-comments-playground')][0].getBoundingClientRect();
    return Math.round(document.querySelector('.wc-card-surface').getBoundingClientRect().top-quote.top);
  });
  const pinned=await offset();
  await page.evaluate(()=>scrollBy(0,240));
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  assert.equal(await offset(),pinned);
  await page.evaluate(()=>scrollTo(0,0));
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));

  // The threads pill lists every open thread. Choosing one scrolls to it and opens its card.
  const pill=page.locator('[data-web-comments-layer] .wc-threads-pill');
  await pill.click();
  const list=card.getByRole('region',{name:'All comments'});
  await list.waitFor();
  await page.locator('[data-web-comments-layer] .wc-threads-pill[aria-expanded="true"]').waitFor();
  assert.deepEqual(await list.locator('.wc-thread-quote').allTextContents(),[quote]);
  await list.getByRole('button',{name:/How do trees cool the sidewalk\?/}).click();
  await thread.getByText('Let’s compare a shaded crossing at midday.',{exact:true}).waitFor();
  if (screenshotDir) {
    await mkdir(screenshotDir,{recursive:true});
    await page.screenshot({path:join(screenshotDir,'desktop.png')});
  }

  // On a phone the card stays on screen and off the passage.
  await page.setViewportSize({width:390,height:780});
  await page.waitForFunction(()=>{
    const r=document.querySelector('.wc-card-surface').getBoundingClientRect();
    const quote=[...CSS.highlights.get('web-comments-playground')][0].getBoundingClientRect();
    return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight &&
      (r.bottom<=quote.top || r.top>=quote.bottom);
  });
  if (screenshotDir) await page.screenshot({path:join(screenshotDir,'narrow.png')});
  await page.setViewportSize({width:1360,height:850});

  // Esc closes the card. E resolves the open thread, which removes its highlight and marker.
  await thread.getByLabel('Reply',{exact:true}).press('Escape');
  await card.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/^Open comment 1,/}).click();
  await thread.waitFor();
  await page.locator('body').press('e');
  await card.waitFor({state:'hidden'});
  assert.deepEqual(await highlighted(),[]);
  assert.equal(await page.getByRole('button',{name:/^Open comment 1,/}).count(),0);
  console.log('Passed select, C, post, ghost row, agent reply, card pinned on scroll, threads list, narrow layout, Esc and E to resolve');

  // The gallery: every component state, compared with the saved screenshots.
  await page.reload();
  await page.evaluate(()=>document.fonts.ready);
  const specimens=await page.locator('#gallery .gallery-specimen').evaluateAll(nodes=>nodes.map(node=>node.id));
  assert.ok(specimens.length>=9,specimens.join());
  const failed=[];
  for (const id of specimens) {
    const shot=await page.locator('#'+id).screenshot({animations:'disabled',caret:'hide'});
    const file=new URL(id+'.png',baselines);
    if (update) {
      await mkdir(baselines,{recursive:true});
      await writeFile(file,shot);
      continue;
    }
    const saved=await readFile(file).catch(()=>null);
    assert.ok(saved,'Missing gallery screenshot '+id+'. Run UPDATE_GALLERY=1 npm run test:playground.');
    const score=await difference(page,saved,shot);
    // A single swatch is about a tenth of a percent of its specimen.
    if (score>0.0005) {
      failed.push(id+' '+(score*100).toFixed(2)+'%');
      if (screenshotDir) await writeFile(join(screenshotDir,id+'.png'),shot);
    }
  }
  assert.deepEqual(failed,[],'Gallery specimens changed. If intended, run UPDATE_GALLERY=1 npm run test:playground.');
  assert.deepEqual(errors,[]);
  console.log(update?'Updated '+specimens.length+' gallery screenshots':'Gallery matches its '+specimens.length+' saved screenshots');
} finally {
  await browser?.close();service.kill();
}
