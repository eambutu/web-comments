import { parseHTML } from 'linkedom';
import { download, importUrl, limitJobs } from './public-document';

// A page's favicon as a small data URL for the documents drawer, or null when the site has none
// we can show. Icons come from the page's own <link rel="icon"> tags, then /favicon.ico.
export const maxIconBytes=100*1024;
const maxHeadBytes=2*1024*1024;
const day=24*60*60*1000;
const cache=new Map<string,{icon:string|null;at:number}>();
const limit=limitJobs(6);

type Candidate={url:URL;score:number};

// Prefers a scalable icon, then the smallest declared size of at least 32px, then any icon,
// then the larger touch icons.
export function iconCandidates(html:string,base:URL):Candidate[] {
  const end=html.search(/<\/head>/i);
  const {document}=parseHTML(end<0?html:html.slice(0,end)+'</head></html>');
  let baseUrl=base;
  try {
    const href=document.querySelector('base[href]')?.getAttribute('href');
    if (href) baseUrl=new URL(href,base);
  } catch {}
  const found:Candidate[]=[];
  for (const link of document.querySelectorAll('link[rel][href]')) {
    const rel=(link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
    const touch=rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed');
    if (!rel.includes('icon') && !touch) continue;
    let url:URL;
    try { url=importUrl(new URL(link.getAttribute('href')!,baseUrl).href); } catch { continue; }
    const type=(link.getAttribute('type') ?? '').toLowerCase();
    const sizes=(link.getAttribute('sizes') ?? '').toLowerCase();
    const size=Math.max(0,...[...sizes.matchAll(/(\d+)x\d+/g)].map(match=>Number(match[1])));
    let score=touch?40:10;
    if (!touch && (type.includes('svg') || /\.svg(?:$|\?)/i.test(url.pathname) || sizes==='any')) score=0;
    else if (!touch && size>=32) score=5+size/1000;
    else if (!touch && size) score=20-size/100;
    found.push({url,score});
  }
  found.sort((a,b)=>a.score-b.score);
  return found;
}

const signatures:[number[],string][]=[
  [[0x89,0x50,0x4e,0x47],'image/png'],[[0,0,1,0],'image/x-icon'],[[0x47,0x49,0x46,0x38],'image/gif'],
  [[0xff,0xd8,0xff],'image/jpeg'],[[0x52,0x49,0x46,0x46],'image/webp'],
];
// The image type from the bytes, since servers often send icons as octet-stream.
export function iconType(body:Buffer,declared:string) {
  for (const [bytes,type] of signatures) if (bytes.every((byte,index)=>body[index]===byte)) return type;
  const start=body.subarray(0,512).toString('utf8').trimStart().toLowerCase();
  if (declared==='image/svg+xml' || start.startsWith('<svg') || (start.startsWith('<?xml') && start.includes('<svg'))) return 'image/svg+xml';
  return null;
}

async function fetchIcon(url:URL,signal:AbortSignal) {
  const {body,contentType}=await download(url,signal,'image/*',()=>maxIconBytes);
  const type=body.length?iconType(body,contentType):null;
  return type?'data:'+type+';base64,'+body.toString('base64'):null;
}

async function findIcon(page:URL,signal:AbortSignal) {
  const tried=new Set<string>();
  try {
    const {url,body,contentType}=await download(page,signal,'text/html',()=>maxHeadBytes);
    if (contentType==='application/pdf' || body.subarray(0,1024).includes('%PDF-')) return null;
    for (const {url:icon} of iconCandidates(body.toString('utf8'),url).slice(0,3)) {
      tried.add(icon.href);
      const found=await fetchIcon(icon,signal).catch(()=>null);
      if (found) return found;
    }
    page=url;
  } catch {}
  const fallback=new URL('/favicon.ico',page);
  if (tried.has(fallback.href)) return null;
  return fetchIcon(fallback,signal).catch(()=>null);
}

export async function siteIcon(address:string):Promise<string|null> {
  let page:URL;
  try { page=importUrl(address); } catch { return null; }
  const cached=cache.get(page.href);
  // A site without an icon, or one that failed to answer, is asked again sooner.
  if (cached && Date.now()-cached.at<(cached.icon?day:day/24)) return cached.icon;
  const icon=await limit(()=>findIcon(page,AbortSignal.timeout(8000))).catch(()=>null);
  if (cache.size>=2000) cache.delete(cache.keys().next().value!);
  cache.set(page.href,{icon,at:Date.now()});
  return icon;
}
