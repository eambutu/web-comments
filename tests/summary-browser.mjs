import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

// The Summary tab against local API responses: empty state, the folded prompt editor,
// a written summary, and a comment on a passage of the summary.
// SCREENSHOTS=<dir> saves each state for design review.
const shots=process.env.SCREENSHOTS;
const source='https://publication.example/research/cities';
const text='Urban shade\nTrees cool city streets by several degrees.\nThe study measured 40 streets over two summers.';
const markup='<article><h1>Urban shade</h1><p>Trees cool city streets by several degrees.</p><p>The study measured 40 streets over two summers.</p></article>';
const digest=value=>createHash('sha256').update(value).digest('hex');
const summaryBody=`## Key points
- Street trees lowered surface temperatures by **4–7 °C** on the hottest afternoons.
- The effect was largest on narrow streets with continuous canopy.

## Anecdotes
- One resident measured her balcony at 41 °C before a neighbouring tree was planted, and 34 °C three years later.

## Proof points
- 40 streets measured over two summers, with paired shaded and unshaded blocks.
- Results held after controlling for building height and pavement colour.

## Background
- **Urban heat island:** cities stay warmer than surrounding land because pavement and buildings store heat.`;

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
    const page=await browser.newPage({viewport:{width:1280,height:860},deviceScaleFactor:shots?2:1});
    page.setDefaultTimeout(7000);
    const owner=randomUUID(),id=randomUUID(),version=randomUUID(),summaryId=randomUUID();
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',app_metadata:{provider:'email'},user_metadata:{}};
    await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    const row={page_id:id,version_id:version,owner,title:null,imported_at:new Date().toISOString(),wc_pages:{source_url:source},
      wc_versions:{title:'Urban shade',kind:'html',complete:true,extraction_note:'',content_hash:digest(text),inline_text:text,text_path:null,pdf_path:null,
        fingerprint:digest(JSON.stringify([digest(text),'html',true,'',null,digest(markup)]))},snapshot_html:markup};
    const summaries=[],threads=[],messages=[],calls=[];
    let prompt=null,requestedAt=null;
    await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    await page.route('**/*',async route=>{
      const req=route.request(),address=new URL(req.url()),path=address.pathname;
      const json=(data,status=200)=>route.fulfill({status,json:data});
      if (address.origin!==origin) return route.abort();
      if (path==='/auth/v1/user') return json(user);
      if (path==='/api/icons') return json({icons:{}});
      if (path.startsWith('/rest/v1/rpc/')) calls.push([path.slice(13),req.postDataJSON()]);
      if (path==='/rest/v1/wc_library') return json([row]);
      if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
      if (path==='/rest/v1/wc_pages') return json([{id,latest_version:version,summary_requested_at:requestedAt}]);
      if (path==='/rest/v1/wc_summaries') return json(summaries.slice(-1));
      if (path==='/rest/v1/wc_summary_settings') return json(prompt?[{prompt}]:[]);
      if (path==='/rest/v1/wc_threads') {
        const onSummary=address.searchParams.get('summary_id')==='not.is.null';
        return json(onSummary?threads.filter(thread=>thread.summary_id):threads);
      }
      if (path==='/rest/v1/wc_messages') return json(messages);
      if (path==='/rest/v1/rpc/wc_set_summary_prompt') {prompt=req.postDataJSON().prompt || null;return json(null);}
      if (path==='/rest/v1/rpc/wc_request_summary') {requestedAt=new Date(Date.now()+1000).toISOString();return json(null);}
      if (path==='/rest/v1/rpc/wc_add_summary_comment') {
        const input=req.postDataJSON();
        const thread=randomUUID();
        threads.push({id:thread,page_id:id,version_id:version,summary_id:input.summary,anchor:input.selection,resolved:false,created_at:new Date().toISOString()});
        messages.push({id:input.message_id,thread_id:thread,page_id:id,body:input.message,role:'user',question:true,reply_to:null,created_at:new Date().toISOString()});
        return json(input.message_id);
      }
      if (path==='/rest/v1/rpc/wc_mark_thread_seen' || path==='/rest/v1/rpc/wc_set_ai_request') return json(null);
      return route.continue();
    });
    const shot=async name=>{if (shots) await page.screenshot({path:shots+'/'+name+'.png'});};

    await page.goto(origin+'/library');
    const tabs=page.getByRole('tablist',{name:'View'});
    await tabs.getByRole('tab',{name:'Page'}).waitFor();
    await page.locator('[data-web-comments-layer]').waitFor({state:'attached'});
    assert.equal(await tabs.getByRole('tab',{name:'Page'}).getAttribute('aria-selected'),'true');
    await shot('1-page-tab');

    // No summary yet: the link to share, and a folded prompt editor.
    await tabs.getByRole('tab',{name:'Summary'}).click();
    await page.getByRole('heading',{name:'No summary yet'}).waitFor();
    assert.match(page.url(),/view=summary/);
    assert.equal(await page.locator('#summary-prompt').count(),0,'the prompt editor is hidden by default');
    await shot('2-summary-empty');
    await page.getByRole('button',{name:'Edit summary prompt'}).click();
    const editor=page.locator('#summary-prompt');
    assert.match(await editor.inputValue(),/key points, anecdotes, and proof points/);
    await shot('3-prompt-editor');
    await editor.fill('Summarize the key points in five bullets.');
    await page.getByRole('button',{name:'Save'}).click();
    await page.getByText('Your next summary uses this prompt.').waitFor();
    assert.equal(prompt,'Summarize the key points in five bullets.');

    // The assistant writes the summary; the tab shows it with its byline.
    summaries.push({id:summaryId,page_id:id,version_id:version,body:summaryBody,prompt,agent:'Claude',
      chat_url:'https://claude.ai/chat/fixture',created_at:new Date(Date.now()-5*60000).toISOString()});
    await page.reload();
    await page.getByRole('heading',{name:'Key points'}).waitFor();
    await page.getByRole('link',{name:'Open chat'}).waitFor();
    await page.getByRole('button',{name:'Ask for a new summary'}).waitFor();
    await shot('4-summary');

    // The same select-and-comment mechanism as the page.
    const passage=page.getByText('The effect was largest on narrow streets with continuous canopy.');
    await passage.selectText();
    await page.locator('.wc-selection-bar button').click();
    const card=page.locator('.wc-card-surface');
    await card.getByLabel('Comment',{exact:true}).fill('How narrow is narrow?');
    await shot('5-summary-comment-draft');
    await Promise.all([page.waitForResponse(res=>res.url().endsWith('/rpc/wc_add_summary_comment')),
      card.getByLabel('Comment',{exact:true}).press('Enter')]);
    const [,added]=calls.find(([name])=>name==='wc_add_summary_comment');
    assert.equal(added.summary,summaryId);
    assert.equal(added.selection.exact,'The effect was largest on narrow streets with continuous canopy.');
    assert.equal(added.ask_ai,true);
    await card.getByText('How narrow is narrow?').waitFor();
    // An AI reply in the thread, as the MCP review would post it.
    messages.push({id:randomUUID(),thread_id:threads[0].id,page_id:id,body:'Streets under 12 m wide, curb to curb, with trees on both sides.',
      role:'assistant',question:false,reply_to:added.message_id,agent:'Claude',chat_url:'https://claude.ai/chat/fixture',created_at:new Date().toISOString()});
    await card.getByText('Streets under 12 m wide').waitFor({timeout:12000});
    await shot('6-summary-thread');
    await page.keyboard.press('Escape');
    assert.match(await page.locator('.wc-threads-pill').textContent(),/1 thread/);

    // Back on the page, summary threads stay in the Summary tab.
    await tabs.getByRole('tab',{name:'Page'}).click();
    await page.locator('.app-summary').waitFor({state:'detached'});
    await page.waitForFunction(()=>document.querySelector('[data-web-comments-layer]')?.shadowRoot?.querySelector('.wc-threads-pill')?.textContent?.includes('Select text'));
    assert.doesNotMatch(page.url(),/view=summary/);

    // Asking for a new summary shows that one is on its way.
    await tabs.getByRole('tab',{name:'Summary'}).click();
    await page.getByRole('button',{name:'Ask for a new summary'}).click();
    await page.getByText('New summary requested.').waitFor();
    assert.ok(calls.some(([name,args])=>name==='wc_request_summary' && args.page===id));
    await shot('7-summary-requested');

    // At phone width the tabs stay clear of My Pages and Share.
    await page.setViewportSize({width:390,height:760});
    await page.getByRole('heading',{name:'Key points'}).waitFor();
    // The page actions fold into ⋯ once the app sees the phone width.
    await page.locator('.app-actions-compact').waitFor();
    const boxes=await page.evaluate(()=>['.app-tabs','.wc-drawer-tab','.app-actions'].map(selector=>document.querySelector(selector)?.getBoundingClientRect().toJSON()));
    const [tab,drawer,actions]=boxes;
    assert.ok(tab.top>=Math.min(drawer.bottom,actions.bottom) || (tab.left>=drawer.right && tab.right<=actions.left),'tabs overlap the top controls');
    await shot('8-summary-phone');
  } finally {
    await browser?.close();
    service.kill();
  }
}

if (shots) await mkdir(shots,{recursive:true});
await verify();
console.log('Summary tab checks passed.');
