export const maxArchiveBytes=20*1024*1024;
export const maxVideoBytes=16*1024*1024;
export const maxArticleVideoBytes=32*1024*1024;
export const maxArticleVideos=8;
export const archivePolicy="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; base-uri 'none'; form-action 'none'";

export type ArchiveVideo={digest:string;bytes:number};
export type ReadArchiveVideo=(video:ArchiveVideo)=>Promise<Blob>;
export const videoPath=(owner:string,digest:string)=>owner+'/media/'+digest+'.mp4';
export const archivePath=(owner:string,fingerprint:string)=>owner+'/archives/'+fingerprint+'.json';

// A figure drawn by the publisher's inline script. Saved layout runs the script
// in a separate sandboxed frame without network access or the library's origin.
// cssFrom names an earlier figure whose css this one shares.
export type ArchiveFigure={markup:string;css:string;cssFrom?:number;script:string;htmlClass:string;bodyClass:string};
export const maxArchiveFigures=12;
export const maxFigureScript=256*1024;
export const maxFigureMarkup=256*1024;
export const maxFigureCss=3*1024*1024;
export const figurePolicy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";

export type ArticleArchive = {
  version:1;
  html:string;
  missingAssets:number;
  videos?:ArchiveVideo[];
  figures?:ArchiveFigure[];
  // The Markdown source of a text document, so it can be edited again.
  markdown?:string;
};
export const maxMarkdownChars=500_000;

function isArchiveFigures(value:unknown) {
  return Array.isArray(value) && value.length<=maxArchiveFigures && value.every((figure,index)=>
    figure && typeof figure==='object' &&
    (figure.cssFrom===undefined || Number.isSafeInteger(figure.cssFrom) && figure.cssFrom>=0 && figure.cssFrom<index &&
      value[figure.cssFrom].cssFrom===undefined) &&
    typeof figure.markup==='string' && figure.markup.length<=maxFigureMarkup &&
    typeof figure.css==='string' && figure.css.length<=maxFigureCss &&
    typeof figure.script==='string' && figure.script.length>0 && figure.script.length<=maxFigureScript &&
    typeof figure.htmlClass==='string' && figure.htmlClass.length<=1024 &&
    typeof figure.bodyClass==='string' && figure.bodyClass.length<=1024);
}

export function isArticleArchive(value:unknown):value is ArticleArchive {
  if (!value || typeof value!=='object') return false;
  const archive=value as Partial<ArticleArchive>;
  if (archive.version!==1 || typeof archive.html!=='string' || archive.html.length>maxArchiveBytes ||
      typeof archive.missingAssets!=='number' || !Number.isSafeInteger(archive.missingAssets) || archive.missingAssets<0) return false;
  if (archive.figures!==undefined && !isArchiveFigures(archive.figures)) return false;
  if (archive.markdown!==undefined && (typeof archive.markdown!=='string' || archive.markdown.length>maxMarkdownChars)) return false;
  if (archive.videos===undefined) return true;
  if (!Array.isArray(archive.videos) || archive.videos.length>maxArticleVideos) return false;
  let total=0;
  const digests=new Set<string>();
  for (const video of archive.videos) {
    if (!video || typeof video.digest!=='string' || !/^[a-f0-9]{64}$/.test(video.digest) || digests.has(video.digest) ||
        !Number.isSafeInteger(video.bytes) || video.bytes<=0 || video.bytes>maxVideoBytes) return false;
    total+=video.bytes;
    digests.add(video.digest);
  }
  return total<=maxArticleVideoBytes;
}
