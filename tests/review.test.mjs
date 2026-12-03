import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { listCanvases, getCanvas, editCanvas, canvasReference } from '../dist/canvas.js';
import { createReviewServer, referenceId, resolvePage, readContent, readComments, postReply as postReplyAs, postSummary, acknowledgeThreads, listPending } from '../dist/review.js';
const postReply = (db,review,comment,body) => postReplyAs(db,review,comment,body,{agent:'Claude'});

const owner = randomUUID();
const other = randomUUID();
const origin = 'https://comments.example';
const text = 'First section: see the final section.\n' + 'A😀'.repeat(6000) + '\nFinal section: related definitions.';
const client = new PGlite();
const db = { async query(query,args) {
  const result = await client.query(query,args);
  return { ...result,rowCount:result.rows.length };
} };
const storageFiles = new Map();
const reviewClient = (id,oauth=true) => ({
  async rpc(name,args) {
    await account(id);
    await client.query("select set_config('test.jwt',$1,false)",[oauth ? '{"client_id":"test"}' : '{}']);
    await client.exec('set role authenticated');
    try {
      const params = Object.entries(args).map(([key], index) => key+' => $'+(index+1)).join(',');
      const {rows:[row]} = await db.query('select '+name+'('+params+') as data',Object.values(args));
      return {data:row.data,error:null};
    } catch (error) {
      if (error.code !== 'P0001') throw error;
      return {data:null,error};
    } finally {
      await client.exec("reset role; select set_config('test.jwt','{}',false)");
    }
  },
  storage:{from(bucket) {
    assert.equal(bucket,'web-comments');
    return {async download(path) {
      assert.ok(path.startsWith(id+'/'));
      return {data:storageFiles.get(path)};
    }};
  }},
});
const first = reviewClient(owner);
const secondAccount = reviewClient(other);
const digest = value => createHash('sha256').update(value).digest('hex');
const account = async (id) => {
  await client.query("select set_config('test.user',$1,false)",[id]);
};
before(async () => {
  await client.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_app_meta_data jsonb, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('test.user',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable
      as $$ select coalesce(nullif(current_setting('test.jwt',true),'')::jsonb,'{}') $$;
    create schema storage;
    create table storage.buckets(id text,name text,public boolean);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable
      as $$ select string_to_array(name,'/') $$;
    create publication supabase_realtime;
    grant usage on schema auth,storage to authenticated;
  `);
  await client.exec(await readFile(new URL('../supabase/migrations/20261125000000_web_comments.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261125214447_web_comments_owner_enrollment.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261125230442_web_comments_enrollment_ticket.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261126040704_web_comments_email_invitation.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261126174114_web_comments_private_accounts.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261126174323_web_comments_username_auth_metadata.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261127091651_web_comments_library.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261128013054_remove_library_source.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261201060000_web_comments_ai_requests.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261201120000_web_comments_library_title.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261203131007_web_comments_summaries.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261203140000_web_comments_folders.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261203215756_web_comments_canvases.sql',import.meta.url),'utf8'));
  await client.exec(await readFile(new URL('../supabase/migrations/20261203230000_web_comments_canvas_folders.sql',import.meta.url),'utf8'));
  await client.query('insert into auth.users(id) values($1),($2)',[owner,other]);
});
after(async () => { await client.close(); });

test('MCP guides bare links into one coordinated review and offers a reusable prompt',async () => {
  const server = createReviewServer({},origin);
  const client = new Client({name:'review-discovery-test',version:'1.0.0'});
  const [clientSide,serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  try {
    await client.connect(clientSide);
    assert.match(client.getInstructions(),/link by itself/);
    assert.match(client.getInstructions(),/Fetch document and comment chunks in parallel/);
    assert.match(client.getInstructions(),/one coordinator/);
    const {tools} = await client.listTools();
    assert.match(tools.find(tool=>tool.name==='resolve_page').description,/reply to its pending comments/);
    const {prompts} = await client.listPrompts();
    assert.ok(prompts.some(prompt=>prompt.name==='review_web_comments'));
    const reference = origin+'/p/'+randomUUID();
    const prompt = await client.getPrompt({name:'review_web_comments',arguments:{reference}});
    assert.equal(prompt.messages[0].role,'user');
    assert.ok(prompt.messages[0].content.text.includes(reference));
    await assert.rejects(client.getPrompt({name:'review_web_comments',arguments:{reference:'https://elsewhere.example/p/'+randomUUID()}}),/Web Comments link/);
  } finally {
    await client.close();
    await server.close();
  }
});

test('library imports keep a private snapshot pinned across later extension captures',async () => {
  const source='https://example.com/article';
  const body='A saved article paragraph';
  const hash=digest(body);
  const html='<p>'+body+'</p>';
  const args=[source,hash,body,html];
  const statement="select wc_save_import($1,'Saved article','html',$2,$2,true,'',$3,null,null,$4) as library";
  await account(owner);
  await client.exec('set role authenticated');
  try {
    const {rows:[saved]}=await db.query(statement,args);
    const {rows:[snapshot]}=await db.query('select * from wc_library');
    assert.equal(snapshot.page_id,saved.library.page_id);
    assert.equal(snapshot.version_id,saved.library.version_id);
    assert.equal(snapshot.snapshot_html,html);
    const newer=await capture(source,'A later extension capture');
    assert.equal(newer.page_id,snapshot.page_id);
    assert.notEqual(newer.version_id,snapshot.version_id);
    assert.equal((await db.query('select version_id from wc_library')).rows[0].version_id,snapshot.version_id);
    await assert.rejects(db.query('update wc_library set snapshot_html=$1',[html]),/permission denied/);
    await account(other);
    assert.equal((await db.query('select * from wc_library')).rowCount,0);
    const {rows:[personal]}=await db.query(statement,args);
    assert.notEqual(personal.library.page_id,snapshot.page_id);
  } finally {
    await client.exec('reset role');
  }
});

test('only the signed-in owner can remove a library entry, and re-import restores its discussion',async () => {
  const source='https://example.com/remove-source';
  const body='First entry to remove';
  const save="select wc_save_import($1,'Saved source','html',$2,$2,true,'',$3,null,null,$4) as page";
  const args=[source,digest(body),body,'<p>'+body+'</p>'];
  const remove='delete from wc_library where page_id=$1 returning page_id';
  await client.exec('set role authenticated');
  try {
    await account(owner);
    const {rows:[{page}]}=await db.query(save,args);
    const message=await add(page,'Keep this note.');
    await account(other);
    const {rows:[otherCopy]}=await db.query(save,args);
    assert.equal((await db.query(remove,[page.page_id])).rowCount,0);
    await account(owner);
    await client.query("select set_config('test.jwt',$1,false)",['{"client_id":"test"}']);
    assert.equal((await db.query(remove,[page.page_id])).rowCount,0);
    await client.exec("select set_config('test.jwt','{}',false)");

    assert.equal((await db.query(remove,[page.page_id])).rowCount,1);
    assert.equal((await db.query(remove,[page.page_id])).rowCount,0);
    assert.equal((await db.query('select id from wc_versions where id=$1',[page.version_id])).rowCount,1);
    // A capture in an already-open tab can still update the review without restoring the entry.
    await capture(source,body);
    assert.equal((await db.query('select page_id from wc_library where page_id=$1',[page.page_id])).rowCount,0);
    const {rows:[restored]}=await db.query(save,args);
    assert.equal(restored.page.page_id,page.page_id);
    assert.equal((await db.query('select id from wc_messages where page_id=$1',[page.page_id])).rows[0].id,message.id);
    await account(other);
    assert.equal((await db.query('select page_id from wc_library where page_id=$1',[otherCopy.page.page_id])).rowCount,1);
  } finally {
    await client.exec("reset role; select set_config('test.jwt','{}',false)");
  }
});

test('a person can rename their own library entry, and a fresh copy keeps the name',async () => {
  const source='https://example.com/rename-source';
  const body='Entry to rename';
  const save="select wc_save_import($1,'Captured title','html',$2,$2,true,'',$3,null,null,$4) as page";
  const rename='update wc_library set title=$2 where page_id=$1 returning title';
  await client.exec('set role authenticated');
  try {
    await account(owner);
    const {rows:[{page}]}=await db.query(save,[source,digest(body),body,'<p>'+body+'</p>']);
    await client.query("select set_config('test.jwt',$1,false)",['{"client_id":"test"}']);
    assert.equal((await db.query(rename,[page.page_id,'From an agent'])).rowCount,0);
    await client.exec("select set_config('test.jwt','{}',false)");
    await account(other);
    assert.equal((await db.query(rename,[page.page_id,'Not mine'])).rowCount,0);
    await account(owner);
    await assert.rejects(db.query(rename,[page.page_id,'  padded ']));
    await assert.rejects(db.query('update wc_library set imported_at=now() where page_id=$1',[page.page_id]));
    assert.equal((await db.query(rename,[page.page_id,'My shade notes'])).rows[0].title,'My shade notes');
    const fresh='Entry to rename, updated';
    await db.query(save,[source,digest(fresh),fresh,'<p>'+fresh+'</p>']);
    assert.equal((await db.query('select title from wc_library where page_id=$1',[page.page_id])).rows[0].title,'My shade notes');
  } finally {
    await client.exec("reset role; select set_config('test.jwt','{}',false)");
  }
});

test('a person groups their documents into folders, and removing a folder keeps its contents',async () => {
  const save="select wc_save_import($1,'Foldered','html',$2,$2,true,'',$3,null,null,$4) as page";
  const folder='insert into wc_folders(owner,name,parent_id) values(auth.uid(),$1,$2) returning id';
  const move='update wc_library set folder_id=$2 where page_id=$1 returning folder_id';
  await client.exec('set role authenticated');
  try {
    await account(owner);
    const body='Document in a folder';
    const {rows:[{page}]}=await db.query(save,['https://example.com/foldered',digest(body),body,'<p>'+body+'</p>']);
    const {rows:[outer]}=await db.query(folder,['Reading',null]);
    const {rows:[inner]}=await db.query(folder,['Papers',outer.id]);
    await assert.rejects(db.query(folder,['  padded ',null]));
    await assert.rejects(db.query('update wc_folders set parent_id=$2 where id=$1',[outer.id,inner.id]),/inside itself/);
    assert.equal((await db.query(move,[page.page_id,inner.id])).rows[0].folder_id,inner.id);
    const {rows:[{canvas}]}=await db.query("select wc_create_canvas('Sketch') as canvas");
    const moveCanvas='update wc_canvases set folder_id=$2 where id=$1 returning folder_id';
    assert.equal((await db.query(moveCanvas,[canvas,inner.id])).rows[0].folder_id,inner.id);

    await client.query("select set_config('test.jwt',$1,false)",['{"client_id":"test"}']);
    await assert.rejects(db.query(folder,['From an agent',null]),/row-level security/);
    assert.equal((await db.query(move,[page.page_id,null])).rowCount,0);
    await client.exec("select set_config('test.jwt','{}',false)");

    await account(other);
    assert.equal((await db.query('select * from wc_folders')).rowCount,0);
    const {rows:[theirs]}=await db.query(folder,['Theirs',null]);
    await assert.rejects(db.query(folder,['Nested in mine',outer.id]),/foreign key/);
    await assert.rejects(db.query('select wc_remove_folder($1)',[outer.id]),/Folder not found/);
    await account(owner);
    await assert.rejects(db.query(move,[page.page_id,theirs.id]),/foreign key/);
    await assert.rejects(db.query(moveCanvas,[canvas,theirs.id]),/foreign key/);

    await db.query('select wc_remove_folder($1)',[outer.id]);
    assert.equal((await db.query('select parent_id from wc_folders where id=$1',[inner.id])).rows[0].parent_id,null);
    await db.query('select wc_remove_folder($1)',[inner.id]);
    assert.equal((await db.query('select folder_id from wc_library where page_id=$1',[page.page_id])).rows[0].folder_id,null);
    assert.equal((await db.query('select folder_id from wc_canvases where id=$1',[canvas])).rows[0].folder_id,null);
    await db.query('delete from wc_canvases where id=$1',[canvas]);
    assert.equal((await db.query('select * from wc_folders')).rowCount,0);
  } finally {
    await client.exec("reset role; select set_config('test.jwt','{}',false)");
  }
});

test('usernames are unique, privately resolvable and assigned only by trusted Auth metadata',async () => {
  const name = 'test-user';
  const email = 'synthetic@example.test';
  const marker = JSON.stringify({web_comments_username:name});
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',[randomUUID(),email,marker]);
  assert.equal((await db.query('select * from wc_private.account_usernames')).rowCount,0);
  const user = randomUUID();
  await db.query('insert into auth.users(id,email) values($1,$2)',[user,email]);
  await db.query('update auth.users set raw_app_meta_data=$1 where id=$2',[marker,user]);
  await db.query('update auth.users set raw_app_meta_data=$1 where id=$2',[marker,user]);
  await assert.rejects(db.query('insert into auth.users(id,email,raw_app_meta_data) values($1,$2,$3)',
    [randomUUID(),'other@example.test',marker]),/duplicate key/);
  await client.exec('set role service_role');
  try {
    const {rows:[row]} = await db.query('select wc_email_for_username($1) as email',[name]);
    assert.equal(row.email,email);
    await assert.rejects(db.query('select wc_owner_invitee($1)',['1'.repeat(64)]),/permission denied/);
  } finally {
    await client.exec('reset role');
  }
  await client.exec('set role anon');
  try {
    await assert.rejects(db.query('select wc_email_for_username($1)',[name]),/permission denied/);
    await assert.rejects(db.query('select wc_start_review($1)',[randomUUID()]),/permission denied/);
    assert.equal((await db.query('select wc_public_health() as ok')).rows[0].ok,true);
  } finally {
    await client.exec('reset role');
  }
});

async function capture(url,body,complete=true) {
  const hash = digest(body);
  const {rows:[row]} = await db.query(
    "select wc_capture($1,'Document','html',$2,$3,$4,$5,$6,null,null) as page",
    [url,hash,digest(body+complete),complete,complete?'':'A frame was omitted.',body],
  );
  return row.page;
}
async function add(page,body,thread=null, id=randomUUID()) {
  await db.query('select wc_add_message($1,$2,$3,$4,$5,$6)',[
    page.page_id,page.version_id,thread,JSON.stringify({kind:'html',exact:'First'}),body,id,
  ]);
  const {rows:[message]} = await db.query('select * from wc_messages where id=$1',[id]);
  return message;
}
async function walk(read) {
  const results=[];
  let cursor=0;
  do {
    const chunk = await read(cursor);
    assert.equal(chunk.complete,chunk.next_cursor===null);
    results.push(chunk);
    cursor=chunk.next_cursor;
  } while (cursor!==null);
  return results;
}

test('isolated pages and fixed review streams, including prior and resolved messages',async () => {
  await account(owner);
  const page = await capture('https://example.com/alpha',text);
  assert.deepEqual(await capture('https://example.com/alpha',text),page);
  const page2 = await capture('https://example.com/beta','Other document');
  const question = await add(page,'@AI How does the final section relate?');
  const note = await add(page,'Ordinary note about the related definitions.');
  await db.query('select wc_set_resolved($1,true)',[note.thread_id]);
  const question2 = await add(page2,'@AI Other page question.');
  assert.equal(referenceId(page.page_id,origin),page.page_id);
  assert.equal(referenceId(origin+'/p/'+page.page_id,origin),page.page_id);
  assert.throws(()=>referenceId('https://other.example/p/'+page.page_id,origin));
  const review = await resolvePage(first,page.page_id);
  const parallelReview = await resolvePage(first,page.page_id);
  const second = await resolvePage(first,page2.page_id);
  await assert.rejects(readContent(secondAccount,review.review_id,0),/Review not found/);
  await assert.rejects(readComments(secondAccount,review.review_id,0),/Review not found/);
  await assert.rejects(postReply(secondAccount,review.review_id,question.id,'Wrong account'),/Review not found/);
  await assert.rejects(resolvePage(reviewClient(owner,false),page.page_id),/OAuth session is required/);
  await assert.rejects(resolvePage(secondAccount,page.page_id),/Page not found/);
  await account(owner);
  const changed = await capture('https://example.com/alpha','New version');
  const followUp = await add(changed,'@AI Follow-up after the cutoff.',question.thread_id);
  assert.notEqual(changed.version_id,page.version_id);
  await assert.rejects(postReply(first,review.review_id,question.id,'Premature'),/Fetch both/);
  await assert.rejects(readContent(first,review.review_id,10000),/in order/);
  await assert.rejects(readComments(first,review.review_id,2),/in order/);
  const docs = await walk(async cursor=>readContent(first,review.review_id,cursor));
  assert.ok(docs.length>1);
  assert.equal(docs.map(x=>x.text).join(''),text);
  await assert.rejects(postReply(first,review.review_id,question.id,'Only content'),/Fetch both/);
  const discussion = await walk(async cursor=>readComments(first,review.review_id,cursor));
  assert.ok(discussion.length>1);
  assert.deepEqual(discussion.flatMap(x=>x.pending_comment_ids),[question.id]);
  const items = discussion.flatMap(x=>x.items);
  assert.equal(items.find(x=>x.id===note.id).body,note.body);
  assert.equal(items.find(x=>x.id===note.thread_id).resolved,true);
  assert.ok(!items.some(x=>x.id===followUp.id||x.id===question2.id));
  await assert.rejects(postReply(first,review.review_id,followUp.id,'Out of snapshot'),/not pending/);
  await assert.rejects(postReply(first,review.review_id,question2.id,'Wrong page'),/not pending/);
  await walk(async cursor=>readContent(first,parallelReview.review_id,cursor));
  await walk(async cursor=>readComments(first,parallelReview.review_id,cursor));
  const reply = await postReply(first,review.review_id,question.id,'See the final section and the related definition note.');
  const retry = await postReply(first,parallelReview.review_id,question.id,'Changed answer');
  assert.equal(retry.reply_id,reply.reply_id);
  assert.equal(retry.version_id,page.version_id);
  assert.equal(retry.already_answered,true);
  const fresh = await resolvePage(first,page.page_id);
  const more = await walk(async cursor=>readComments(first,fresh.review_id,cursor));
  assert.deepEqual(more.flatMap(x=>x.pending_comment_ids),[followUp.id]);
  assert.match(more.flatMap(x=>x.items).find(x=>x.id===reply.reply_id).body,/final section/);
  const secondItems = await walk(async cursor=>readComments(first,second.review_id,cursor));
  assert.deepEqual(secondItems.flatMap(x=>x.pending_comment_ids),[question2.id]);
  assert.equal((await db.query('select count(*) as count from wc_messages where reply_to=$1',[question.id])).rows[0].count,1);
});

test('two signed-in accounts can keep separate documents for the same URL',async () => {
  const url = 'https://example.com/shared';
  await account(owner);
  const page = await capture(url,'Private first account');
  await account(other);
  const secondPage = await capture(url,'Private second account');
  assert.notEqual(secondPage.page_id,page.page_id);
  const review = await resolvePage(secondAccount,secondPage.page_id);
  assert.equal((await readContent(secondAccount,review.review_id,0)).text,'Private second account');
  await assert.rejects(resolvePage(first,secondPage.page_id),/Page not found/);
});

test('stored text is read with account access and checked against the saved hash',async () => {
  await account(owner);
  const source = '\uFEFFSaved file\n'+text;
  const hash = digest(source);
  const path = owner+'/'+hash+'.txt';
  const {rows:[row]} = await db.query(
    "select wc_capture('https://example.com/storage','Document','html',$1,$1,true,'',null,$2,null) as page",
    [hash,path],
  );
  const review = await resolvePage(first,row.page.page_id);
  await assert.rejects(readContent(first,review.review_id,0),/could not be read/);
  storageFiles.set(path,new Blob(['Wrong content']));
  await assert.rejects(readContent(first,review.review_id,0),/failed its integrity check/);
  storageFiles.set(path,new Blob([source]));
  const docs = await walk(cursor=>readContent(first,review.review_id,cursor));
  assert.equal(docs.map(chunk=>chunk.text).join(''),source);
});

test('incomplete reviews and row-level ownership block writes',async () => {
  await account(owner);
  const page = await capture('https://example.com/incomplete','First part',false);
  const requestId = randomUUID();
  const question = await add(page,'@AI Can you read the full page?',null,requestId);
  assert.equal((await add(page,question.body,null,requestId)).thread_id,question.thread_id);
  const review = await resolvePage(first,page.page_id);
  assert.equal(review.extraction_complete,false);
  assert.match(review.extraction_note,/frame/);
  await walk(async cursor=>readContent(first,review.review_id,cursor));
  await walk(async cursor=>readComments(first,review.review_id,cursor));
  await assert.rejects(postReply(first,review.review_id,question.id,'Guess'),/incomplete/);
  await client.exec('set role authenticated');
  try {
    await account(other);
    assert.equal((await db.query('select * from wc_pages where id=$1',[page.page_id])).rowCount,0);
    assert.equal((await db.query('select * from wc_messages where id=$1',[question.id])).rowCount,0);
    await assert.rejects(db.query('select wc_set_resolved($1,true)',[question.thread_id]),/Thread not found/);
    await account(owner);
    assert.equal((await db.query('select * from wc_messages where id=$1',[question.id])).rowCount,1);
    await assert.rejects(db.query('update wc_messages set body=$1 where id=$2',['changed',question.id]),/permission denied/);
    await client.exec(`select set_config('test.jwt','{"client_id":"test"}',false)`);
    await assert.rejects(db.query('select wc_set_resolved($1,true)',[question.thread_id]),/Extension session required/);
  } finally {
    await client.exec("reset role; select set_config('test.jwt','{}',false)");
  }
});

async function asOwner(task) {
  await account(owner);
  await client.exec('set role authenticated');
  try { return await task(); } finally { await client.exec("reset role; select set_config('test.jwt','{}',false)"); }
}
async function library(url,body) {
  const {rows:[row]}=await db.query("select wc_save_import($1,'Doc','html',$2,$2,true,'',$3,null,null,$4) as page",
    [url,digest(body),body,'<p>'+body+'</p>']);
  return row.page;
}
const activity = async page => (await db.query('select * from wc_library_activity() where page_id=$1',[page.page_id])).rows[0];

test('every comment asks for an AI reply by default, and only the latest open message is pending',async () => {
  const page = await asOwner(()=>library('https://example.com/ai-requests','Requests document'));
  const {first:asked,skipped,earlier,later} = await asOwner(async ()=>{
    const first = await add(page,'No @ mention needed.');
    const skipped = await add(page,'Just a note.');
    await db.query('select wc_set_ai_request($1,false)',[skipped.id]);
    const earlier = await add(page,'First question in a thread.');
    const later = await add(page,'A follow-up replaces it.',earlier.thread_id);
    return {first,skipped,earlier,later};
  });
  assert.equal(asked.question,true);
  const review = await resolvePage(first,page.page_id);
  await walk(cursor=>readContent(first,review.review_id,cursor));
  const discussion = await walk(cursor=>readComments(first,review.review_id,cursor));
  assert.deepEqual(new Set(discussion.flatMap(x=>x.pending_comment_ids)),new Set([asked.id,later.id]));
  assert.ok(![skipped.id,earlier.id].some(id=>discussion.flatMap(x=>x.pending_comment_ids).includes(id)));
  await asOwner(async ()=>{
    assert.deepEqual(await activity(page),{page_id:page.page_id,open_threads:3,pending_threads:2,
      waiting:true,responding:false,unseen_reply:false});
    await client.query(`select set_config('test.jwt','{"client_id":"test"}',false)`);
    await assert.rejects(db.query('select wc_set_ai_request($1,true)',[skipped.id]),/Extension session required/);
  });
  await assert.rejects(asOwner(async ()=>{ await account(other);await db.query('select wc_set_ai_request($1,true)',[skipped.id]); }),/Comment not found/);
});

test('acknowledging shows the AI responding, and a reply names its agent and turns into an unseen reply',async () => {
  const page = await asOwner(()=>library('https://example.com/acknowledge','Acknowledged document'));
  const question = await asOwner(()=>add(page,'What does this mean?'));
  const review = await resolvePage(first,page.page_id);
  await assert.rejects(acknowledgeThreads(first,review.review_id,[question.id]),/Fetch both/);
  await walk(cursor=>readContent(first,review.review_id,cursor));
  await walk(cursor=>readComments(first,review.review_id,cursor));
  const stranger = randomUUID();
  const ack = await acknowledgeThreads(first,review.review_id,[question.id,stranger]);
  assert.deepEqual(ack.acknowledged_comment_ids,[question.id]);
  assert.deepEqual(ack.ignored_comment_ids,[stranger]);
  await assert.rejects(acknowledgeThreads(secondAccount,review.review_id,[question.id]),/Review not found/);
  await asOwner(async ()=>{
    const state = await activity(page);
    assert.equal(state.waiting,false);
    assert.equal(state.responding,true);
    // An acknowledgement older than ten minutes falls back to waiting.
    await client.exec('reset role');
    await db.query("update wc_threads set ai_acknowledged_at=now()-interval '11 minutes' where id=$1",[question.thread_id]);
    await client.exec('set role authenticated');
    assert.equal((await activity(page)).waiting,true);
  });
  await assert.rejects(postReplyAs(first,review.review_id,question.id,'Bad link',{agent:'Claude',chatUrl:'http://insecure.example'}),/https chat URL/);
  const reply = await postReplyAs(first,review.review_id,question.id,'It means this.',{agent:'Claude',chatUrl:'https://claude.ai/chat/abc'});
  const {rows:[saved]} = await db.query('select agent,chat_url from wc_messages where id=$1',[reply.reply_id]);
  assert.deepEqual(saved,{agent:'Claude',chat_url:'https://claude.ai/chat/abc'});
  assert.equal((await db.query('select ai_acknowledged_at from wc_threads where id=$1',[question.thread_id])).rows[0].ai_acknowledged_at,null);
  await asOwner(async ()=>{
    assert.deepEqual(await activity(page),{page_id:page.page_id,open_threads:1,pending_threads:0,
      waiting:false,responding:false,unseen_reply:true});
    await db.query('select wc_mark_thread_seen($1)',[question.thread_id]);
    assert.equal((await activity(page)).unseen_reply,false);
    // A new comment in the same thread asks for the next reply.
    await add(page,'Thanks, and one more thing?',question.thread_id);
    assert.equal((await activity(page)).waiting,true);
  });
});

test('assistants can find pages with waiting comments without a link',async () => {
  const page = await asOwner(()=>library('https://example.com/list-pending','Listed document'));
  await asOwner(()=>add(page,'Waiting for a reply.'));
  const {pages} = await listPending(first,origin);
  const listed = pages.find(item=>item.page_id===page.page_id);
  assert.equal(listed.pending_comments,1);
  assert.equal(listed.link,origin+'/p/'+page.page_id);
  assert.ok(!(await listPending(secondAccount,origin)).pages.some(item=>item.page_id===page.page_id));
  await assert.rejects(listPending(reviewClient(owner,false),origin),/OAuth session is required/);
});

test('sharing a page asks for a summary first, and comments on the summary go to the review like page comments',async () => {
  const page = await asOwner(()=>library('https://example.com/summary','A study with three findings.'));
  const review = await resolvePage(first,page.page_id);
  assert.equal(review.summary.pending,true);
  assert.equal(review.summary.current,null);
  assert.match(review.summary.prompt,/key points, anecdotes, and proof points/);
  assert.match(review.instructions,/post_summary before acknowledging or replying/);
  await assert.rejects(postSummary(first,review.review_id,'Too early',{agent:'Claude'}),/complete document/);
  await walk(cursor=>readContent(first,review.review_id,cursor));
  await assert.rejects(postSummary(secondAccount,review.review_id,'Not yours',{agent:'Claude'}),/Review not found/);
  const saved = await postSummary(first,review.review_id,'## Key points\n- Three findings.',{agent:'Claude',chatUrl:'https://claude.ai/chat/s'});
  assert.equal(saved.already_saved,false);
  const retry = await postSummary(first,review.review_id,'A second try',{agent:'Claude'});
  assert.deepEqual([retry.summary_id,retry.already_saved],[saved.summary_id,true]);
  const {rows:[summary]} = await db.query('select * from wc_summaries where id=$1',[saved.summary_id]);
  assert.equal(summary.body,'## Key points\n- Three findings.');
  assert.equal(summary.agent,'Claude');
  assert.match(summary.prompt,/key points/);

  // A saved summary is not asked for again until the person asks for a new one, with their own prompt.
  const again = await resolvePage(first,page.page_id);
  assert.equal(again.summary.pending,false);
  assert.equal(again.summary.current.summary_id,saved.summary_id);
  const {thread,id:message} = await asOwner(async ()=>{
    await db.query('select wc_set_summary_prompt($1)',['Three bullets only.']);
    await db.query('select wc_request_summary($1)',[page.page_id]);
    const id = randomUUID();
    await db.query('select wc_add_summary_comment($1,$2,$3,$4,$5)',[page.page_id,saved.summary_id,
      JSON.stringify({kind:'html',exact:'Three findings.',prefix:'',suffix:'',start:15,end:30}),'Which three?',id]);
    const {rows:[row]} = await db.query('select thread_id from wc_messages where id=$1',[id]);
    const {rows:visible} = await db.query('select id from wc_summaries');
    assert.equal(visible.length,1);
    return {thread:row.thread_id,id};
  });
  const third = await resolvePage(first,page.page_id);
  assert.equal(third.summary.pending,true);
  assert.equal(third.summary.prompt,'Three bullets only.');
  await walk(cursor=>readContent(first,third.review_id,cursor));
  const discussion = await walk(cursor=>readComments(first,third.review_id,cursor));
  const item = discussion.flatMap(chunk=>chunk.items).find(entry=>entry.type==='thread' && entry.id===thread);
  assert.equal(item.summary_id,saved.summary_id);
  assert.deepEqual(discussion.flatMap(chunk=>chunk.pending_comment_ids),[message]);
  const reply = await postReply(first,third.review_id,message,'These three.');
  assert.equal(reply.already_answered,false);

  // Other accounts cannot comment on, request, or read this summary.
  await assert.rejects(asOwner(async ()=>{ await account(other);
    await db.query('select wc_add_summary_comment($1,$2,$3,$4,$5)',[page.page_id,saved.summary_id,
      JSON.stringify({kind:'html',exact:'Three'}),'Hi',randomUUID()]); }),/Page not found/);
  await assert.rejects(asOwner(async ()=>{ await account(other);await db.query('select wc_request_summary($1)',[page.page_id]); }),/Page not found/);
  assert.equal((await asOwner(async ()=>{ await account(other);return db.query('select id from wc_summaries where page_id=$1',[page.page_id]); })).rows.length,0);
  // An empty prompt restores the default.
  await asOwner(()=>db.query('select wc_set_summary_prompt($1)',['']));
  assert.match((await resolvePage(first,page.page_id)).summary.prompt,/key points/);
});

test('a canvas saves by revision, and an assistant can read, draw on and create canvases over MCP',async () => {
  const doc = {store:{'document:document':{id:'document:document',typeName:'document',gridSize:10,name:'',meta:{}}},schema:{schemaVersion:2,sequences:{}}};
  const {canvas,second} = await asOwner(async ()=>{
    const {rows:[{canvas}]} = await db.query("select wc_create_canvas('Plan') as canvas");
    const {rows:[{revision}]} = await db.query('select wc_save_canvas($1,$2,0) as revision',[canvas,JSON.stringify(doc)]);
    assert.equal(revision,1);
    // A save from an older revision is refused, so the browser merges first.
    await assert.rejects(db.query('select wc_save_canvas($1,$2,0)',[canvas,JSON.stringify(doc)]),/Canvas changed/);
    await assert.rejects(db.query('update wc_canvases set revision=9'),/permission denied/);
    const {rows:[{canvas:second}]} = await db.query("select wc_create_canvas(null) as canvas");
    return {canvas,second};
  });
  // Browser RPCs refuse assistant sessions, and assistant RPCs refuse browser sessions.
  await assert.rejects(reviewClient(owner,true).rpc('wc_save_canvas',{canvas,document:JSON.stringify(doc),base_revision:1}).then(r=>{if (r.error) throw r.error;}),/signed-in account/);
  await assert.rejects(reviewClient(owner,false).rpc('wc_review_read_canvas',{p_canvas:canvas}).then(r=>{if (r.error) throw r.error;}),/OAuth session/);

  const listed = await listCanvases(first,origin);
  assert.deepEqual(listed.canvases.map(item=>item.title).sort(),['Plan','Untitled canvas']);
  assert.equal(listed.canvases.find(item=>item.canvas_id===canvas).link,origin+'/c/'+canvas);
  assert.equal(canvasReference(origin+'/c/'+canvas,origin),canvas);
  assert.equal(canvasReference(origin+'/library?canvas='+canvas,origin),canvas);
  assert.throws(()=>canvasReference('https://elsewhere.example/c/'+canvas,origin),/canvas link/);

  const edited = await editCanvas(first,origin,canvas,[
    {_type:'create',shape:{_type:'rectangle',shapeId:'idea',x:0,y:0,w:200,h:100,text:'Idea'}},
    {_type:'create',shape:{_type:'ellipse',shapeId:'ship',x:400,y:0,w:200,h:100,text:'Ship'}},
    {_type:'create',shape:{_type:'arrow',shapeId:'flow',x1:200,y1:50,x2:400,y2:50,fromId:'idea',toId:'ship'}},
  ],'Claude');
  assert.equal(edited.revision,2);
  assert.equal(edited.created,3);
  const read = await getCanvas(first,origin,canvas);
  assert.equal(read.image,null);
  assert.match(read.result.image,/not opened/);
  assert.deepEqual(read.result.shapes.map(shape=>shape.shapeId),['idea','ship','flow']);
  assert.equal(read.result.shapes[2].toId,'ship');
  // An invalid action leaves the canvas as it was.
  await assert.rejects(editCanvas(first,origin,canvas,[{_type:'delete',shapeId:'idea'},{_type:'update',shape:{shapeId:'missing',text:'x'}}],'Claude'),/Action 2 \(update\)/);
  assert.equal((await getCanvas(first,origin,canvas)).result.revision,2);
  // The drawer learns which assistant drew, until the person opens the canvas.
  await asOwner(async ()=>{
    const {rows:[row]} = await db.query('select ai_edited_by, ai_edited_at > coalesce(seen_at,\'-infinity\') as unseen from wc_canvases where id=$1',[canvas]);
    assert.deepEqual(row,{ai_edited_by:'Claude',unseen:true});
    await db.query('select wc_mark_canvas_seen($1)',[canvas]);
    await db.query('select wc_set_canvas_preview($1,$2,2)',[canvas,'data:image/png;base64,iVBORw0KGgo=']);
  });
  const pictured = await getCanvas(first,origin,canvas);
  assert.deepEqual(pictured.image,{mimeType:'image/png',data:'iVBORw0KGgo='});
  assert.match(pictured.result.image,/current canvas/);

  // Another account sees none of it.
  assert.deepEqual((await listCanvases(secondAccount,origin)).canvases,[]);
  await assert.rejects(getCanvas(secondAccount,origin,canvas),/Canvas not found/);
  await assert.rejects(editCanvas(secondAccount,origin,second,[{_type:'delete',shapeId:'x'}],'Claude'),/Canvas not found/);

  // The MCP tools: create a new canvas with shapes, then read it back with its tool.
  const server = createReviewServer(first,origin);
  const mcp = new Client({name:'canvas-test',version:'1.0.0'});
  const [clientSide,serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  try {
    await mcp.connect(clientSide);
    assert.match(mcp.getInstructions(),/\/c\/ link/);
    const created = JSON.parse((await mcp.callTool({name:'create_canvas',arguments:{title:'Roadmap',agent:'ChatGPT',
      actions:[{_type:'create',shape:{_type:'note',shapeId:'q1',x:0,y:0,text:'Q1'}}]}})).content[0].text);
    assert.equal(created.revision,1);
    const result = await mcp.callTool({name:'get_canvas',arguments:{canvas:created.link}});
    assert.equal(JSON.parse(result.content[0].text).shapes[0].text,'Q1');
    const failed = await mcp.callTool({name:'edit_canvas',arguments:{canvas:created.link,agent:'ChatGPT',
      actions:[{_type:'create',shape:{_type:'note',shapeId:'q1',x:0,y:0}}]}});
    assert.equal(failed.isError,true);
    assert.match(JSON.parse(failed.content[0].text).error,/already used/);
  } finally {
    await mcp.close();
    await server.close();
  }
});
