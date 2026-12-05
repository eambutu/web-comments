import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { articleSnapshots } from '../dist/import-document.js';
import { inspectVideos } from '../scripts/import-audit-report.mjs';
import { verifySourceRemoval } from './library-removal-browser.mjs';
import { verifyFolders } from './library-folders-browser.mjs';
import { verifyImportSwitch } from './library-import-browser.mjs';

const url=new URL('https://publication.example/research/story');
const siteIcon='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGPQq436TwlmGDVg1IBRA4aLAQA5aQQfHKGHugAAAABJRU5ErkJggg==';
const source=`<html lang="en"><head><title>Field report</title>
<link rel="stylesheet" href="/css/article.css"><script>document.title='Publisher script ran'</script></head>
<body class="publication"><nav>Publisher navigation only</nav><article><h1>Field report</h1><p>First observations appear in the field notes.</p>
<p>A <a href="#results">link to the results</a> and a <a href="/more">related article</a>.</p>
<h2 id="results">Results</h2><p>The resulting measurement is <em>consistent across samples</em> in this section.</p>
<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><defs><path id="dot" d="M0 0 5 5"/></defs>
<use href="#dot"/><use href="https://publication.example/external.svg#dot"/></svg>
<figure><img src="plot.png" alt="A plot"><figcaption>Measured values</figcaption></figure>
<figure id="clip"><video poster="plot.png"><source src="motion.mp4" type="video/mp4"></video></figure></article></body></html>`;
const css='@import "theme.css" screen; @font-face{font-family:Fixture;src:url("../fonts/fixture.woff2")} body.publication{font-family:Fixture,serif}';
// A 32x20 PNG in the theme green.
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAUCAIAAABj86gYAAAAIElEQVR4nGPQiAmgKWIYtWDUglELRi0YtWDUglELiEEATTwSH3AUN4AAAAAASUVORK5CYII=','base64');
const assets=new Map([
  ['/css/article.css',{body:Buffer.from(css),contentType:'text/css'}],
  ['/css/theme.css',{body:Buffer.from('h1{color:rgb(35,62,99)}'),contentType:'text/css'}],
  ['/fonts/fixture.woff2',{body:await readFile('node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2'),contentType:'font/woff2'}],
  ['/research/plot.png',{body:image,contentType:'image/png'}],
  ['/research/motion.mp4',{body:await readFile(new URL('./fixtures/motion.mp4',import.meta.url)),contentType:'video/mp4'}],
]);
const digest=value=>createHash('sha256').update(value).digest('hex');
const fingerprint=(text,markup,archive)=>digest(JSON.stringify([digest(text),'html',true,'',null,digest(markup),...(archive?[digest(archive)]:[])]));

async function verify() {
  const snapshot=await articleSnapshots(source,url,async address=>{
    const asset=assets.get(address.pathname);
    return asset?{...asset,url:address}:null;
  });
  assert.equal(snapshot.archive.missingAssets,0);
  assert.match(snapshot.html,/^<!--web-comments:saved-layout-text:1--><pre>/);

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
    await Promise.race([once(service.stdout,'data'),once(service,'exit').then(()=>{throw Error('Local service exited during startup');}),
      new Promise((_,reject)=>setTimeout(()=>reject(Error('Service startup timed out')),10000).unref())]);
    const config=await (await fetch(origin+'/config.json')).json();
    assert.ok(!('articleMode' in config));
    const policy=(await fetch(origin+'/archive-frame')).headers.get('Content-Security-Policy');
    assert.match(policy,/script-src 'none'/);
    assert.match(policy,/sandbox allow-same-origin/);

    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH});
    const page=await browser.newPage({viewport:{width:1440,height:960},hasTouch:true});
    page.setDefaultTimeout(7000);
    const owner=randomUUID(),id=randomUUID(),version=randomUUID();
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',email_confirmed_at:new Date().toISOString(),
      app_metadata:{provider:'email'},user_metadata:{}};
    await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    const storage=new Map(),library=new Map(),folders=new Map(),threads=[],messages=[],outside=[],saved=[];
    const {videoFiles=[],...snapshotResponse}=snapshot;
    const attachments=new Map(videoFiles.map(({video,body})=>[owner+'/media/'+video.digest+'.mp4',body]));
    let row;
    // The import server keeps the serialized layout and stores it when the browser names it.
    const heldJson=JSON.stringify(snapshotResponse.archive);
    const heldDigest=createHash('sha256').update(heldJson).digest('hex');
    let imports=0,downloads=0,videoDownloads=0,archiveUploads=0,heldStores=0;
    // Imports and page loads that a test holds until it releases them.
    let importGate=null;
    const rowGates=new Map();
    const holdable=()=>{
      let settle;
      const gate={result:new Promise(resolve=>{settle=resolve;})};
      gate.release=()=>settle(null);
      gate.fail=message=>settle(message);
      return gate;
    };
    await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    // Exercise the built Library and Supabase client against local API responses.
    await page.route('**/*',async route=>{
      const req=route.request(),address=new URL(req.url()),path=address.pathname;
      const json=(data,status=200)=>route.fulfill({status,json:data});
      if (address.origin!==origin) { outside.push(req.url());return route.abort(); }
      if (path==='/api/import') {
        imports++;
        assert.deepEqual(req.postDataJSON(),{url:url.href});
        if (importGate) {
          const gate=importGate;importGate=null;
          const problem=await gate.result;
          if (problem) return json({error:problem},502);
        }
        return json({...snapshotResponse,archiveDigest:heldDigest});
      }
      if (path==='/api/icons') {
        // The first document's site has a favicon. The others fall back to their initials.
        const {urls}=req.postDataJSON();
        return json({icons:Object.fromEntries(urls.map(link=>[link,link===url.href?siteIcon:null]))});
      }
      if (path==='/api/import/archive') {
        heldStores++;
        assert.equal(req.headers().authorization,'Bearer '+token);
        const {digest,fingerprint}=req.postDataJSON();
        assert.equal(digest,heldDigest,'the browser hashes the same layout text the server kept');
        assert.match(fingerprint,/^[a-f0-9]{64}$/);
        storage.set(owner+'/archives/'+fingerprint+'.json',heldJson);
        return route.fulfill({status:204});
      }
      if (path==='/auth/v1/user') return json(user);
      if (path.startsWith('/storage/v1/object/')) {
        const key=path.split('/web-comments/')[1];
        assert.equal(req.headers().authorization,'Bearer '+token);
        if (key.startsWith(owner+'/media/')) {
          assert.equal(req.method(),'GET');
          videoDownloads++;
          const body=attachments.get(key);
          return body?route.fulfill({contentType:'video/mp4',body}):json({message:'Object not found'},404);
        }
        assert.match(key,new RegExp('^'+owner+'/archives/[a-f0-9]{64}\\.json$'));
        if (req.method()==='POST') {
          archiveUploads++;
          const form=await new Response(req.postDataBuffer(),{headers:{'content-type':req.headers()['content-type']}}).formData();
          const blob=Array.from(form.values()).find(value=>value instanceof Blob);
          assert.ok(blob);
          storage.set(key,await blob.text());
          return json({Key:key});
        }
        downloads++;
        if (!storage.has(key)) return json({code:'NoSuchKey',message:'Object not found',statusCode:'404'},404);
        return route.fulfill({contentType:'application/json',body:storage.get(key)});
      }
      if (path==='/rest/v1/rpc/wc_save_import') {
        const capture=req.postDataJSON();
        assert.ok(storage.has(owner+'/archives/'+capture.capture_fingerprint+'.json'));
        saved.push(capture);
        row={page_id:id,version_id:version,owner,title:null,imported_at:new Date().toISOString(),wc_pages:{source_url:url.href},
          wc_versions:{title:capture.document_title,kind:'html',complete:capture.is_complete,extraction_note:capture.note,
            fingerprint:capture.capture_fingerprint,content_hash:capture.document_hash,inline_text:capture.document_text,text_path:capture.snapshot_path,pdf_path:null},snapshot_html:capture.snapshot_html};
        library.set(id,row);
        return json({page_id:id,version_id:version});
      }
      if (path==='/rest/v1/rpc/wc_capture') {
        const capture=req.postDataJSON();
        assert.equal(capture.capture_fingerprint,row.wc_versions.fingerprint);
        assert.equal(capture.document_text,row.wc_versions.inline_text);
        assert.ok(!('snapshot_html' in capture));
        saved.push(capture);
        return json({page_id:id,version_id:version});
      }
      if (path==='/rest/v1/rpc/wc_add_message') {
        const input=req.postDataJSON();
        assert.equal(input.version,version);
        const thread=randomUUID();
        threads.push({id:thread,version_id:version,anchor:input.selection,resolved:false});
        messages.push({id:input.message_id,thread_id:thread,body:input.message,role:'user',question:false});
        return json({thread_id:thread});
      }
      if (path==='/rest/v1/rpc/wc_library_activity') {
        return json([...library.keys()].map(page_id=>{
          const open=threads.filter(thread=>!thread.resolved).length;
          return {page_id,open_threads:page_id===id?open:0,pending_threads:0,waiting:false,responding:false,unseen_reply:false};
        }));
      }
      if (path==='/rest/v1/rpc/wc_mark_thread_seen' || path==='/rest/v1/rpc/wc_set_ai_request') return json(null);
      if (path==='/rest/v1/wc_library') {
        const target=address.searchParams.get('page_id')?.slice(3);
        if (req.method()==='PATCH') {
          assert.equal(address.searchParams.get('owner'),'eq.'+owner);
          const entry=library.get(target);
          if (!entry) return json([]);
          const change=req.postDataJSON();
          if ('title' in change) entry.title=change.title;
          if ('folder_id' in change) {
            if (change.folder_id && !folders.has(change.folder_id)) return json({code:'23503',message:'foreign key violation'},409);
            entry.folder_id=change.folder_id;
          }
          return json([{page_id:target}]);
        }
        if (req.method()==='DELETE') {
          assert.equal(address.searchParams.get('owner'),'eq.'+owner);
          assert.ok(target);
          library.delete(target);
          return route.fulfill({status:204});
        }
        if (target && rowGates.has(target)) {const gate=rowGates.get(target);rowGates.delete(target);await gate.result;}
        return json(target?[library.get(target)].filter(Boolean):[...library.values()]);
      }
      if (path==='/rest/v1/wc_folders') {
        const target=address.searchParams.get('id')?.slice(3);
        if (req.method()==='POST') {
          const input=req.postDataJSON();
          assert.equal(input.owner,owner);
          const folder={id:randomUUID(),name:input.name,parent_id:input.parent_id};
          folders.set(folder.id,folder);
          return json(folder,201);
        }
        if (req.method()==='PATCH') {
          assert.equal(address.searchParams.get('owner'),'eq.'+owner);
          const folder=folders.get(target);
          if (!folder) return json([]);
          Object.assign(folder,req.postDataJSON());
          return json([{id:target}]);
        }
        return json([...folders.values()].sort((a,b)=>a.name.localeCompare(b.name)));
      }
      if (path==='/rest/v1/rpc/wc_remove_folder') {
        const {folder:target}=req.postDataJSON();
        const folder=folders.get(target);
        for (const entry of library.values()) if (entry.folder_id===target) entry.folder_id=folder.parent_id;
        for (const other of folders.values()) if (other.parent_id===target) other.parent_id=folder.parent_id;
        folders.delete(target);
        return json(null);
      }
      if (path==='/rest/v1/wc_pages') return json(row && address.searchParams.get('source_url')==='eq.'+url.href?[{id,latest_version:version}]:[]);
      if (path==='/rest/v1/wc_threads') return json(threads);
      if (path==='/rest/v1/wc_messages') return json(messages);
      return route.continue();
    });

    await page.goto(origin+'/library');
    await page.getByRole('button',{name:'Import a link'}).click();
    await page.getByLabel('Link to import').fill(url.href);
    await page.getByLabel('Link to import').press('Enter');
    // The comment layer mounts once the import is saved.
    const layer=page.locator('[data-web-comments-layer]');
    const ready=()=>layer.waitFor({state:'attached'});
    const comment=page.locator('.wc-selection-bar button');
    const card=page.locator('.wc-card-surface');
    async function post(text) {
      await comment.click();
      await card.getByLabel('Comment',{exact:true}).fill(text);
      await Promise.all([page.waitForResponse(res=>res.url()===origin+'/rest/v1/rpc/wc_add_message'),
        card.getByLabel('Comment',{exact:true}).press('Enter')]);
      await card.getByText(text).waitFor();
    }
    await ready();
    const framed=page.frameLocator('iframe[title="Saved article layout"]');
    const text=page.locator('.reader-content');
    async function verifyPlayback() {
      const videos=await inspectVideos(framed.locator('body'));
      assert.equal(videos.length,1,'one video should be visible');
      assert.ok(videos[0].duration>1);
      assert.equal(videos[0].played,true,videos[0].error);
      assert.equal(videos[0].seeked,true,videos[0].error);
      assert.match(await framed.locator('video').getAttribute('src'),/^blob:/);
    }
    assert.equal(await page.getByRole('group',{name:'Article view'}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Reader',exact:true}).count(),0);
    const heading=framed.getByRole('heading',{name:'Field report'});
    await heading.waitFor();
    assert.equal(await heading.evaluate(node=>getComputedStyle(node).color),'rgb(35, 62, 99)');
    const offline=await framed.locator('body').evaluate(async body=>{
      const doc=body.ownerDocument;
      await doc.fonts.ready;
      await doc.querySelector('img').decode();
      return {scripts:doc.querySelectorAll('script').length,title:doc.title,loaded:doc.querySelector('img').naturalWidth,
        glyphs:[...doc.querySelectorAll('svg use')].map(node=>node.getAttribute('href')),
        fonts:[...doc.fonts].filter(font=>font.family==='Fixture' && font.status==='loaded').length};
    });
    assert.deepEqual(offline,{scripts:0,title:'Field report',loaded:32,glyphs:['#dot'],fonts:1});
    await verifyPlayback();
    await framed.getByRole('link',{name:'link to the results'}).click();
    assert.equal(await heading.evaluate(node=>node.ownerDocument.location.hash),'#results');
    assert.equal(await text.count(),0);
    const passage='Publisher navigation only';
    async function select(locator,value) {
      await locator.getByText(value,{exact:true}).evaluate(node=>{
        node.scrollIntoView({block:'center'});
        const range=node.ownerDocument.createRange();range.selectNodeContents(node);
        const selection=node.ownerDocument.getSelection();selection.removeAllRanges();selection.addRange(range);
      });
    }
    await select(framed,passage);
    await post('Checked in the saved layout.');
    const anchor=threads[0].anchor;
    assert.ok(saved[0].document_text.includes(passage),'new imports pin the saved layout text');
    assert.equal(saved[0].document_text.slice(anchor.start,anchor.end),passage);
    assert.equal(saved[0].capture_fingerprint,saved.at(-1).capture_fingerprint);
    assert.equal(saved.filter(capture=>'snapshot_html' in capture).length,1);
    assert.match(saved[0].snapshot_html,/^<!--web-comments:saved-layout-text:1--><pre>/);
    assert.equal(storage.size,1);
    assert.equal(heldStores,1,'the server stores the layout it kept');
    assert.equal(archiveUploads,0,'the browser does not upload the layout again');
    await page.reload();
    await ready();
    // Every open thread keeps a highlight on the saved page.
    async function checkHighlight(locator,value=passage) {
      let ranges=[];
      for (let attempt=0; attempt<50 && !ranges.includes(value); attempt++) {
        ranges=await locator.evaluate(node=>[...node.ownerDocument.defaultView.CSS.highlights.get('web-comments') ?? []].map(range=>range.toString()));
        if (!ranges.includes(value)) await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.ok(ranges.includes(value),JSON.stringify(ranges));
    }
    await checkHighlight(heading);
    await verifyPlayback();
    assert.equal(videoDownloads,2);
    assert.equal(downloads,1);
    // A missing or corrupt attachment leaves the rest of the saved page and its threads usable.
    const [mediaPath,body]=[...attachments][0];
    const corrupt=Buffer.from(body);
    corrupt[corrupt.length-1]^=1;
    for (const bytes of [corrupt,null]) {
      if (bytes) attachments.set(mediaPath,bytes);
      else attachments.delete(mediaPath);
      await page.reload();
      await framed.locator('#clip').scrollIntoViewIfNeeded();
      const original=framed.getByRole('link',{name:'Open video on original page'});
      await original.waitFor();
      assert.equal(await original.getAttribute('href'),url.href+'#clip');
      await checkHighlight(heading);
    }
    attachments.set(mediaPath,body);
    // A mismatched or missing archive shows the stored text, and the pinned version stays usable.
    const [key,stored]=[...storage][0];
    storage.set(key,JSON.stringify({...JSON.parse(stored),html:'<html><body>Another article</body></html>'}));
    await page.reload();
    await page.getByText('The saved layout did not match this document version.').waitFor();
    await checkHighlight(text);
    storage.delete(key);
    await page.reload();
    await page.getByText('The saved layout could not be loaded.',{exact:false}).waitFor();
    const before=saved.length;
    await ready();
    await text.getByText('First observations appear in the field notes.',{exact:false}).evaluate(node=>
      node.ownerDocument.getSelection().selectAllChildren(node));
    await post('The stored text still takes comments.');
    assert.equal(saved.length,before);
    storage.set(key,stored);

    // A version saved by the retired Reader pinned the Reader's text and markup. It opens in the
    // saved layout, its comments still highlight there, and new selections map to the Reader text.
    const legacyText='Field report\n\nFirst observations appear in the field notes.\n\nA link to the results and a related article.\n\n'+
      'Results\n\nThe resulting measurement is consistent across samples in this section.\n\nMeasured values';
    const legacyMarkup='<h1>Field report</h1><p>First observations appear in the field notes.</p><p>A <a href="#results">link to the results</a> '+
      'and a <a href="https://publication.example/more">related article</a>.</p><h2 id="results">Results</h2>'+
      '<p>The resulting measurement is <em>consistent across samples</em> in this section.</p><figure><figcaption>Measured values</figcaption></figure>';
    const quote='consistent across samples';
    const at=legacyText.indexOf(quote);
    const legacyThread=randomUUID();
    threads.push({id:legacyThread,version_id:version,resolved:false,anchor:{kind:'html',start:at,end:at+quote.length,exact:quote,
      prefix:legacyText.slice(Math.max(0,at-100),at),suffix:legacyText.slice(at+quote.length,at+quote.length+100)}});
    const legacyComment=randomUUID();
    messages.push({id:legacyComment,thread_id:legacyThread,body:'A comment made in Reader.',role:'user',question:false});
    messages.push({id:randomUUID(),thread_id:legacyThread,role:'assistant',agent:'Gemini',reply_to:legacyComment,question:false,
      created_at:new Date().toISOString(),body:Array.from({length:14},(_,index)=>'Paragraph '+(index+1)+
        ' covers developers over $500M in revenue, with penalties up to $1M per violation.').join('\n\n')});
    const legacyFingerprint=fingerprint(legacyText,legacyMarkup,stored);
    storage.clear();
    storage.set(owner+'/archives/'+legacyFingerprint+'.json',stored);
    Object.assign(row.wc_versions,{inline_text:legacyText,content_hash:digest(legacyText),fingerprint:legacyFingerprint,complete:true,extraction_note:''});
    row.snapshot_html=legacyMarkup;
    await page.reload();
    await ready();
    await heading.waitFor();
    assert.equal(await text.count(),0);
    await checkHighlight(heading,quote);
    // A long reply stays between the Share bar and the threads pill, and dollar amounts are not math.
    await page.getByRole('button',{name:/, 2 messages$/}).click();
    const longCard=page.locator('.wc-card-surface');
    await longCard.getByText('Paragraph 14 covers developers over $500M in revenue',{exact:false}).waitFor({state:'attached'});
    assert.equal(await longCard.locator('.katex').count(),0);
    const [cardBox,shareBox,pillBox]=await Promise.all([longCard.boundingBox(),page.locator('.app-actions').boundingBox(),
      page.locator('[data-web-comments-layer] .wc-threads-pill').boundingBox()]);
    assert.ok(cardBox.y>=shareBox.y+shareBox.height+11,'the card starts below the Share bar');
    assert.ok(cardBox.y+cardBox.height<=pillBox.y-11,'the card ends above the threads pill');
    if (process.env.LIBRARY_SCREENSHOTS) await page.screenshot({path:process.env.LIBRARY_SCREENSHOTS+'/long-reply.png'});
    await page.keyboard.press('Escape');
    await longCard.waitFor({state:'hidden'});
    await select(framed,'Measured values');
    await post('Selected in the saved layout of a Reader save.');
    const added=threads.at(-1).anchor;
    assert.equal(legacyText.slice(added.start,added.end),'Measured values');
    assert.equal(saved.at(-1).capture_fingerprint,legacyFingerprint);
    // Without a saved layout bundle, a Reader save shows its stored markup without requesting Storage.
    const priorDownloads=downloads;
    row.wc_versions.fingerprint=fingerprint(legacyText,legacyMarkup);
    await page.reload();
    await ready();
    assert.equal(await page.locator('.archive-status').count(),0);
    assert.equal(downloads,priorDownloads);
    await checkHighlight(text,quote);
    assert.equal(imports,1);
    assert.deepEqual(outside,[]);
    for (const title of ['Notebook','Appendix']) {
      const entry=structuredClone(row);
      entry.page_id=randomUUID();
      entry.wc_versions.title=title;
      entry.wc_pages.source_url=new URL(title,url).href;
      library.set(entry.page_id,entry);
    }
    await verifyFolders(page);
    console.log('Verified folders in the documents drawer: create, move, drag, nest, collapse, rename and remove');
    await verifySourceRemoval(page,url.href);
    console.log('Verified the documents drawer: rename, menu and removal with mouse, touch and keyboard');
    await verifyImportSwitch(page,{sourceUrl:url.href,sourceId:id,
      holdImport:()=>(importGate=holdable()),
      holdRow:target=>{const gate=holdable();rowGates.set(target,gate);return gate;},
      addEntry:title=>{
        const entry=structuredClone(row);
        entry.page_id=randomUUID();
        entry.wc_versions.title=title;
        entry.wc_pages.source_url=new URL(title,url).href;
        library.set(entry.page_id,entry);
        return entry.page_id;
      },
      removeEntry:target=>library.delete(target)});
    console.log('Verified that importing switches to the page, with placeholders while it imports or opens');
  } finally {
    await browser?.close();
    service.kill();
  }
}

await verify();
console.log('Verified browser import, annotations, reopen and Reader-era saves in the saved layout');
