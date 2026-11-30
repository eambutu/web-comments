import type { ArchiveVideo, ReadArchiveVideo } from '../shared/article-archive';
import { hash } from './model';

export function mountVideos(frame:HTMLIFrameElement,entries:ArchiveVideo[],read?:ReadArchiveVideo) {
  const doc=frame.contentDocument!;
  const win=doc.defaultView!;
  const manifest=new Map(entries.map(entry=>[entry.digest,entry]));
  const requests=new Map<string,Promise<string>>();
  const urls:string[]=[];
  const active=()=>frame.isConnected && frame.contentDocument===doc;

  async function load(entry:ArchiveVideo,readVideo:ReadArchiveVideo) {
    const file=await readVideo(entry);
    if (file.size!==entry.bytes || await hash(await file.arrayBuffer())!==entry.digest) throw Error('Invalid video attachment.');
    if (!active()) throw Error('The article was closed.');
    const url=win.URL.createObjectURL(file.slice(0,file.size,'video/mp4'));
    urls.push(url);
    return url;
  }
  function unavailable(video:HTMLVideoElement) {
    if (!active() || !video.isConnected) return;
    const message=doc.createElement('span');
    message.setAttribute('role','status');
    message.textContent='This saved video could not be played. ';
    const original=video.dataset.wcOriginal;
    if (original && /^https?:\/\//i.test(original)) {
      const link=doc.createElement('a');
      link.href=original;link.textContent='Open video on original page';
      message.append(link);
    }
    video.replaceWith(message);
  }
  function attach(video:HTMLVideoElement) {
    const entry=manifest.get(video.dataset.wcVideo ?? '');
    if (!entry || !read) { unavailable(video);return; }
    let request=requests.get(entry.digest);
    if (!request) { request=load(entry,read);requests.set(entry.digest,request); }
    void request.then(url=>{
      if (!active() || !video.isConnected) return;
      video.src=url;
      if (video.hasAttribute('data-wc-autoplay') && !win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        video.muted=true;
        void video.play().catch(()=>{});
      }
    }).catch(()=>unavailable(video));
  }
  const observer=new win.IntersectionObserver(changes=>{
    for (const change of changes) if (change.isIntersecting) {
      observer.unobserve(change.target);
      attach(change.target as HTMLVideoElement);
    }
  },{rootMargin:'400px'});
  for (const video of doc.querySelectorAll<HTMLVideoElement>('video')) {
    if (!manifest.has(video.dataset.wcVideo ?? '')) { video.remove();continue; }
    video.controls=true;video.playsInline=true;video.preload='metadata';
    video.addEventListener('error',()=>unavailable(video),{once:true});
    observer.observe(video);
  }
  win.addEventListener('pagehide',()=>{
    observer.disconnect();
    for (const url of urls) win.URL.revokeObjectURL(url);
  },{once:true});
}
