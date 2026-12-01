// End-to-end OAuth test against a local Supabase stack with the OAuth server and dynamic client
// registration turned on (see docs/setup.md, "Test assistant connections locally").
// It registers a client the way Claude, ChatGPT and Gemini CLI do, completes authorization code +
// PKCE for a test user through the app's consent flow, then calls the MCP tools through /mcp.
//
//   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_PUBLISHABLE_KEY=… SUPABASE_SECRET_KEY=… npm run test:oauth
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const supabaseUrl=process.env.SUPABASE_URL;
const publishableKey=process.env.SUPABASE_PUBLISHABLE_KEY;
const secretKey=process.env.SUPABASE_SECRET_KEY;
if (!supabaseUrl || !publishableKey || !secretKey) {
  console.log('Skipped: set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY for a local stack.');
  process.exit(0);
}
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(new URL(supabaseUrl).origin)) {
  throw new Error('This test creates users and clients. Point it at a local Supabase stack only.');
}
const port=Number(process.env.OAUTH_TEST_PORT ?? 8788);
const origin=`http://127.0.0.1:${port}`;
const redirect='http://127.0.0.1:9/callback';
const base64url=bytes=>Buffer.from(bytes).toString('base64url');

const server=spawn(process.execPath,['dist/server.js'],{
  env:{...process.env,PUBLIC_ORIGIN:origin,PORT:String(port),SUPABASE_URL:supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY:publishableKey,MCP_ENABLED:'true',MCP_OAUTH_CLIENT_IDS:''},
  stdio:['ignore','pipe','inherit'],
});
await new Promise((resolve,reject)=>{
  server.stdout.on('data',chunk=>{if (String(chunk).includes('ready')) resolve();});
  server.on('exit',code=>reject(new Error('The app exited with '+code)));
});

let failed=false;
const step=async (label,task)=>{
  try { const value=await task();console.log('ok   '+label);return value; }
  catch (error) { console.log('FAIL '+label);throw error; }
};
try {
  await step('POST /mcp without a token answers 401 with resource metadata',async ()=>{
    const response=await fetch(origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    assert.equal(response.status,401);
    assert.match(response.headers.get('www-authenticate'),new RegExp(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`));
  });
  const discovery=await step('discovery advertises S256 and dynamic registration',async ()=>{
    const resource=await (await fetch(origin+'/.well-known/oauth-protected-resource/mcp')).json();
    const issuer=resource.authorization_servers[0];
    const metadata=await (await fetch(issuer+'/.well-known/oauth-authorization-server')).json();
    assert.equal(metadata.issuer,issuer);
    assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
    assert.ok(metadata.registration_endpoint);
    return metadata;
  });
  const client=await step('a client registers itself (DCR)',async ()=>{
    const response=await fetch(discovery.registration_endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({client_name:'Web Comments OAuth test',redirect_uris:[redirect],token_endpoint_auth_method:'none',
        grant_types:['authorization_code','refresh_token'],response_types:['code']})});
    const body=await response.json();
    assert.ok(response.ok,JSON.stringify(body));
    assert.ok(body.client_id);
    return body;
  });

  const admin=createClient(supabaseUrl,secretKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const email=`oauth-${randomUUID()}@example.test`,password=randomUUID();
  const {data:created,error:createError}=await admin.auth.admin.createUser({email,password,email_confirm:true});
  if (createError) throw createError;
  const browser=createClient(supabaseUrl,publishableKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {error:signInError}=await browser.auth.signInWithPassword({email,password});
  if (signInError) throw signInError;

  // The person's own data, written through the web app's RPCs.
  const body='Trees cool streets through shade and evaporation.';
  const digest=createHash('sha256').update(body).digest('hex');
  const {data:page,error:saveError}=await browser.rpc('wc_save_import',{source:'https://example.com/oauth-test',
    document_title:'OAuth test page',document_kind:'html',document_hash:digest,capture_fingerprint:digest,is_complete:true,
    note:'',document_text:body,snapshot_path:null,binary_path:null,snapshot_html:'<p>'+body+'</p>'});
  if (saveError) throw saveError;
  const question=randomUUID();
  const {error:addError}=await browser.rpc('wc_add_message',{page:page.page_id,version:page.version_id,thread:null,
    selection:{kind:'html',exact:'Trees cool streets',prefix:'',suffix:'',start:0,end:18},message:'How much cooler?',message_id:question});
  if (addError) throw addError;

  const verifier=base64url(randomBytes(32));
  const challenge=base64url(createHash('sha256').update(verifier).digest());
  const code=await step('authorization code + PKCE through /oauth/consent',async ()=>{
    const authorize=new URL(discovery.authorization_endpoint);
    for (const [key,value] of Object.entries({response_type:'code',client_id:client.client_id,redirect_uri:redirect,
      code_challenge:challenge,code_challenge_method:'S256',state:'test-state',resource:origin+'/mcp'})) authorize.searchParams.set(key,value);
    const response=await fetch(authorize,{redirect:'manual'});
    const consent=new URL(response.headers.get('location'));
    assert.equal(consent.origin+consent.pathname,origin+'/oauth/consent');
    const id=consent.searchParams.get('authorization_id');
    // These are the calls the consent page makes after the person signs in.
    const {data:details,error}=await browser.auth.oauth.getAuthorizationDetails(id);
    if (error) throw error;
    assert.equal(details.client.name,'Web Comments OAuth test');
    const {data:approved,error:approveError}=await browser.auth.oauth.approveAuthorization(id);
    if (approveError) throw approveError;
    const back=new URL(approved.redirect_url);
    assert.equal(back.searchParams.get('state'),'test-state');
    return back.searchParams.get('code');
  });
  const tokens=await step('the code exchanges for an access token',async ()=>{
    const response=await fetch(discovery.token_endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:redirect,client_id:client.client_id,code_verifier:verifier})});
    const body=await response.json();
    assert.ok(response.ok,JSON.stringify(body));
    const claims=JSON.parse(Buffer.from(body.access_token.split('.')[1],'base64url'));
    assert.equal(claims.client_id,client.client_id);
    assert.equal(claims.sub,created.user.id);
    console.log('     token aud='+JSON.stringify(claims.aud)+' alg='+JSON.parse(Buffer.from(body.access_token.split('.')[0],'base64url')).alg);
    return body;
  });

  const mcp=new Client({name:'oauth-local-test',version:'1.0.0'});
  await mcp.connect(new StreamableHTTPClientTransport(new URL(origin+'/mcp'),{
    requestInit:{headers:{Authorization:'Bearer '+tokens.access_token}}}));
  const call=async (name,args)=>{
    const result=await mcp.callTool({name,arguments:args});
    const value=JSON.parse(result.content[0].text);
    assert.ok(!result.isError,value.error);
    return value;
  };
  await step('list_pending_pages finds the page without a link',async ()=>{
    const {pages}=await call('list_pending_pages',{});
    assert.equal(pages.find(item=>item.page_id===page.page_id)?.pending_comments,1);
  });
  const review=await step('resolve_page, get_page_content and list_comments read both streams',async ()=>{
    const started=await call('resolve_page',{reference:origin+'/p/'+page.page_id});
    const content=await call('get_page_content',{review_id:started.review_id});
    assert.equal(content.text,body);
    const comments=await call('list_comments',{review_id:started.review_id});
    assert.deepEqual(comments.pending_comment_ids,[question]);
    return started;
  });
  await step('acknowledge_threads and post_replies save a named reply once',async ()=>{
    const ack=await call('acknowledge_threads',{review_id:review.review_id,comment_ids:[question]});
    assert.deepEqual(ack.acknowledged_comment_ids,[question]);
    const {results:[reply]}=await call('post_replies',{review_id:review.review_id,replies:[{comment_id:question,body:'About 2 °C in the shade.'}],
      agent:'Claude',chat_url:'https://claude.ai/chat/test'});
    const {data,error}=await browser.from('wc_messages').select('role,agent,chat_url').eq('id',reply.reply_id).single();
    const again=await call('post_reply',{review_id:review.review_id,comment_id:question,body:'Changed',agent:'Claude'});
    assert.equal(again.already_answered,true);
    if (error) throw error;
    assert.deepEqual(data,{role:'assistant',agent:'Claude',chat_url:'https://claude.ai/chat/test'});
  });
  await mcp.close();
  await step('a session token from the web app (no client_id) is refused',async ()=>{
    const {data:{session}}=await browser.auth.getSession();
    const response=await fetch(origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',
      Accept:'application/json, text/event-stream',Authorization:'Bearer '+session.access_token},body:'{}'});
    assert.equal(response.status,401);
  });
  await admin.auth.admin.deleteUser(created.user.id);
} catch (error) {
  failed=true;
  console.error(error);
} finally {
  server.kill();
}
process.exitCode=failed?1:0;
