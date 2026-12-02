// Access checks for /mcp. Any assistant that registered with our Supabase OAuth server
// (Claude, ChatGPT, Gemini, Gemini CLI…) can connect, as long as the token belongs to a signed-in
// user. MCP_OAUTH_CLIENT_IDS can narrow that to a fixed list of client IDs.

export type McpAuthConfig = {
  enabled:boolean;
  allowedClients:string[]|null;
  issuer:string;
  resource:string;
};

export function mcpAuthConfig(env:Record<string,string|undefined>,supabaseUrl:string,origin:string):McpAuthConfig {
  const list=(env.MCP_OAUTH_CLIENT_IDS ?? env.MCP_OAUTH_CLIENT_ID ?? '').split(',').map(id=>id.trim()).filter(Boolean);
  const flag=env.MCP_ENABLED?.trim().toLowerCase();
  // An older deployment that set one MCP_OAUTH_CLIENT_ID keeps working without MCP_ENABLED.
  const enabled=flag ? ['1','true','yes','on'].includes(flag) : list.length>0;
  return {enabled,allowedClients:list.length?list:null,issuer:supabaseUrl+'/auth/v1',resource:origin+'/mcp'};
}

type Claims = Record<string,unknown>;
export type TokenCheck = {
  claims(token:string):Promise<Claims|null>;
  user(token:string):Promise<{id:string;is_anonymous?:boolean}|null>;
};

// Supabase OAuth access tokens carry aud "authenticated". Accept the MCP resource too, in
// case a client's resource indicator is ever echoed into the token.
function audienceMatches(aud:unknown,resource:string) {
  const values=Array.isArray(aud)?aud:[aud];
  return values.some(value=>value==='authenticated' || value===resource);
}

export async function verifyMcpToken(config:McpAuthConfig,token:string|undefined,check:TokenCheck) {
  if (!token || token.length>16000) return null;
  const claims=await check.claims(token).catch(()=>null);
  const client=typeof claims?.client_id==='string' ? claims.client_id : '';
  if (!claims || !client || claims.iss!==config.issuer || claims.role!=='authenticated'
    || !audienceMatches(claims.aud,config.resource) || typeof claims.sub!=='string') return null;
  if (config.allowedClients && !config.allowedClients.includes(client)) return null;
  const user=await check.user(token).catch(()=>null);
  if (!user || user.is_anonymous || user.id!==claims.sub) return null;
  return {userId:user.id,clientId:client};
}
