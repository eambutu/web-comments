// Checks that AI assistants can discover and start the OAuth flow for /mcp.
// Usage: npm run mcp:check [-- https://your-app.example]
// It reads public metadata only and never sends credentials.
const origin=new URL(process.argv[2] || process.env.PUBLIC_ORIGIN || 'https://web-comments-rysl.onrender.com').origin;
let failed=0;
function report(ok,label,detail='') {
  if (!ok) failed++;
  console.log((ok?'ok   ':'FAIL ')+label+(detail?' · '+detail:''));
}
async function json(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(15000)});
  const text=await response.text();
  let body=null;
  try { body=JSON.parse(text); } catch {}
  return {status:response.status,body,text:text.slice(0,200)};
}

const resource=await json(origin+'/.well-known/oauth-protected-resource/mcp').catch(error=>({status:0,text:String(error)}));
report(resource.status===200 && resource.body?.resource===origin+'/mcp','protected-resource metadata names '+origin+'/mcp',
  resource.status===200?'':'HTTP '+resource.status+' '+resource.text);
const issuer=resource.body?.authorization_servers?.[0];
report(typeof issuer==='string','an authorization server is listed',issuer ?? '');

if (issuer) {
  const url=new URL(issuer);
  // RFC 8414 inserts the well-known segment before the issuer path. Some local stacks only
  // serve the appended form, so try both and say which one answered.
  const candidates=[url.origin+'/.well-known/oauth-authorization-server'+url.pathname.replace(/\/$/,''),
    issuer.replace(/\/$/,'')+'/.well-known/oauth-authorization-server'];
  let server=null,where='';
  for (const candidate of candidates) {
    const result=await json(candidate).catch(error=>({status:0,text:String(error)}));
    if (result.status===200 && result.body?.issuer) { server=result.body;where=candidate;break; }
    where=candidate+' → HTTP '+result.status+' '+result.text;
  }
  report(!!server,'authorization-server metadata is served (OAuth server enabled)',where);
  if (server) {
    report(server.issuer===issuer,'issuer matches the listed authorization server',server.issuer);
    report(server.code_challenge_methods_supported?.includes('S256'),'PKCE S256 is advertised',
      JSON.stringify(server.code_challenge_methods_supported ?? null));
    report(typeof server.registration_endpoint==='string','dynamic client registration endpoint is advertised',
      server.registration_endpoint ?? 'turn on dynamic client registration in Supabase');
    report(typeof server.authorization_endpoint==='string' && typeof server.token_endpoint==='string',
      'authorization and token endpoints are advertised');
  }
}

const mcp=await fetch(origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'mcp-check',version:'1'}}}),
  signal:AbortSignal.timeout(15000)}).catch(error=>({status:0,headers:new Headers(),error}));
const challenge=mcp.headers.get('www-authenticate') ?? '';
report(mcp.status===401,'POST /mcp without a token answers 401',mcp.status===503?'503: set MCP_ENABLED=true on the server':'HTTP '+mcp.status);
report(challenge.includes('resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp"'),
  'the 401 points to the protected-resource metadata',challenge || 'no WWW-Authenticate header');

const config=await json(origin+'/config.json').catch(()=>({status:0}));
report(config.body?.mcpEnabled===true,'/config.json reports mcpEnabled',JSON.stringify(config.body?.mcpEnabled ?? null));

console.log(failed?`\n${failed} check(s) failed for ${origin}.`:`\nAll checks passed for ${origin}.`);
process.exitCode=failed?1:0;
