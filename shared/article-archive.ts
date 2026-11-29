export const maxArchiveBytes=12*1024*1024;
export const maxVideoBytes=16*1024*1024;
export const maxArticleVideoBytes=32*1024*1024;
export const maxArticleVideos=8;
export const archivePolicy="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; base-uri 'none'; form-action 'none'";

export type ArchiveVideo={digest:string;bytes:number};
export type ReadArchiveVideo=(video:ArchiveVideo)=>Promise<Blob>;
export const videoPath=(owner:string,digest:string)=>owner+'/media/'+digest+'.mp4';

export type ArticleArchive = {
  version:1;
  html:string;
  missingAssets:number;
  videos?:ArchiveVideo[];
};

export function isArticleArchive(value:unknown):value is ArticleArchive {
  if (!value || typeof value!=='object') return false;
  const archive=value as Partial<ArticleArchive>;
  if (archive.version!==1 || typeof archive.html!=='string' || archive.html.length>maxArchiveBytes ||
      typeof archive.missingAssets!=='number' || !Number.isSafeInteger(archive.missingAssets) || archive.missingAssets<0) return false;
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
