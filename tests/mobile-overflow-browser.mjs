import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium, devices } from 'playwright-core';

// Nothing of ours spills past its box or the screen on a phone. Walks every web app state
// (drawer, import and folder fields, menus, the thread sheet, the threads list, Summary,
// dialogs, canvases, sign-in) at 320, 360, 390 and 430 px, and reports each element that sticks
// out of the screen or of the surface it sits on, and text wider than its box.
// SCREENSHOTS=<dir> saves each state; WIDTHS=360,390 limits the widths.
const shots=process.env.SCREENSHOTS;
const widths=(process.env.WIDTHS ?? '320,360,390,430').split(',').map(Number);
const source='https://publication.example/research/cities';
const paragraphs=Array.from({length:10},(_,index)=>`Paragraph ${index+1}. Trees cool city streets by several degrees, and the effect grows with canopy cover along narrow streets in summer.`);
const text=['Urban shade',...paragraphs].join('\n');
const markup='<article><h1>Urban shade</h1>'+paragraphs.map(p=>'<p>'+p+'</p>').join('')+'</article>';
const digest=value=>createHash('sha256').update(value).digest('hex');
const longTitle='A remarkably long article title that keeps going well past what fits on one line of a phone drawer';
const longUrl='https://publication.example/research/cities/2026/an-unbroken-path-segment-that-is-much-wider-than-any-phone-screen?utm_source=newsletter';
const reply=`Partly. The interventions reduce hacking by about a third; see ${longUrl} for the appendix.

\`\`\`
const effect = measure(streets.filter(street => street.canopy > 0.4 && street.width < 12)).mean();
\`\`\`

| Street width | Shaded | Unshaded | Difference |
|---|---|---|---|
| under 12 m | 31.2 °C | 37.9 °C | 6.7 °C |`;
const summaryBody=`## Key points
- Street trees lowered surface temperatures by **4–7 °C**; full data at ${longUrl}.
- Supercalifragilisticexpialidociouslylongunbrokenidentifierthatneverwraps appears in the dataset.

| Street | Canopy | Temperature drop | Sample size |
|---|---|---|---|
| Narrow | 60% | 6.7 °C | 40 streets |`;

// Runs in the page: every element of ours that sticks out of the screen, out of the surface
// it sits on, or whose text is wider than its box. The saved page itself is the publisher's.
function overflowIssues() {
  const issues=[];
  const width=document.documentElement.clientWidth;
  const roots=[document];
  for (const host of document.querySelectorAll('[data-web-comments-layer]')) if (host.shadowRoot) roots.push(host.shadowRoot);
  const name=el=>{
    const parts=[];
    for (let node=el;node && node.nodeType===1 && parts.length<4;node=node.parentElement ?? node.getRootNode()?.host) {
      const cls=[...node.classList].filter(c=>/^(wc|app)-/.test(c)).slice(0,2).join('.');
      parts.unshift(node.localName+(cls?'.'+cls:'')+(node.getAttribute('aria-label')?`[${node.getAttribute('aria-label')}]`:''));
    }
    return parts.join(' > ');
  };
  const ignored=el=>el.closest('.app-page .archive-shell, .app-page iframe, .tl-container, .tlui-layout, .app-canvas, .sheet, .pdf-pages, .reader-content');
  const visible=el=>{
    const style=getComputedStyle(el);
    if (style.display==='none' || style.visibility==='hidden' || Number(style.opacity)===0) return null;
    const box=el.getBoundingClientRect();
    return box.width>0 && box.height>0 ? box : null;
  };
  // A surface is anything with its own visible edge: a background, a border or a shadow.
  const surface=el=>{
    const style=getComputedStyle(el);
    return style.backgroundColor!=='rgba(0, 0, 0, 0)' || parseFloat(style.borderLeftWidth)>0 || style.boxShadow!=='none';
  };
  // An ancestor that clips or scrolls sideways contains its children by design.
  const clipped=el=>{
    for (let node=el.parentElement;node;node=node.parentElement) {
      const x=getComputedStyle(node).overflowX;
      if (x!=='visible') return node;
    }
    return null;
  };
  for (const root of roots) for (const el of root.querySelectorAll('*')) {
    if (ignored(el) || el.closest('svg') && el.localName!=='svg') continue;
    const box=visible(el);
    if (!box) continue;
    const clip=clipped(el);
    const limit=clip ? clip.getBoundingClientRect() : {left:0,right:width};
    const fixed=getComputedStyle(el).position==='fixed';
    // Out of the screen.
    if (!clip || fixed) {
      if (box.right>width+1 || box.left<-1) issues.push(`${name(el)} sticks out of the screen by ${Math.round(Math.max(box.right-width,-box.left))}px`);
    }
    // Out of the surface it sits on.
    for (let parent=el.parentElement;parent && parent!==clip;parent=parent.parentElement) {
      if (getComputedStyle(el).position==='fixed' || getComputedStyle(el).position==='absolute' && getComputedStyle(parent).position==='static') break;
      if (!surface(parent)) continue;
      const outer=parent.getBoundingClientRect();
      const over=Math.max(box.right-outer.right,outer.left-box.left);
      if (over>1 && box.right<=limit.right+1) issues.push(`${name(el)} sticks out of ${name(parent)} by ${Math.round(over)}px`);
      break;
    }
    // Text wider than its box, with no ellipsis or scrolling.
    const style=getComputedStyle(el);
    const hasText=[...el.childNodes].some(node=>node.nodeType===3 && node.textContent.trim());
    if (hasText && style.overflowX==='visible' && el.scrollWidth>el.clientWidth+1 && el.clientWidth>0 && style.display!=='inline')
      issues.push(`${name(el)} text is ${el.scrollWidth-el.clientWidth}px wider than its box`);
  }
  return [...new Set(issues)];
}

async function verify() {
  const socket=createServer();
  socket.listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const service=spawn(process.execPath,['dist/server.js'],{stdio:['ignore','pipe','pipe'],
    env:{...process.env,PORT:String(port),PUBLIC_ORIGIN:origin,SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:'local-fixture'}});
  let browser;
  const found=new Map();
  try {
    await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');})]);
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
    const {defaultBrowserType,...phone}=devices['Pixel 7'];
    const owner=randomUUID(),version=randomUUID(),pageIds=[randomUUID(),randomUUID(),randomUUID()],folderIds=[randomUUID(),randomUUID()],canvasId=randomUUID();
    const summaryId=randomUUID(),threadId=randomUUID(),questionId=randomUUID();
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader.with.a.long.address@publication.example',app_metadata:{provider:'email'},user_metadata:{}};
    const row=(id,title,folder=null)=>({page_id:id,version_id:version,owner,title:null,folder_id:folder,imported_at:new Date().toISOString(),
      wc_pages:{source_url:source+'/'+id},snapshot_html:markup,
      wc_versions:{title,kind:'html',complete:id!==pageIds[2],extraction_note:'',content_hash:digest(text),inline_text:text,text_path:null,pdf_path:null,
        fingerprint:digest(JSON.stringify([digest(text),'html',id!==pageIds[2],'',null,digest(markup)]))}});
    const rows=[row(pageIds[0],'Urban shade'),row(pageIds[1],longTitle,folderIds[1]),row(pageIds[2],'Incomplete import',folderIds[0])];
    const folders=[{id:folderIds[0],name:'Research papers about heat islands and street trees',parent_id:null},
      {id:folderIds[1],name:'Nested deeper still with a long name',parent_id:folderIds[0]}];
    const canvases=[{id:canvasId,title:'Street shade sketch with an unusually long canvas title',updated_at:new Date().toISOString(),
      created_at:new Date().toISOString(),revision:1,ai_edited_by:null,ai_edited_at:null,seen_at:null}];
    const anchor={kind:'html',exact:'Trees cool city streets by several degrees',prefix:'Urban shade\nParagraph 1. ',suffix:', and the effect',start:25,end:68};
    const threads=[{id:threadId,page_id:pageIds[0],version_id:version,anchor,resolved:false,created_at:new Date().toISOString(),summary_id:null}];
    const messages=[{id:questionId,thread_id:threadId,page_id:pageIds[0],body:'Is this backed by the experiments later on? '+longUrl,role:'user',question:true,reply_to:null,created_at:new Date().toISOString()},
      {id:randomUUID(),thread_id:threadId,page_id:pageIds[0],body:reply,role:'assistant',question:false,reply_to:questionId,agent:'Claude',
        chat_url:'https://claude.ai/chat/fixture',created_at:new Date().toISOString()}];
    const summaries=[];
    let failImports=false;

    async function open(width,{signedIn=true,empty=false}={}) {
      const context=await browser.newContext({...phone,viewport:{width,height:780},screen:{width,height:780},deviceScaleFactor:shots?2:1});
      const page=await context.newPage();
      page.setDefaultTimeout(7000);
      if (signedIn) await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
        access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
      });
      await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
      await page.route('**/*',async route=>{
        const req=route.request(),address=new URL(req.url()),path=address.pathname;
        const json=(data,status=200)=>route.fulfill({status,json:data});
        const param=key=>(address.searchParams.get(key) ?? '').replace(/^eq\./,'');
        if (address.origin!==origin) return route.abort();
        if (path==='/auth/v1/user') return signedIn?json(user):json({message:'no session'},401);
        if (path==='/api/icons') return json({icons:{}});
        if (path==='/api/import') return json({error:'This page could not be imported because the publisher returned an error we did not expect: 503 Service Unavailable.'},failImports?502:422);
        if (path==='/rest/v1/wc_library') return json(empty?[]:param('page_id')?rows.filter(entry=>entry.page_id===param('page_id')):rows);
        if (path==='/rest/v1/wc_folders') return json(empty?[]:folders);
        if (path==='/rest/v1/wc_canvases') return json(empty?[]:param('id')?canvases.filter(c=>c.id===param('id')).map(c=>({...c,document:null})):canvases);
        if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
        if (path==='/rest/v1/wc_pages') return json([{id:pageIds[0],latest_version:version,summary_requested_at:null}]);
        if (path==='/rest/v1/wc_summaries') return json(summaries);
        if (path==='/rest/v1/wc_summary_settings') return json([]);
        if (path==='/rest/v1/wc_threads') return json(address.searchParams.get('summary_id')==='not.is.null'?[]:threads);
        if (path==='/rest/v1/wc_messages') return json(messages);
        if (path==='/rest/v1/rpc/wc_capture' || path==='/rest/v1/rpc/wc_save_import') return json({page_id:pageIds[0],version_id:version});
        if (path.startsWith('/rest/v1/rpc/')) return json(null);
        return route.continue();
      });
      return {page,context};
    }
    async function check(page,width,state) {
      await page.waitForTimeout(250);
      const issues=await page.evaluate(overflowIssues);
      for (const issue of issues) {
        const key=state+': '+issue.replace(/by \d+px|is \d+px/,'');
        if (!found.has(key)) found.set(key,{state,issue,widths:[]});
        found.get(key).widths.push(width);
      }
      if (shots) await page.screenshot({path:`${shots}/${width}-${state}.png`});
    }
    const layer=page=>page.locator('[data-web-comments-layer]');
    const drawer=page=>page.getByRole('navigation',{name:'My pages'});
    async function showDrawer(page) {
      await page.waitForTimeout(300);
      if (!await drawer(page).count()) await page.locator('.wc-drawer-tab').tap();
      await drawer(page).waitFor();
      await page.waitForTimeout(300);
    }

    for (const width of widths) {
      const {page,context}=await open(width);
      await page.goto(origin+'/library?document='+pageIds[0]);
      await page.getByRole('heading',{name:'Urban shade'}).waitFor();
      await layer(page).waitFor({state:'attached'});
      await page.waitForTimeout(500);
      await check(page,width,'page');

      // The drawer, its folders and fields.
      await showDrawer(page);
      for (const folder of folders) {
        const row=drawer(page).locator('.wc-doc-row').filter({hasText:folder.name}).first();
        if (await row.getAttribute('aria-expanded').catch(()=>null)!=='true') await row.locator('.wc-doc-open').tap().catch(()=>{});
      }
      await check(page,width,'drawer');
      await drawer(page).getByRole('button',{name:'Import a link'}).tap();
      await page.getByLabel('Link to import').fill(longUrl);
      await check(page,width,'drawer-import-field');
      await page.getByLabel('Cancel import').tap();
      await showDrawer(page);
      await drawer(page).getByRole('button',{name:'New folder'}).tap();
      await page.getByPlaceholder('Folder name').fill('A new folder with a very long name indeed');
      await check(page,width,'drawer-folder-field');
      await page.keyboard.press('Escape');
      await showDrawer(page);
      await drawer(page).locator('.wc-doc-more').first().tap();
      await page.getByRole('menu').first().waitFor();
      await check(page,width,'drawer-row-menu');
      const move=page.getByRole('menuitem',{name:/Move to/});
      if (await move.count()) {await move.first().tap();await page.waitForTimeout(300);await check(page,width,'drawer-move-menu');}
      await page.keyboard.press('Escape');
      await showDrawer(page);
      const docMore=drawer(page).locator('.wc-doc-row').filter({hasText:'Urban shade'}).locator('.wc-doc-more');
      await docMore.tap();
      await page.getByRole('menuitem',{name:'Rename'}).tap();
      await page.getByLabel('Document name').fill(longTitle+' and then some more words');
      await check(page,width,'drawer-rename');
      await page.keyboard.press('Escape');
      await showDrawer(page);
      await drawer(page).locator('.wc-doc-row').filter({hasText:'Urban shade'}).locator('.wc-doc-more').tap();
      await page.getByRole('menuitem',{name:'Remove from library'}).tap();
      await page.getByRole('dialog').waitFor();
      await check(page,width,'remove-dialog');
      await page.getByRole('dialog').getByRole('button',{name:'Cancel'}).tap();
      await page.mouse.click(width-10,700);
      await drawer(page).waitFor({state:'detached'}).catch(()=>{});

      // Page actions and an error toast.
      await page.getByRole('button',{name:'Page actions'}).tap();
      await check(page,width,'page-menu');
      await page.keyboard.press('Escape');
      failImports=true;
      await showDrawer(page);
      await drawer(page).getByRole('button',{name:'Import a link'}).tap();
      await page.getByLabel('Link to import').fill(longUrl);
      await page.getByLabel('Link to import').press('Enter');
      await page.waitForTimeout(1200);
      await check(page,width,'import-error');
      failImports=false;
      await page.goto(origin+'/library?document='+pageIds[0]);
      await page.getByRole('heading',{name:'Urban shade'}).waitFor();
      await page.waitForTimeout(500);

      // Selecting, the composer, a long thread and the threads list.
      await page.evaluate(()=>{
        const node=[...document.querySelectorAll('.app-page p')][4];
        node.scrollIntoView({block:'center'});
        const range=document.createRange();range.setStart(node.firstChild,14);range.setEnd(node.firstChild,60);
        getSelection().removeAllRanges();getSelection().addRange(range);
      });
      await layer(page).locator('.wc-selection-bar button').waitFor();
      await check(page,width,'selection');
      await layer(page).locator('.wc-selection-bar button').tap();
      await page.locator('.wc-card-surface').getByLabel('Comment',{exact:true}).fill(longUrl);
      await check(page,width,'composer');
      await page.keyboard.press('Escape');
      await page.mouse.click(10,120);
      await layer(page).locator('.wc-threads-pill').tap();
      await page.locator('.wc-card-surface .wc-thread-row').first().waitFor();
      await check(page,width,'threads-list');
      await page.locator('.wc-card-surface .wc-thread-row').first().tap();
      await page.locator('.wc-card-surface').getByText('Street width').waitFor();
      await check(page,width,'thread');
      await page.locator('.wc-card-surface').evaluate(node=>node.scrollTo(0,node.scrollHeight));
      await check(page,width,'thread-scrolled');
      await page.mouse.click(10,120);

      // Summary: empty, the prompt editor, a written summary.
      summaries.length=0;
      await page.getByRole('tab',{name:'Summary'}).tap();
      await page.getByRole('heading',{name:'No summary yet'}).waitFor();
      await check(page,width,'summary-empty');
      await page.getByRole('button',{name:'Edit summary prompt'}).tap();
      await check(page,width,'summary-editor');
      summaries.push({id:summaryId,page_id:pageIds[0],version_id:version,body:summaryBody,prompt:null,agent:'Claude',
        chat_url:'https://claude.ai/chat/fixture',created_at:new Date().toISOString()});
      await page.reload();
      await page.getByRole('heading',{name:'Key points'}).waitFor();
      await check(page,width,'summary');
      await page.locator('.app-summary').evaluate(node=>node.scrollTo(0,node.scrollHeight));
      await check(page,width,'summary-bottom');
      summaries.length=0;

      // A canvas.
      await page.goto(origin+'/library?canvas='+canvasId);
      await page.waitForTimeout(2500);
      await check(page,width,'canvas');
      await context.close();

      // Signed out, and an empty library.
      const signedOut=await open(width,{signedIn:false});
      await signedOut.page.goto(origin+'/library');
      await signedOut.page.getByRole('heading').first().waitFor();
      await check(signedOut.page,width,'sign-in');
      await signedOut.context.close();
      const fresh=await open(width,{empty:true});
      await fresh.page.goto(origin+'/library');
      await fresh.page.getByRole('heading',{name:/Import a public article/}).waitFor();
      await fresh.page.getByRole('button',{name:'Import a link'}).first().tap();
      await fresh.page.getByLabel('Link to import').fill(longUrl);
      await check(fresh.page,width,'empty-library');
      await fresh.context.close();
    }
  } finally {
    await browser?.close();
    service.kill();
  }
  const report=[...found.values()].map(({state,issue,widths})=>`${state} @ ${widths.join(',')}px: ${issue}`);
  assert.equal(report.length,0,'Overflow on phones:\n'+report.join('\n'));
}

if (shots) await mkdir(shots,{recursive:true});
await verify();
console.log('No overflow on phones at '+widths.join(', ')+' px.');
