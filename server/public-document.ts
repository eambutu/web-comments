import { lookup } from 'node:dns/promises';
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { maxArticleImageBytes, maxInlineSvgBytes, maxRasterSvgBytes } from './article-image';
import { maxArticleVideoBytes, maxArticleVideos, maxVideoBytes } from '../shared/article-archive';
import type { AssetKind, Failure, ImportAudit } from './import-audit';

export type { AssetKind } from './import-audit';
export type ArticleAsset={body:Buffer;url:URL;contentType:string};
export type LoadAsset=(url:URL,kind:AssetKind)=>Promise<ArticleAsset|null>;
const imageContentType=/^image\/(?:avif|gif|jpeg|png|webp)$/i;

export class ImportError extends Error {
  constructor(message:string,readonly status=422,readonly reason='conversion') { super(message); }
}

export function describeFailure(error:unknown,signal?:AbortSignal):Failure {
  if (error instanceof ImportError) return {code:error.reason,detail:error.message};
  if (signal?.aborted) return {code:'timeout',detail:'The import download deadline expired.'};
  const cause=error as NodeJS.ErrnoException|undefined;
  const code=cause?.code;
  return {code:['ENOTFOUND','EAI_AGAIN'].includes(code ?? '')?'dns':'request-failed',
    detail:[code,cause?.message || 'The request failed.'].filter(Boolean).join(' · ')};
}

export function importUrl(value:string) {
  try {
    const url=new URL(value);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.port || url.href.length>2048) throw Error();
    url.hash='';
    return url;
  } catch {
    throw new ImportError('Enter a public http:// or https:// article or PDF link.',400,'invalid-url');
  }
}

export function isPublicAddress(address:string) {
  if (!ipaddr.isValid(address)) return false;
  const ip=ipaddr.process(address);
  return ip.range()==='unicast' &&
    (ip.kind()==='ipv4' || (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'),3));
}

async function awaitLookup(host:string,signal:AbortSignal) {
  signal.throwIfAborted();
  return new Promise<Awaited<ReturnType<typeof lookupForImport>>>((resolve,reject)=>{
    const onAbort=()=>reject(signal.reason);
    signal.addEventListener('abort',onAbort,{once:true});
    void lookupForImport(host).then(resolve,reject).finally(()=>signal.removeEventListener('abort',onAbort));
  });
}
function lookupForImport(host:string) {
  return lookup(host,{all:true,verbatim:true});
}

// Articles can request a hundred figures from one host. Reusing a connection skips a
// TLS handshake per file. Each agent only ever connects to the one validated address in
// its key, and idle sockets close after a few seconds.
const agents=new Map<string,HttpAgent>();
function pinnedAgent(url:URL,address:{address:string;family:number}) {
  const key=url.protocol+'//'+url.hostname+'|'+address.address;
  let agent=agents.get(key);
  if (!agent) {
    const options={keepAlive:true,keepAliveMsecs:1000,maxSockets:6,maxFreeSockets:6,timeout:30000};
    agent=url.protocol==='https:'?new HttpsAgent(options):new HttpAgent(options);
    agents.set(key,agent);
    // Drop the agent with its last idle socket so the map stays small.
    const idle=setInterval(()=>{
      if (Object.keys(agent!.sockets).length || Object.keys(agent!.requests).length) return;
      clearInterval(idle);
      agent!.destroy();
      if (agents.get(key)===agent) agents.delete(key);
    },5000);
    idle.unref();
  }
  return agent;
}

async function publicResponse(url:URL,signal:AbortSignal,accept:string) {
  const host=url.hostname.replace(/^\[|\]$/g,'');
  const addresses=await awaitLookup(host,signal);
  if (!addresses.length || addresses.some(record=>!isPublicAddress(record.address))) {
    throw new ImportError('This address is unavailable for public imports.',400,'non-public-address');
  }
  // Pin the validated address for this connection, including on redirects.
  const address=addresses.find(record=>record.family===4) ?? addresses[0];
  const request=url.protocol==='https:'?httpsRequest:httpRequest;
  return new Promise<IncomingMessage>((resolve,reject)=>{
    const query=request(url,{
      signal,agent:pinnedAgent(url,address),family:address.family,
      lookup:(_host,_options,callback)=>callback(null,address.address,address.family),
      headers:{
        'User-Agent':'WebComments/1.0 (public document importer)',
        'Accept':accept,
        'Accept-Encoding':'identity',
      },
    },resolve);
    query.on('error',reject);
    query.end();
  });
}

type Download={url:URL;contentType:string;charset:string|undefined;body:Buffer};

export async function download(
  url:URL,signal:AbortSignal,accept:string,maxSize:(contentType:string)=>number,
):Promise<Download> {
  for (let hop=0;hop<=5;hop++) {
    const response=await publicResponse(url,signal,accept);
    let complete=false;
    try {
      const status=response.statusCode ?? 0;
      if ([301,302,303,307,308].includes(status) && response.headers.location) {
        url=importUrl(new URL(response.headers.location,url).href);
        continue;
      }
      if (status!==200) throw new ImportError('The source did not provide a public document (HTTP '+status+').',422,'http-status');
      const type=response.headers['content-type'] ?? '';
      const contentType=type.toLowerCase().split(';')[0].trim();
      const limit=maxSize(contentType);
      const encoding=response.headers['content-encoding']?.toLowerCase().trim() ?? 'identity';
      const decoder=encoding==='gzip'?createGunzip():
        encoding==='br'?createBrotliDecompress():
        encoding==='deflate'?createInflate():null;
      if (!decoder && encoding!=='identity') throw new ImportError('This source uses an unsupported compression format.',422,'unsupported-encoding');
      if (Number(response.headers['content-length'])>limit) throw fileTooLarge(limit);
      if (decoder) response.on('error',error=>decoder.destroy(error));
      const stream=decoder?response.pipe(decoder):response;
      const chunks:Buffer[]=[];
      let bytes=0;
      for await (const chunk of stream) {
        bytes+=chunk.length;
        if (bytes>limit) throw fileTooLarge(limit);
        chunks.push(chunk);
      }
      complete=response.complete;
      return {url,contentType,charset:type.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1],body:Buffer.concat(chunks,bytes)};
    } finally {
      // A fully read response returns its socket to the agent. Anything else closes it.
      if (!complete) response.destroy();
    }
  }
  throw new ImportError('The source redirected too many times.',422,'redirect-limit');
}

export function fileTooLarge(limit:number) {
  return new ImportError('This document is too large to import (limit '+limit+' bytes).',413,'file-size-limit');
}

const acceptAsset:Record<AssetKind,string>={
  image:'image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml',
  style:'text/css',
  font:'font/woff2,font/woff,font/ttf,font/otf,application/octet-stream;q=0.5',
  video:'video/mp4,application/mp4;q=0.9,application/octet-stream;q=0.5',
  data:'*/*',
};
// Object stores often serve files without a specific type. Image bytes are checked
// by their signature before they are embedded.
const genericContentType=/^(?:application|binary)\/octet-stream$/;
const maxDataBytes=1024*1024;
// Utility-class frameworks ship one large sheet per site. Saving prunes rules no element uses.
export const maxStylesheetBytes=4*1024*1024;

export function assetSizeLimit(kind:AssetKind,type:string) {
  if (kind==='video') {
    if (['video/mp4','application/mp4','application/octet-stream'].includes(type)) return maxVideoBytes;
    throw new ImportError('Unsupported MP4 content type: '+(type || '(none)')+'.',422,'unsupported-content-type');
  }
  // Script data is parsed as text and never embedded as delivered.
  if (kind==='data') return maxDataBytes;
  if ((kind==='image' && !imageContentType.test(type) && type!=='image/svg+xml' && !genericContentType.test(type)) || (kind==='style' && type!=='text/css') ||
      (kind==='font' && !/^(font\/|application\/(?:font|x-font|octet-stream|vnd\.ms-fontobject))/.test(type))) {
    throw new ImportError('Unsupported '+kind+' content type: '+(type || '(none)')+'.',422,'unsupported-content-type');
  }
  return kind==='image'?(type==='image/svg+xml'?maxRasterSvgBytes:maxArticleImageBytes):kind==='style'?maxStylesheetBytes:1024*1024;
}

// Like a browser's per-host connection pool, cap parallel asset downloads to each
// host so a stylesheet with dozens of font faces does not open dozens of connections.
// Separate hosts (a font CDN beside the publisher) download independently.
export function limitJobs(max:number) {
  let active=0;
  const queue:(()=>void)[]=[];
  return async <T>(task:()=>Promise<T>)=>{
    // A finished job hands its slot straight to the next waiter.
    if (active>=max) await new Promise<void>(resolve=>queue.push(resolve));
    else active++;
    try { return await task(); }
    finally {
      const next=queue.shift();
      if (next) next();
      else active--;
    }
  };
}

export function loadPublicAssets(signal:AbortSignal,audit?:ImportAudit,read=download,videoSignal=()=>signal):LoadAsset {
  const hosts=new Map<string,ReturnType<typeof limitJobs>>(),limitVideos=limitJobs(4);
  const limitHost=(host:string)=>{
    let limit=hosts.get(host);
    if (!limit) hosts.set(host,limit=limitJobs(6));
    return limit;
  };
  return budgetAssets(async (url,kind)=>(kind==='video'?limitVideos:limitHost(url.hostname))(async ()=>{
    const started=performance.now();
    const result=await read(importUrl(url.href),kind==='video'?videoSignal():signal,acceptAsset[kind],type=>assetSizeLimit(kind,type))
      .catch(error=>{ audit?.downloaded(url,performance.now()-started,0);throw error; });
    audit?.downloaded(url,performance.now()-started,result.body.length);
    return result;
  }),signal,audit,videoSignal);
}

export function budgetAssets(load:LoadAsset,signal:AbortSignal,audit?:ImportAudit,videoSignal=()=>signal):LoadAsset {
  function pool(bytes:number,count:number,detail:string) {
    return {bytes,count,detail,total:0,accounted:Promise.resolve(),cached:new Map<string,Promise<ArticleAsset|null>>()};
  }
  const assets=pool(16*1024*1024,240,'The 16 MiB shared download budget was exhausted.');
  const videos=pool(maxArticleVideoBytes,maxArticleVideos,'The 32 MiB MP4 download budget was exhausted.');
  // Large SVG figures are drawn to small PNGs before they are saved, so they draw on a
  // budget of their own instead of crowding out the page's other images and fonts.
  const vectors=pool(64*1024*1024,0,'The 64 MiB SVG figure download budget was exhausted.');
  return async (url,kind)=>{
    const group=kind==='video'?videos:assets;
    const deadline=kind==='video'?videoSignal():signal;
    const key=kind+' '+url.href;
    let item=group.cached.get(key);
    if (!item) {
      const budget={code:'download-byte-limit',detail:group.detail};
      if (deadline.aborted || group.cached.size>=group.count || group.total>=group.bytes) {
        audit?.downloadFailed(kind,url,deadline.aborted?describeFailure(deadline.reason,deadline):
          group.cached.size>=group.count?{code:'resource-limit',detail:'The import reached '+group.count+' distinct requests in this budget.'}:budget);
        return null;
      }
      const pending=load(url,kind).catch(error=>{
        audit?.downloadFailed(kind,url,describeFailure(error,deadline));
        return null;
      });
      // Downloads run concurrently. Assign the budget in request order so slow
      // figures have the same priority across repeated captures.
      item=group.accounted.then(async ()=>{
        const asset=await pending;
        if (!asset) return null;
        const counted=kind==='image' && asset.contentType==='image/svg+xml' && asset.body.length>maxInlineSvgBytes?vectors:group;
        counted.total+=asset.body.length;
        if (counted.total<=counted.bytes) return asset;
        audit?.downloadFailed(kind,url,counted===vectors?{code:'download-byte-limit',detail:vectors.detail}:budget);
        return null;
      });
      group.accounted=item.then(()=>{});
      group.cached.set(key,item);
    }
    return item;
  };
}
