import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { editCanvas } from '../dist/canvas.js';

// Canvases against local API responses: a canvas row in the drawer, the tldraw editor
// under the library's CSP, a drawn shape saved by revision, and an assistant's edit
// (applied with the real MCP edit code) merging into the open editor.
// SCREENSHOTS=<dir> saves each state for design review.
const shots=process.env.SCREENSHOTS;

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
    const page=await browser.newPage({viewport:{width:1280,height:820},deviceScaleFactor:shots?2:1});
    page.setDefaultTimeout(10000);
    const problems=[];
    page.on('console',message=>{
      if (message.type()==='error' && !/Failed to load resource|tldraw license|license key/i.test(message.text())) problems.push(message.text());
    });
    page.on('pageerror',error=>problems.push(error.message));
    const owner=randomUUID(),pageId=randomUUID(),canvasId=randomUUID();
    const exp=Math.floor(Date.now()/1000)+3600;
    const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    const token=b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:owner,exp,role:'authenticated',aud:'authenticated'})+'.fixture';
    const user={id:owner,aud:'authenticated',role:'authenticated',email:'reader@example.test',app_metadata:{provider:'email'},user_metadata:{}};
    await page.addInitScript(session=>localStorage.setItem('sb-127-auth-token',JSON.stringify(session)),{
      access_token:token,refresh_token:'fixture',token_type:'bearer',expires_at:exp,expires_in:3600,user,
    });
    const libraryRow={page_id:pageId,version_id:randomUUID(),owner,title:null,imported_at:new Date(Date.now()-86400000).toISOString(),
      wc_pages:{source_url:'https://publication.example/cities'},wc_versions:{title:'Urban shade',kind:'html',complete:true}};
    const canvas={id:canvasId,title:'Launch plan',owner,document:null,revision:0,preview:null,preview_revision:null,
      created_at:new Date().toISOString(),updated_at:new Date().toISOString(),ai_edited_by:null,ai_edited_at:null,seen_at:null};
    const calls=[];
    await page.routeWebSocket('**/realtime/v1/websocket*',()=>{});
    await page.route('**/*',async route=>{
      const req=route.request(),address=new URL(req.url()),path=address.pathname;
      const json=(data,status=200)=>route.fulfill({status,json:data});
      if (address.origin!==origin) return route.abort();
      if (path==='/auth/v1/user') return json(user);
      if (path==='/api/icons') return json({icons:{}});
      if (path.startsWith('/rest/v1/rpc/')) calls.push([path.slice(13),req.postDataJSON()]);
      if (path==='/rest/v1/wc_library') return json([libraryRow]);
      if (path==='/rest/v1/rpc/wc_library_activity') return json([]);
      if (path==='/rest/v1/wc_canvases') {
        const single=(req.headers().accept ?? '').includes('vnd.pgrst.object');
        return json(single?canvas:[canvas]);
      }
      if (path==='/rest/v1/rpc/wc_save_canvas') {
        const input=req.postDataJSON();
        if (input.base_revision!==canvas.revision) return json({code:'P0001',message:`Canvas changed: revision ${canvas.revision} is newer than ${input.base_revision}.`},400);
        Object.assign(canvas,{document:input.document,revision:canvas.revision+1});
        return json(canvas.revision);
      }
      if (path==='/rest/v1/rpc/wc_set_canvas_preview') {
        const input=req.postDataJSON();
        Object.assign(canvas,{preview:input.preview,preview_revision:input.preview_revision});
        return json(null);
      }
      if (path==='/rest/v1/rpc/wc_mark_canvas_seen') return json(null);
      return route.continue();
    });

    await page.goto(origin+'/library?canvas='+canvasId);
    await page.locator('.tl-canvas').waitFor();
    await page.locator('.app-canvas-actions').getByText('Launch plan').waitFor();
    // Draw a rectangle with the keyboard shortcut and a drag.
    // The first drag can land while the editor is still settling, so draw again until the shape shows.
    for (let attempt=0; attempt<4 && !await page.locator('.tl-shape[data-shape-type="geo"]').count(); attempt++) {
      await page.locator('[data-testid="tools.rectangle"]').click();
      await page.mouse.move(420,300);await page.mouse.down();await page.mouse.move(560,380,{steps:8});await page.mouse.up();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }
    const geoIn=()=>Object.values(canvas.document?.store ?? {}).filter(record=>record.typeName==='shape' && record.type==='geo');
    await expectSoon(()=>geoIn().length===1,'the drawn rectangle to be saved');
    const geo=Object.values(canvas.document.store).filter(record=>record.typeName==='shape' && record.type==='geo');
    assert.equal(geo.length,1);
    await expectSoon(()=>canvas.preview?.startsWith('data:image/'),'a preview picture for assistants');

    // The assistant's edit, through the same code the MCP tool runs.
    const db={async rpc(name,args) {
      if (name==='wc_review_read_canvas') return {data:{canvas_id:canvasId,title:canvas.title,revision:canvas.revision,document:canvas.document,preview:null,preview_revision:null},error:null};
      if (name==='wc_review_write_canvas') {
        if (args.p_base_revision!==canvas.revision) return {data:null,error:{code:'P0001',message:'Canvas changed'}};
        Object.assign(canvas,{document:args.p_document,revision:canvas.revision+1,ai_edited_by:args.p_agent});
        return {data:canvas.revision,error:null};
      }
      throw Error('Unexpected RPC '+name);
    }};
    const mine=geo[0].id.slice(6);
    const edited=await editCanvas(db,origin,canvasId,[
      {_type:'update',shape:{shapeId:mine,text:'Draft',color:'blue',fill:'tint'}},
      {_type:'create',shape:{_type:'ellipse',shapeId:'ship',x:760,y:0,w:220,h:120,text:'Ship it',color:'green',fill:'tint'}},
      {_type:'create',shape:{_type:'arrow',shapeId:'next',x1:0,y1:0,x2:760,y2:60,fromId:mine,toId:'ship',text:'review'}},
      {_type:'create',shape:{_type:'note',shapeId:'risk',x:1040,y:220,text:'Check the launch date'}},
    ],'Claude');
    assert.equal(edited.created,3);
    await page.getByTestId('canvas').getByText('Ship it').waitFor({timeout:12000});
    await page.locator('.tl-shape[data-shape-type="note"]').waitFor();
    assert.equal(await page.locator('.tl-shape[data-shape-type="geo"]').count(),2);
    assert.equal(await page.locator('.tl-shape[data-shape-type="arrow"]').count(),1);
    await page.waitForTimeout(400);
    if (shots) {
      await mkdir(shots,{recursive:true});
      await page.screenshot({path:shots+'/canvas-ai-edit.png'});
    }

    // The person keeps drawing after the merge, from the assistant's revision.
    const before=canvas.revision;
    await page.locator('.tl-canvas').click({position:{x:1100,y:700}});
    await page.keyboard.press('o');
    await page.mouse.move(1000,600);await page.mouse.down();await page.mouse.move(1080,660,{steps:5});await page.mouse.up();
    await expectSoon(()=>canvas.revision>before,'the next drawing to save on top of the assistant edit');
    const shapes=Object.values(canvas.document.store).filter(record=>record.typeName==='shape');
    assert.ok(shapes.some(shape=>shape.id==='shape:ship'),'the assistant shape is kept');
    assert.equal(shapes.filter(shape=>shape.type==='geo').length,3);

    // The drawer lists the canvas next to pages, with its own menu.
    await page.getByRole('button',{name:'My Pages'}).hover();
    await page.locator('#library-canvas-'+canvasId).waitFor();
    assert.equal(await page.locator('.wc-doc-row .wc-type-icon-canvas').count(),1);
    await page.getByRole('button',{name:'More actions for Launch plan'}).click();
    await page.getByRole('menuitem',{name:/Copy link for AI/}).waitFor();
    if (shots) await page.screenshot({path:shots+'/canvas-drawer.png'});
    await page.keyboard.press('Escape');
    assert.deepEqual(problems,[]);
    // Each save named the revision it started from.
    assert.ok(calls.filter(([name])=>name==='wc_save_canvas').every(([,input])=>typeof input.base_revision==='number'));
  } finally {
    await browser?.close();
    service.kill();
  }
}
async function expectSoon(check,what,timeout=10000) {
  const end=Date.now()+timeout;
  while (Date.now()<end) {
    if (check()) return;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Timed out waiting for '+what);
}
await verify();
console.log('Canvas browser checks passed.');
