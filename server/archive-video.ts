import { createHash } from 'node:crypto';
import { maxArticleVideoBytes, maxArticleVideos, maxVideoBytes, type ArchiveVideo } from '../shared/article-archive';
import { assetContext, assetSource, type Failure, type ImportAudit } from './import-audit';
import { assetSizeLimit, describeFailure, importUrl, type LoadAsset } from './public-document';

export type VideoFile={video:ArchiveVideo;body:Buffer};

// A complete MP4 has a file-type box, movie metadata and media data. Reject
// still-image containers and partial downloads even when the server says video/mp4.
function isMp4(body:Buffer) {
  if (body.length<16 || body.toString('ascii',4,8)!=='ftyp') return false;
  const typeEnd=body.readUInt32BE(0);
  if (typeEnd<16 || typeEnd>body.length || typeEnd>4096 || typeEnd%4) return false;
  let compatible=false;
  for (let i=8;i<typeEnd;i+=4) {
    if (i!==12 && /^(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(body.toString('ascii',i,i+4))) compatible=true;
  }
  if (!compatible || /^(?:avif|avis|heic|mif1|M4A )$/.test(body.toString('ascii',8,12))) return false;
  let moov=false,mdat=false;
  for (let i=typeEnd;i<body.length;) {
    if (i+8>body.length) return false;
    let size=body.readUInt32BE(i) || body.length-i;
    const tag=body.toString('ascii',i+4,i+8);
    if (size===1) {
      if (i+16>body.length || body.readUInt32BE(i+8)!==0) return false;
      size=body.readUInt32BE(i+12);
      if (size<16) return false;
    }
    if (size<8 || i+size>body.length) return false;
    moov ||= tag==='moov' && size>8;
    mdat ||= tag==='mdat' && size>8;
    i+=size;
  }
  return moov && mdat;
}

// Keep source candidates outside the document. Only the digest of an accepted
// attachment may get back into a player. A poster uses the normal image budget.
export function prepareVideos(document:Document,base:URL,address:URL) {
  return Array.from(document.querySelectorAll('video'),original=>{
    const sources=[original.getAttribute('src'),...Array.from(original.querySelectorAll('source[src]'))
      .filter(el=>!el.getAttribute('type') || /^video\/mp4(?:\s*;|$)/i.test(el.getAttribute('type')!))
      .map(el=>el.getAttribute('src'))].filter((raw):raw is string=>!!raw?.trim());
    const urls=new Set<string>();
    for (const raw of sources) {
      try { urls.add(importUrl(new URL(raw,base).href).href); } catch { /* Unusable candidate. */ }
    }
    const link=new URL(address);
    link.hash=original.closest('figure[id]')?.id || original.id;
    const element=document.createElement('video');
    for (const name of ['id','class','style','width','height','aria-label','poster','loop','muted']) {
      if (original.hasAttribute(name)) element.setAttribute(name,original.getAttribute(name)!);
    }
    // Muted autoplay loops are part of the figure. The frame forbids the attribute, so the
    // library starts playback itself.
    if (original.hasAttribute('autoplay') && original.hasAttribute('muted')) element.setAttribute('data-wc-autoplay','');
    const context=assetContext(original);
    original.replaceWith(element);
    const source=assetSource(sources[0] ?? original.querySelector('source[src]')?.getAttribute('src'),base);
    return {element,urls,source,context,link:link.href};
  });
}

// Start each player's first MP4 early. Capture reads the same memoized downloads
// in document order, so its limits and budget order are unchanged.
export function prefetchVideos(players:ReturnType<typeof prepareVideos>,load:LoadAsset):LoadAsset {
  const pending=new Map<string,ReturnType<LoadAsset>>();
  const memo:LoadAsset=(url,kind)=>{
    let result=pending.get(url.href);
    if (!result) pending.set(url.href,result=load(url,kind));
    return result;
  };
  for (const {urls} of players.slice(0,maxArticleVideos)) {
    const href=urls.values().next().value;
    if (href) memo(new URL(href),'video').catch(()=>null);
  }
  return memo;
}

export async function captureVideos(players:ReturnType<typeof prepareVideos>,load:LoadAsset,missing:Set<string>,audit?:ImportAudit) {
  const files=new Map<string,VideoFile>();
  const requests=new Map<string,ArchiveVideo|Failure>();
  let total=0;
  async function read(href:string):Promise<ArchiveVideo|Failure> {
    if (requests.size>=maxArticleVideos) return {code:'resource-limit',detail:'The article reached its eight MP4 requests.'};
    const asset=await load(new URL(href),'video');
    if (!asset) return {code:'unavailable',detail:'No MP4 was downloaded.'};
    assetSizeLimit('video',asset.contentType);
    const bytes=asset.body.length;
    if (bytes>maxVideoBytes) return {code:'file-size-limit',detail:'The MP4 exceeds 16 MiB.'};
    if (!isMp4(asset.body)) return {code:'unsupported-video',detail:'The response was not a complete MP4 file.'};
    const digest=createHash('sha256').update(asset.body).digest('hex');
    const previous=files.get(digest);
    if (previous) return previous.video;
    if (total+bytes>maxArticleVideoBytes) return {code:'download-byte-limit',detail:'The article reached its 32 MiB MP4 budget.'};
    total+=bytes;
    const video={digest,bytes};
    files.set(digest,{video,body:asset.body});
    return video;
  }
  for (const {element,urls,source,context,link} of players) {
    for (const href of urls) {
      let result=requests.get(href);
      if (!result) {
        result=await read(href).catch(error=>describeFailure(error));
        if (requests.size<maxArticleVideos) requests.set(href,result);
      }
      if ('digest' in result) {
        element.setAttribute('data-wc-video',result.digest);
        element.setAttribute('data-wc-original',link);
        element.setAttribute('controls','');
        element.setAttribute('playsinline','');
        element.setAttribute('preload','metadata');
        audit?.record('archive','video',href,context,'saved','mp4-attachment','Saved a '+result.bytes+'-byte private MP4 attachment.',result.digest);
        break;
      }
      audit?.record('archive','video',href,context,'missing',result.code,result.detail);
    }
    if (element.hasAttribute('data-wc-video')) continue;
    if (!urls.size) audit?.record('archive','video',source,context,'omitted','no-mp4-source','No public MP4 source in the video element.');
    missing.add(urls.values().next().value ?? link);
    const fallback=element.ownerDocument.createElement('a');
    fallback.setAttribute('href',link);
    fallback.setAttribute('target','_blank');
    fallback.setAttribute('rel','noopener noreferrer');
    fallback.textContent='Open video on original page';
    if (element.id) fallback.id=element.id;
    const poster=element.getAttribute('poster');
    if (poster) {
      const img=element.ownerDocument.createElement('img');
      for (const name of ['class','style','width','height']) if (element.hasAttribute(name)) img.setAttribute(name,element.getAttribute(name)!);
      img.setAttribute('src',poster);
      img.setAttribute('alt',element.getAttribute('aria-label') || 'Video poster');
      fallback.prepend(img);
    }
    element.replaceWith(fallback);
  }
  return [...files.values()];
}
