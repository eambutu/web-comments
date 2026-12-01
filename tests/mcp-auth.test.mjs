import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpAuthConfig, verifyMcpToken } from '../dist/mcp-auth.js';

const supabase='https://project.supabase.co';
const origin='https://comments.example';
const claimsFor=(overrides={})=>({iss:supabase+'/auth/v1',role:'authenticated',aud:'authenticated',sub:'user-1',client_id:'claude-client',...overrides});
const check=(claims,user={id:'user-1'})=>({claims:async()=>claims,user:async()=>user});

test('MCP is off until enabled, and an older single client ID still turns it on',()=>{
  assert.equal(mcpAuthConfig({},supabase,origin).enabled,false);
  assert.deepEqual(mcpAuthConfig({MCP_ENABLED:'true'},supabase,origin),
    {enabled:true,allowedClients:null,issuer:supabase+'/auth/v1',resource:origin+'/mcp'});
  const legacy=mcpAuthConfig({MCP_OAUTH_CLIENT_ID:'chatgpt'},supabase,origin);
  assert.equal(legacy.enabled,true);
  assert.deepEqual(legacy.allowedClients,['chatgpt']);
  assert.deepEqual(mcpAuthConfig({MCP_ENABLED:'1',MCP_OAUTH_CLIENT_IDS:' a, b ,'},supabase,origin).allowedClients,['a','b']);
  assert.equal(mcpAuthConfig({MCP_ENABLED:'false',MCP_OAUTH_CLIENT_ID:'x'},supabase,origin).enabled,false);
});

test('tokens from any registered assistant are accepted for their signed-in user',async ()=>{
  const open=mcpAuthConfig({MCP_ENABLED:'true'},supabase,origin);
  for (const client of ['claude-client','chatgpt-client','gemini-cli-client']) {
    assert.deepEqual(await verifyMcpToken(open,'token',check(claimsFor({client_id:client}))),{userId:'user-1',clientId:client});
  }
  assert.ok(await verifyMcpToken(open,'token',check(claimsFor({aud:[origin+'/mcp']}))));
});

test('tokens without a client, from another issuer, for another user or outside the allow list are refused',async ()=>{
  const open=mcpAuthConfig({MCP_ENABLED:'true'},supabase,origin);
  const refused=[
    [undefined,check(claimsFor())],
    ['token',check(null)],
    ['token',check(claimsFor({client_id:undefined}))],
    ['token',check(claimsFor({client_id:''}))],
    ['token',check(claimsFor({iss:'https://other.supabase.co/auth/v1'}))],
    ['token',check(claimsFor({role:'anon'}))],
    ['token',check(claimsFor({aud:'other'}))],
    ['token',check(claimsFor(),{id:'user-2'})],
    ['token',check(claimsFor(),{id:'user-1',is_anonymous:true})],
    ['token',check(claimsFor(),null)],
    ['token',{claims:async()=>{throw new Error('bad signature');},user:async()=>({id:'user-1'})}],
  ];
  for (const [token,checker] of refused) assert.equal(await verifyMcpToken(open,token,checker),null);
  const narrow=mcpAuthConfig({MCP_ENABLED:'true',MCP_OAUTH_CLIENT_IDS:'chatgpt-client'},supabase,origin);
  assert.equal(await verifyMcpToken(narrow,'token',check(claimsFor())),null);
  assert.ok(await verifyMcpToken(narrow,'token',check(claimsFor({client_id:'chatgpt-client'}))));
});
