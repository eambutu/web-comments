import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// Text documents against local API responses: write Markdown in the editor, save it as a page,
// comment on a passage, edit the text again (threads stay), reopen it after a reload, and the
// phone editor with Write and Preview tabs.
// SCREENSHOTS=<dir> saves each state for design review.
const shots=process.env.SCREENSHOTS;
const markdown=`# Launch plan review

Here is a plan for the **spring launch**, drafted from the team's notes.

## Goals

1. Ship the importer to every account by *March 14*.
2. Cut median import time below 4 seconds.
3. Keep comment anchors stable across re-imports.

## Risks

- [x] Storage quota on large PDFs
- [ ] Assistants that time out on long documents
- [ ] Mobile selection on Android

> The riskiest assumption is that people will paste long answers from their AI assistant and still want to read them closely.

| Milestone | Owner | Date |
|---|---|---|
| Beta | Dana | Feb 20 |
| Launch | Sam | Mar 14 |

\`\`\`js
const plan = await importer.run({ batch: 50 });
\`\`\`

The energy estimate uses $E = mc^2$ as a placeholder. See [the brief](https://example.com/brief).
`;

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
    const context=await browser.newContext({viewport:{width:1280,height:820},deviceScaleFactor:shots?2:1});
    const page=await context.newPage();
    page.setDefaultTimeout(10000);
    const problems=[];
    page.on('console',message=>{if (message.type()==='error' && !/Failed to load resource/.test(message.text())) problems.push(message.text());});
    page.on('pageerror',error=>problems.push(error.message));
    const owner=randomUUID(),textId=randomUUID(),pageId=randomUUID();
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',app_metadata:{provider:'email'},user_metadata:{}};
    await context.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    const rows=[{page_id:pageId,version_id:randomUUID(),owner,title:null,folder_id:null,imported_at:new Date(Date.now()-86400000).toISOString(),
      wc_pages:{source_url:'https://publication.example/cities'},wc_versions:{title:'Urban shade',kind:'html',complete:true}}];
    const saved=[],threads=[],messages=[],storage=new Map();
    let versions=0;
    await context.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    const handle=async route=>{
      const req=route.request(),address=new URL(req.url()),path=address.pathname;
      const json=(data,status=200)=>route.fulfill({status,json:data});
      if (address.origin!==origin) return route.abort();
      if (path==='/auth/v1/user') return json(user);
      if (path==='/api/icons') {
        assert.ok(!req.postDataJSON().urls.some(url=>url.includes('.invalid')),'text documents have no favicon to look up');
        return json({icons:{}});
      }
      if (path==='/api/import') return json({error:'Fixture: imports are not served here.'},422);
      if (path==='/rest/v1/wc_library') {
        const id=(address.searchParams.get('page_id') ?? '').replace('eq.','');
        const single=(req.headers().accept ?? '').includes('vnd.pgrst.object');
        const found=id?rows.filter(entry=>entry.page_id===id):rows;
        if (req.method()==='PATCH') return json(found.map(row=>({page_id:row.page_id})));
        return json(single?found[0] ?? null:found);
      }
      if (path.startsWith('/storage/v1/object/')) {
        const key=decodeURIComponent(path.replace(/^\/storage\/v1\/object\/(info\/)?web-comments\//,''));
        if (req.method()==='POST') {storage.set(key,fileBody(req));return json({Key:'web-comments/'+key});}
        if (path.includes('/info/')) return storage.has(key)?json({name:key}):json({error:'not found'},404);
        return storage.has(key)?route.fulfill({status:200,body:storage.get(key),contentType:'application/json'}):json({error:'not found'},404);
      }
      if (path==='/rest/v1/wc_pages') return json([{id:textId,latest_version:'v'+versions,summary_requested_at:null}]);
      if (path==='/rest/v1/wc_threads') return json(threads);
      if (path==='/rest/v1/wc_messages') return json(messages);
      if (path==='/rest/v1/wc_summaries' || path==='/rest/v1/wc_summary_settings' || path==='/rest/v1/wc_folders' || path==='/rest/v1/wc_canvases') return json([]);
      if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
      if (path==='/rest/v1/rpc/wc_save_import' || path==='/rest/v1/rpc/wc_capture') {
        const input=req.postDataJSON();
        saved.push({rpc:path.slice(13),...input});
        if (path.endsWith('wc_save_import')) {
          const version=randomUUID();versions++;
          rows.splice(0,rows.length,...rows.filter(row=>row.page_id!==textId),{page_id:textId,version_id:version,owner,title:null,folder_id:null,imported_at:new Date().toISOString(),
            wc_pages:{source_url:input.source},snapshot_html:input.snapshot_html,
            wc_versions:{title:input.document_title,kind:'html',complete:true,extraction_note:'',pdf_path:null,fingerprint:input.capture_fingerprint,
              content_hash:input.document_hash,inline_text:input.document_text,text_path:null}});
          return json({page_id:textId,version_id:version});
        }
        return json({page_id:textId,version_id:rows.at(-1).version_id});
      }
      if (path==='/rest/v1/rpc/wc_add_message') {
        const input=req.postDataJSON(),thread=input.thread ?? randomUUID();
        if (!input.thread) threads.push({id:thread,page_id:textId,version_id:input.version,anchor:input.selection,resolved:false,created_at:new Date().toISOString()});
        messages.push({id:input.message_id,thread_id:thread,page_id:textId,body:input.message,role:'user',question:false,reply_to:null,created_at:new Date().toISOString()});
        return json(input.message_id);
      }
      if (path.startsWith('/rest/v1/rpc/')) return json(null);
      return route.continue();
    };
    await context.route('**/*',handle);
    const shot=async name=>{if (shots) {await mkdir(shots,{recursive:true});await page.screenshot({path:shots+'/'+name+'.png'});}};

    // The drawer offers New text next to New canvas.
    await page.goto(origin+'/library?document='+pageId);
    await page.getByRole('button',{name:'My Pages'}).hover();
    await page.getByRole('button',{name:'New text'}).click();
    const editor=page.locator('.app-text');
    await editor.waitFor();
    await shot('1-new-text-empty');
    await page.getByLabel('Markdown').fill(markdown);
    // The title follows the first heading, and the preview renders the Markdown.
    await expectValue(page.getByLabel('Title'),'Launch plan review');
    const preview=page.locator('.app-text-preview .md');
    await preview.getByRole('heading',{name:'Risks'}).waitFor();
    assert.equal(await preview.locator('table td').first().textContent(),'Beta');
    assert.equal(await preview.locator('.md-check').count(),3);
    assert.equal(await preview.locator('.md-check-on').count(),1);
    assert.equal(await preview.locator('math').count(),1,'math renders as MathML');
    await page.mouse.move(1200,700);
    await page.waitForTimeout(400);
    await shot('2-editor');

    // Saving opens the text as a page, through the import path.
    await page.getByRole('button',{name:'Save',exact:true}).click();
    const framed=page.frameLocator('iframe[title="Saved article layout"]');
    await framed.getByRole('heading',{name:'Launch plan review'}).waitFor();
    await page.locator('[data-web-comments-layer]').waitFor({state:'attached'});
    await expectSoon(()=>saved.some(input=>input.rpc==='wc_save_import'),'the text to be saved');
    const first=saved.find(input=>input.rpc==='wc_save_import');
    assert.match(first.source,/^https:\/\/text\.web-comments\.invalid\/[0-9a-f-]{36}$/);
    assert.equal(first.document_title,'Launch plan review');
    assert.equal(first.document_kind,'html');
    assert.ok(first.document_text.includes('Cut median import time below 4 seconds.'));
    const archives=[...storage.keys()].filter(key=>key.startsWith(owner+'/archives/'));
    assert.equal(archives.length,1,'the rendered layout is stored like an import');
    assert.equal(JSON.parse(storage.get(archives[0])).markdown,markdown,'the layout keeps the Markdown for editing');
    await page.getByRole('button',{name:'Edit text'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Live page'}).count(),0);

    // Comment on a passage, the same as any page.
    const passage='Cut median import time below 4 seconds.';
    await framed.getByText(passage,{exact:true}).evaluate(node=>{
      node.scrollIntoView({block:'center'});
      const range=node.ownerDocument.createRange();range.selectNodeContents(node);
      const selection=node.ownerDocument.getSelection();selection.removeAllRanges();selection.addRange(range);
    });
    await page.locator('.wc-selection-bar button').click();
    const card=page.locator('.wc-card-surface');
    await card.getByLabel('Comment',{exact:true}).fill('Is 4 seconds realistic for 50-page PDFs?');
    await card.getByLabel('Comment',{exact:true}).press('Enter');
    await card.getByText('Is 4 seconds realistic for 50-page PDFs?').waitFor();
    assert.equal(threads[0].anchor.exact,passage);
    await page.waitForTimeout(500);
    await shot('3-text-with-comment');
    await page.keyboard.press('Escape');

    // Edit the text: a new version at the same address. The thread keeps its passage.
    await page.getByRole('button',{name:'Edit text'}).click();
    await expectValue(page.getByLabel('Markdown'),markdown);
    await page.getByLabel('Markdown').fill(markdown.replace('## Risks','## Open questions\n\nWho owns the Android pass?\n\n## Risks'));
    await page.getByRole('button',{name:'Save changes'}).click();
    await framed.getByRole('heading',{name:'Open questions'}).waitFor();
    const imports=saved.filter(input=>input.rpc==='wc_save_import');
    assert.equal(imports.length,2);
    assert.equal(imports[1].source,first.source,'an edit saves a new version of the same document');
    assert.notEqual(imports[1].capture_fingerprint,first.capture_fingerprint);
    await expectSoon(async()=>(await framed.locator('body').evaluate(body=>
      [...body.ownerDocument.defaultView.CSS.highlights.get('web-comments') ?? []].map(range=>range.toString()))).includes(passage),'the thread to highlight its passage again');

    // The drawer shows a text icon, and the menu offers Edit text instead of the live page.
    await page.getByRole('button',{name:'My Pages'}).hover();
    await page.locator('#library-source-'+textId).waitFor();
    assert.equal(await page.locator('.wc-doc-row .wc-type-icon-text').count(),1);
    await page.getByRole('button',{name:'More actions for Launch plan review'}).click();
    await page.getByRole('menuitem',{name:/Edit text/}).waitFor();
    assert.equal(await page.getByRole('menuitem',{name:/Open live page|Save a fresh copy/}).count(),0);
    await shot('4-drawer-menu');
    await page.keyboard.press('Escape');

    // After a reload the stored layout opens, and its Markdown can be edited again.
    await page.reload();
    await framed.getByRole('heading',{name:'Open questions'}).waitFor();
    await page.getByRole('button',{name:'Edit text'}).click();
    await expectValue(page.getByLabel('Markdown'),markdown.replace('## Risks','## Open questions\n\nWho owns the Android pass?\n\n## Risks'));
    await page.getByRole('button',{name:'Cancel'}).click();
    await framed.getByRole('heading',{name:'Open questions'}).waitFor();

    // On a phone the editor has Write and Preview tabs under the top controls.
    const phone=await browser.newContext({viewport:{width:390,height:740},deviceScaleFactor:shots?3:1,isMobile:true,hasTouch:true});
    await phone.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    await phone.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    await phone.route('**/*',handle);
    await page.close();
    const mobile=await phone.newPage();
    await mobile.goto(origin+'/library?document='+textId);
    await mobile.frameLocator('iframe[title="Saved article layout"]').getByRole('heading',{name:'Open questions'}).waitFor();
    await mobile.getByRole('button',{name:'Page actions'}).tap();
    await mobile.getByRole('menuitem',{name:'Edit text'}).tap();
    await mobile.locator('.app-text').waitFor();
    const phoneShot=async name=>{if (shots) await mobile.screenshot({path:shots+'/'+name+'.png'});};
    await phoneShot('5-phone-write');
    await mobile.getByRole('tab',{name:'Preview'}).tap();
    await mobile.locator('.app-text-preview .md').getByRole('heading',{name:'Goals'}).waitFor();
    await phoneShot('6-phone-preview');
    assert.deepEqual(problems,[]);
  } finally {
    await browser?.close();
    service.kill();
  }
}
// Supabase uploads a Blob as multipart form data: keep only the file's bytes.
function fileBody(req) {
  const body=req.postDataBuffer(),type=req.headers()['content-type'] ?? '';
  const boundary=/boundary=(.+)$/.exec(type)?.[1];
  if (!boundary) return body;
  // The file is the largest part; the others are small fields such as cacheControl.
  const text=body.toString('latin1');
  const parts=text.split('--'+boundary).map(part=>{
    const start=part.indexOf('\r\n\r\n');
    return start<0?'':part.slice(start+4,part.endsWith('\r\n')?-2:undefined);
  });
  return Buffer.from(parts.sort((a,b)=>b.length-a.length)[0],'latin1');
}
async function expectValue(locator,value) {
  for (let attempt=0; attempt<50; attempt++) {
    if (await locator.inputValue()===value) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(await locator.inputValue(),value);
}
async function expectSoon(check,what,timeout=10000) {
  const end=Date.now()+timeout;
  while (Date.now()<end) {
    if (await check()) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Timed out waiting for '+what);
}
await verify();
console.log('Text document browser checks passed.');
