import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { evalBackend } from './inline-backend.mjs';

const backend=await evalBackend();
const socket=createServer();
socket.listen(0,'127.0.0.1');await once(socket,'listening');
const port=socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port;
const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','inherit'],env:{...process.env,
  PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:backend.api,SUPABASE_PUBLISHABLE_KEY:backend.key}});
const screenshotDir=process.env.PLAYGROUND_SCREENSHOTS;
let browser;
try {
  await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Playground service exited');})]);
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,headless:true});
  const page=await browser.newPage({viewport:{width:1360,height:850}});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const card=page.getByRole('region',{name:'Web Comments conversation'});
  const quote='Tree canopies cool sidewalks through shade and evaporation.';

  async function post(text) {
    await button('Select a sample passage').click();
    await button('Comment on selection').click();
    assert.equal(await card.locator('blockquote').textContent(),quote);
    await card.getByLabel('New comment').fill(text);
    await button('Post comment').click();
    await card.locator('.message').getByText(text,{exact:true}).waitFor();
    await page.waitForFunction(q=>[...CSS.highlights.get('web-comments-playground')].some(r=>r.toString()===q),quote);
  }
  async function screenshot(name) {
    if (!screenshotDir) return;
    await mkdir(screenshotDir,{recursive:true});
    await page.screenshot({path:join(screenshotDir,name+'.png')});
  }
  await page.goto(origin+'/playground');
  await page.locator('[data-playground-comments]').waitFor({state:'attached'});
  assert.equal(await button('In-page').getAttribute('aria-pressed'),'true');
  assert.equal(await page.getByRole('complementary').count(),0);
  assert.equal(await card.count(),0);
  await page.locator('.playground-header h1').evaluate(node=>getSelection().selectAllChildren(node));
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  assert.equal(await button('Comment on selection').count(),0);
  await post('@AI How do trees cool the sidewalk?');
  await button('Preview replies').click();
  await card.getByText('Sample AI reply',{exact:true}).waitFor();
  await card.getByLabel('Reply',{exact:true}).fill('Let’s compare a shaded crossing at midday.');
  await button('Post reply').click();
  await card.locator('.message').getByText('Let’s compare a shaded crossing at midday.',{exact:true}).waitFor();
  await screenshot('desktop');
  await page.setViewportSize({width:390,height:780});
  await page.waitForFunction(()=>{
    const r=document.querySelector('.conversation-surface').getBoundingClientRect();
    const quote=[...CSS.highlights.get('web-comments-playground')][0].getBoundingClientRect();
    return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight &&
      (r.bottom<=quote.top || r.top>=quote.bottom);
  });
  await screenshot('narrow');
  await card.getByLabel('Reply',{exact:true}).press('Escape');
  await button('Open comment 1').click();
  await button('Resolve thread').click();
  await button('Reopen thread').click();
  await button('Resolve thread').waitFor();
  await button('Close conversation').click();
  await button('Side panel').click();
  await page.getByRole('complementary').getByText('Let’s compare a shaded crossing at midday.').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('layout'),'panel');
  await button('In-page').click();
  await button('Web Comments').click();
  await card.getByRole('button',{name:quote}).click();
  await card.getByText('Sample AI reply').waitFor();
  await button('Close conversation').click();
  await button('Open as PDF').click();
  await page.locator('.pdf-pages .textLayer span').first().waitFor({state:'attached'});
  await page.getByRole('complementary').waitFor();
  assert.equal(await page.locator('[data-playground-comments]').count(),0);
  await button('Back to web page').click();
  await button('Open comment 1').waitFor();
  await page.reload();
  await button('Web Comments').click();
  await card.getByText('Select a passage and choose',{exact:false}).waitFor();
  assert.equal(await card.locator('.inline-thread').count(),0);
  console.log('Passed sample selection, post, replies, narrow layout, resolve/reopen, side panel, PDF and reload');

  await page.setViewportSize({width:1360,height:850});
  await page.goto(origin+'/playground?mode=account');
  await page.getByLabel('Email address',{exact:true}).waitFor();
  const key='sb-'+new URL(backend.api).hostname.split('.')[0]+'-auth-token';
  await page.evaluate(({key,session})=>localStorage.setItem(key,JSON.stringify(session)),{key,session:backend.session});
  await page.reload();
  await button('Sign out').waitFor();
  await post('An account note about the shaded crossing.');
  await page.reload();
  await button('Open comment 1').click();
  await card.getByText('An account note about the shaded crossing.').waitFor();
  await button('Close conversation').click();
  await button('Side panel').click();
  await page.getByRole('complementary').getByText('An account note about the shaded crossing.').waitFor();
  await button('Try sample').click();
  await button('In-page').click();
  await button('Web Comments').click();
  await card.getByText('Select a passage and choose',{exact:false}).waitFor();
  assert.equal(await card.locator('.inline-thread').count(),0);
  assert.deepEqual(errors,[]);
  console.log('Passed account reload, shared layouts and separation from sample comments');
} finally {
  await browser?.close();service.kill();await backend.close();
}
