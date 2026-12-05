import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright-core';

// The web app on a phone, against local API responses: the slim top bar, touch rows in the
// drawer, the docked Comment button, the thread sheet and no counts drawn over the text.
// SCREENSHOTS=<dir> saves each state. For every surface on real articles, see scripts/mobile-tour.mjs.
const shots=process.env.SCREENSHOTS;
const source='https://publication.example/research/cities';
const paragraphs=Array.from({length:14},(_,index)=>`Paragraph ${index+1}. Trees cool city streets by several degrees, and the effect grows with canopy cover along narrow streets in summer.`);
paragraphs[5]='The study measured 40 streets over two summers, with paired shaded and unshaded blocks.';
const text=['Urban shade',...paragraphs].join('\n');
// One passage is a link, to check that tapping a highlighted link opens its thread on a phone.
const markup='<article><h1>Urban shade</h1>'+paragraphs.map((p,index)=>'<p>'+(index===8?p.replace('canopy cover','<a href="https://example.com/canopy">canopy cover</a>'):p)+'</p>').join('')+'</article>';
const digest=value=>createHash('sha256').update(value).digest('hex');

async function verify() {
  const socket=createServer();
  socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','pipe'],
    env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'local-fixture'}});
  let browser;
  try {
    await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');})]);
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
    const {defaultBrowserType,...phone}=devices['iPhone 13'];
    const context=await browser.newContext({...phone,viewport:{width:390,height:740},deviceScaleFactor:shots?2:1});
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    const owner=randomUUID(),ids=[randomUUID(),randomUUID(),randomUUID()],version=randomUUID();
    const pdf=await readFile('src/urban-shade.pdf');
    const imports=[];
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',app_metadata:{provider:'email'},user_metadata:{}};
    await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    const row=(id,title)=>({page_id:id,version_id:version,owner,title:null,imported_at:new Date().toISOString(),wc_pages:{source_url:source+'/'+id},
      wc_versions:{title,kind:'html',complete:true,extraction_note:'',content_hash:digest(text),inline_text:text,text_path:null,pdf_path:null,
        fingerprint:digest(JSON.stringify([digest(text),'html',true,'',null,digest(markup)]))},snapshot_html:markup});
    const pdfRow={...row(ids[2],'Urban shade (PDF)'),snapshot_html:null};
    pdfRow.wc_versions={...pdfRow.wc_versions,kind:'pdf',pdf_path:owner+'/urban-shade.pdf'};
    const rows=[row(ids[0],'Urban shade'),row(ids[1],'A second saved page'),pdfRow];
    const threads=[],messages=[];
    await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    await page.route('**/*',async route=>{
      const req=route.request(),address=new URL(req.url()),path=address.pathname;
      const json=(data,status=200)=>route.fulfill({status,json:data});
      if (address.origin!==origin) return route.abort();
      if (path==='/auth/v1/user') return json(user);
      if (path==='/api/icons') return json({icons:{}});
      if (path==='/rest/v1/wc_library') {
        const id=(address.searchParams.get('page_id') ?? '').replace('eq.','');
        return json(id?rows.filter(entry=>entry.page_id===id):rows);
      }
      if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
      if (path.startsWith('/storage/v1/object/') && path.endsWith('urban-shade.pdf')) return route.fulfill({status:200,body:pdf,contentType:'application/pdf'});
      if (path==='/api/import') {imports.push(req.postDataJSON());return json({error:'Fixture: imports are not served here.'},422);}
      if (path==='/rest/v1/wc_pages') return json([{id:ids[0],latest_version:version,summary_requested_at:null}]);
      if (path==='/rest/v1/wc_summaries' || path==='/rest/v1/wc_summary_settings' || path==='/rest/v1/wc_folders') return json([]);
      if (path==='/rest/v1/wc_threads') return json(threads);
      if (path==='/rest/v1/wc_messages') return json(messages);
      if (path==='/rest/v1/rpc/wc_capture' || path==='/rest/v1/rpc/wc_save_import') return json({page_id:ids[0],version_id:version});
      if (path==='/rest/v1/rpc/wc_add_message') {
        const input=req.postDataJSON(),thread=input.thread ?? randomUUID();
        if (!input.thread) threads.push({id:thread,page_id:ids[0],version_id:version,anchor:input.selection,resolved:false,created_at:new Date().toISOString()});
        messages.push({id:input.message_id,thread_id:thread,page_id:ids[0],body:input.message,role:'user',question:true,reply_to:null,created_at:new Date().toISOString()});
        return json(input.message_id);
      }
      if (path.startsWith('/rest/v1/rpc/')) return json(null);
      return route.continue();
    });
    const shot=async name=>{if (shots) await page.screenshot({path:shots+'/'+name+'.png'});};
    const box=selector=>page.evaluate(selector=>{
      const node=document.querySelector(selector) ?? document.querySelector('[data-web-comments-layer]')?.shadowRoot?.querySelector(selector);
      return node?.getBoundingClientRect().toJSON() ?? null;
    },selector);

    await page.goto(origin+'/library?document='+ids[0]);
    await page.getByRole('heading',{name:'Urban shade'}).waitFor();
    await page.locator('[data-web-comments-layer]').waitFor({state:'attached'});

    // One slim bar: the page starts below it and the controls sit inside it without touching.
    const bar=await box('.app-topbar'),pageBox=await box('.app-page');
    assert.ok(bar && bar.top===0 && bar.width===390,'the top bar spans the phone');
    assert.equal(pageBox.top,bar.bottom,'the page starts below the bar');
    const [tab,drawer,actions]=await Promise.all(['.app-tabs','.wc-drawer-tab','.app-actions'].map(box));
    for (const control of [tab,drawer,actions]) assert.ok(control.top>=bar.top && control.bottom<=bar.bottom,'controls sit inside the bar');
    assert.ok(drawer.right<=tab.left && tab.right<=actions.left,'My Pages, the tabs and ⋯ do not overlap');
    for (const control of [tab,actions]) assert.deepEqual([control.top,control.height],[drawer.top,drawer.height],'top bar controls share one height');
    await shot('1-top-bar');

    // Live page and Share live in the ⋯ menu.
    await page.getByRole('button',{name:'Page actions'}).tap();
    await page.getByRole('menuitem',{name:'Copy share link'}).waitFor();
    await page.getByRole('menuitem',{name:'Open live page'}).waitFor();
    await shot('2-page-menu');
    await page.keyboard.press('Escape');

    // Drawer rows show ⋯ without hover and are finger-sized.
    await page.locator('.wc-drawer-tab').tap();
    const more=page.locator('.wc-doc-more').first();
    await more.waitFor({state:'visible'});
    const rowBox=await page.locator('.wc-doc-row').first().boundingBox();
    assert.ok(rowBox.height>=44,'drawer rows are at least 44px tall');
    assert.equal(await page.locator('[data-web-comments-layer]').locator('.wc-threads-pill').count(),0,'the pill steps aside for the drawer');
    await shot('3-drawer');
    await more.tap();
    await page.getByRole('menuitem',{name:'Rename'}).waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.click(380,600);
    await page.locator('.wc-drawer').waitFor({state:'detached'});

    // Selecting text docks the Comment button at the bottom, clear of the phone's own menu.
    const select=phrase=>page.evaluate(phrase=>{
      for (const node of document.querySelectorAll('.app-page p')) {
        const at=node.textContent.indexOf(phrase);
        if (at<0) continue;
        node.scrollIntoView({block:'center'});
        const range=document.createRange();range.setStart(node.firstChild,at);range.setEnd(node.firstChild,at+phrase.length);
        getSelection().removeAllRanges();getSelection().addRange(range);return;
      }
      throw Error('missing '+phrase);
    },phrase);
    await select('measured 40 streets over two summers');
    const button=page.locator('[data-web-comments-layer]').locator('.wc-selection-bar-docked button');
    await button.waitFor();
    const docked=await button.boundingBox();
    assert.ok(docked.y+docked.height>=740-80 && docked.height>=44,'the Comment button docks at the bottom and is finger-sized');
    assert.equal(await page.locator('[data-web-comments-layer]').locator('.wc-threads-pill').count(),0,'the pill steps aside while selecting');
    await shot('4-docked-comment');

    // The card is a sheet at the bottom, with the passage visible above it.
    await button.tap();
    const sheet=page.locator('.wc-card-surface');
    await sheet.getByLabel('Comment',{exact:true}).fill('How were the blocks paired?');
    await shot('5-sheet-composer');
    await sheet.getByLabel('Comment',{exact:true}).press('Enter');
    await sheet.getByText('How were the blocks paired?').waitFor();
    await page.waitForTimeout(800);
    const sheetBox=await sheet.boundingBox();
    assert.equal(Math.round(sheetBox.x),8);
    assert.equal(Math.round(sheetBox.width),390-16);
    assert.ok(Math.abs(sheetBox.y+sheetBox.height-(740-8))<=1,'the sheet docks at the bottom');
    const passage=await page.evaluate(()=>{
      for (const node of document.querySelectorAll('.app-page p')) if (node.textContent.includes('measured 40 streets')) return node.getBoundingClientRect().toJSON();
    });
    assert.ok(passage.top>=bar.bottom && passage.top<sheetBox.y,'the passage is in view above the sheet');
    await shot('6-sheet-thread');

    // Tapping away closes it, and no count is drawn over the text.
    await page.mouse.click(195,bar.bottom+30);
    await sheet.waitFor({state:'hidden'});
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-web-comments-layer]').locator('.wc-marker').count(),0,'no counts over the text on a phone');
    assert.match(await page.locator('[data-web-comments-layer]').locator('.wc-threads-pill').textContent(),/1 thread/);
    await shot('7-highlight');

    // A highlighted link opens its thread when tapped, and the page stays put.
    await page.evaluate(()=>{
      const link=document.querySelector('.app-page a[href="https://example.com/canopy"]');
      link.scrollIntoView({block:'center'});
      const range=document.createRange();range.selectNodeContents(link);
      getSelection().removeAllRanges();getSelection().addRange(range);
    });
    await button.tap();
    await sheet.getByLabel('Comment',{exact:true}).fill('Which canopy measure?');
    await sheet.getByLabel('Comment',{exact:true}).press('Enter');
    await sheet.getByText('Which canopy measure?').waitFor();
    await page.mouse.click(195,bar.bottom+30);
    await sheet.waitFor({state:'hidden'});
    const address=page.url();
    await page.locator('.app-page a[href="https://example.com/canopy"]').tap();
    await sheet.getByText('Which canopy measure?').waitFor();
    assert.equal(page.url(),address,'the link did not navigate');
    await shot('8-link-thread');
    await page.mouse.click(195,bar.bottom+30);

    // PDF pages fit the phone's width.
    await page.goto(origin+'/library?document='+ids[2]);
    const firstSheet=page.locator('.sheet').first();
    await firstSheet.waitFor();
    const sheetWidth=(await firstSheet.boundingBox()).width;
    assert.ok(sheetWidth<=390-12 && sheetWidth>=390-40,'the PDF page fits the width: '+sheetWidth);
    await shot('9-pdf');

    // A link shared from another app (Android share sheet) starts an import.
    await page.goto(origin+'/library?title=Shade&text='+encodeURIComponent('Worth reading https://news.example/shade-study'));
    await page.waitForFunction(()=>!location.search.includes('text='));
    await expectImport(imports,'https://news.example/shade-study');
    const manifest=await (await page.request.get(origin+'/assets/manifest.webmanifest')).json();
    assert.equal(manifest.share_target.action,'/library');
    assert.equal((await page.request.get(origin+'/assets/icon-192.png')).status(),200);

    // With ?topbar=bar a wide screen keeps the full bar, with Live page and Share in it.
    await page.goto(origin+'/library?topbar=bar&document='+ids[0]);
    await page.locator('.app-topbar').waitFor();
    await page.setViewportSize({width:1100,height:800});
    await page.getByText('Live page').waitFor();
    await page.locator('.app-topbar').waitFor();
    assert.equal(await page.locator('.app-page').evaluate(node=>node.getBoundingClientRect().top),52,'the page starts below the bar');

    // With ?topbar=autohide the controls float on a wide screen, slide away while reading, and return on scroll up.
    await page.goto(origin+'/library?topbar=autohide&document='+ids[0]);
    await page.getByText('Live page').waitFor();
    await page.locator('.app-topbar').waitFor({state:'detached'});
    await page.locator('.app[data-controls="hidden"]').waitFor();
    const scrollPage=pixels=>page.evaluate(pixels=>{
      const frame=document.querySelector('iframe.article-archive');
      (frame?.contentWindow ?? document.querySelector('.app-page-scroll')).scrollBy({top:pixels});
    },pixels);
    await scrollPage(400);
    await page.waitForTimeout(150);
    await scrollPage(-100);
    await page.locator('.app:not([data-controls])').waitFor();
  } finally {
    await browser?.close();
    service.kill();
  }
}

async function expectImport(imports,url) {
  for (let tries=0;tries<50 && !imports.length;tries++) await new Promise(done=>setTimeout(done,100));
  assert.equal(imports[0]?.url,url,'the shared link is imported');
}

if (shots) await mkdir(shots,{recursive:true});
await verify();
console.log('Mobile checks passed.');
