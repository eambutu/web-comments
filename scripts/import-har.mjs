import { readFile } from 'node:fs/promises';

// A HAR with response bodies preserves CDN query variants, redirects and HTTP failures.
// Nothing from the recording is sent over the network or copied into the report wholesale.
export async function harDownloader(path,{importUrl,ImportError,fileTooLarge}) {
  const har=JSON.parse(await readFile(path,'utf8'));
  if (!Array.isArray(har.log?.entries)) throw Error('Expected a HAR with log.entries.');
  const responses=new Map();
  for (const entry of har.log.entries) {
    if (entry.request?.method!=='GET' || !entry.response) continue;
    let url;
    try { url=importUrl(entry.request.url); } catch { continue; }
    const res=entry.response;
    if (res.status===304 && responses.has(url.href)) continue;
    responses.set(url.href,res);
  }
  return async (url,_signal,_accept,maxSize)=>{
    for (let hop=0;hop<=5;hop++) {
      const response=responses.get(url.href);
      if (!response) throw new ImportError('No matching GET response in the HAR.',422,'not-in-capture');
      const header=name=>response.headers?.find(h=>h.name.toLowerCase()===name)?.value;
      const location=response.redirectURL || header('location');
      if ([301,302,303,307,308].includes(response.status) && location) {
        url=importUrl(new URL(location,url).href);
        continue;
      }
      if (response.status!==200) throw new ImportError('Recorded HTTP '+response.status+' for '+url.href,422,'http-status');
      const content=response.content;
      const type=header('content-type') || content?.mimeType || '';
      const contentType=type.split(';')[0].trim().toLowerCase();
      const limit=maxSize(contentType);
      if (typeof content?.text!=='string') throw new ImportError('The HAR recorded the request without its response body.',422,'body-not-captured');
      if (content.encoding && content.encoding!=='base64') throw new ImportError('Unsupported HAR response encoding.',422,'unsupported-encoding');
      const base64=content.encoding==='base64';
      const body=Buffer.from(content.text,base64?'base64':'utf8');
      if (body.length>limit) throw fileTooLarge(limit);
      const charset=base64?type.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1]:'utf-8';
      return {url,body,contentType,charset};
    }
    throw new ImportError('The recording redirected too many times.',422,'redirect-limit');
  };
}
