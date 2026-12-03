import { escapeArticleText } from '../shared/article-text';
import { bundleArticle } from './article-archive';
import { describeFailure, download, ImportError, importUrl, loadPublicAssets, type LoadAsset } from './public-document';
import { ImportAudit } from './import-audit';

export { assetSizeLimit, budgetAssets, fileTooLarge, ImportError, importUrl, isPublicAddress, loadPublicAssets } from './public-document';
export { ImportAudit } from './import-audit';

const maxBytes=24*1024*1024;
const maxHtml=8*1024*1024;

export async function articleSnapshots(source:string,url:URL,load:LoadAsset,audit?:ImportAudit) {
  const trace=audit ?? new ImportAudit();
  let thrown=false;
  const archive=await trace.time('archive',bundleArticle(source,url,load,trace)).catch(error=>{
    trace.errors.archive=describeFailure(error);
    thrown=true;
    return null;
  });
  if (!archive) {
    // A returned failure names a page limit the user can act on. Thrown errors stay generic.
    const limit=thrown?undefined:trace.errors.archive?.detail;
    throw new ImportError('This page could not be saved in its original layout.'+(limit?' '+limit:''));
  }
  const attachments=archive.videoFiles.length?{videoFiles:archive.videoFiles}:{};
  return {kind:'html' as const,url:url.href,title:archive.title,html:archive.textFallback,
    complete:!archive.note,note:archive.note,archive:archive.bundle,...attachments};
}

const htmlContentTypes=['text/html','application/xhtml+xml','text/plain'];
export async function importDocument(input:string,audit?:ImportAudit,replay?:typeof download) {
  // Offline evaluations inject recorded HTTP responses. Service callers always use pinned public downloads.
  const signal=replay?new AbortController().signal:AbortSignal.timeout(25000);
  const read=replay ?? download;
  let sourceReady=false;
  try {
    const url=importUrl(input);
    const fetched=read(url,signal,
      'text/html, application/pdf;q=0.9, text/plain;q=0.5, */*;q=0.1',
      type=>htmlContentTypes.includes(type)?maxHtml:maxBytes);
    const {url:source,body,contentType,charset}=await (audit?audit.time('source',fetched):fetched);
    if (body.subarray(0,1024).includes('%PDF-')) return {kind:'pdf' as const,url:source.href,body};
    if (contentType==='application/pdf') throw new ImportError('The source returned a damaged or unsupported PDF.');
    if (htmlContentTypes.includes(contentType) || (body[0]===60 && body.length<=maxHtml)) {
      let decoder=new TextDecoder();
      try { if (charset) decoder=new TextDecoder(charset); } catch {}
      const assetSignal=replay?signal:AbortSignal.any([signal,AbortSignal.timeout(16000)]);
      const raw=decoder.decode(body);
      const markup=contentType==='text/plain'?'<article><pre>'+escapeArticleText(raw)+'</pre></article>':raw;
      sourceReady=true;
      // Video downloads start after static assets and have a separate, bounded deadline.
      let videoDeadline:AbortSignal|undefined;
      const videoSignal=()=>replay?signal:(videoDeadline ??= AbortSignal.timeout(30000));
      return await articleSnapshots(markup,source,loadPublicAssets(assetSignal,audit,read,videoSignal),audit);
    }
    throw new ImportError('Use a public HTML page or a direct PDF link.');
  } catch (error) {
    if (audit && !sourceReady) audit.errors.source=describeFailure(error,signal);
    if (error instanceof ImportError) throw error;
    if (signal.aborted) throw new ImportError('The source took too long to respond. Try again or use a direct link.',504);
    throw new ImportError('Could not reach the source. Check the link or try another public document.',502);
  }
}
export { HeldArchives } from './held-archives';
export { iconCandidates, iconType } from './site-icon';
