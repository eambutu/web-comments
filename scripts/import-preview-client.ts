import { sanitizeArticle } from '../src/article-sanitizer';
import { mountArchive } from '../src/archive-frame';
import { archivePolicy, type ArticleArchive } from '../shared/article-archive';

const payload=document.getElementById('snapshot')!;
const snapshot=JSON.parse(payload.textContent ?? '') as {html:string;archive?:ArticleArchive;videoFiles?:Record<string,string>};
if (snapshot.archive) {
  const archive=snapshot.archive;
  const frame=document.querySelector('iframe')!;
  frame.addEventListener('load',()=>{
    if (frame.contentDocument?.URL!=='about:srcdoc') return;
    mountArchive(frame,archive,async video=>{
      const base64=snapshot.videoFiles?.[video.digest];
      if (!base64 || base64.length!==4*Math.ceil(video.bytes/3)) throw Error('Missing preview video.');
      const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
      return new Blob([bytes],{type:'video/mp4'});
    });
    document.documentElement.dataset.previewReady='true';
  });
  frame.srcdoc='<html><head><meta http-equiv="Content-Security-Policy" content="'+archivePolicy+'"></head><body></body></html>';
} else {
  document.querySelector('.reader-content')!.innerHTML=sanitizeArticle(snapshot.html);
  document.documentElement.dataset.previewReady='true';
}
