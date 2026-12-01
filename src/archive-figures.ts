import type { ArchiveFigure } from '../shared/article-archive';

// Script-drawn figures run in their own sandboxed frames, layered by the library page over
// slots in the scriptless saved layout. The saved frame cannot host them itself: a nested
// frame would inherit its no-scripts sandbox. Until a figure reports its size, or if it
// navigates or never starts, the slot's placeholder links to the original page. A figure
// is never given up for being slow: Chromium pauses rendering in offscreen cross-origin
// frames, so a figure started ahead of the viewport may only draw once it scrolls in.
export function mountFigures(frame:HTMLIFrameElement,shell:HTMLElement,figures:ArchiveFigure[]) {
  const doc=frame.contentDocument!;
  const win=doc.defaultView!;
  const overlays:{slot:HTMLElement;overlay:HTMLIFrameElement;stop:()=>void}[]=[];
  let scheduled=0;

  function place() {
    scheduled=0;
    const top=frame.offsetTop+frame.clientTop,left=frame.offsetLeft+frame.clientLeft;
    for (const {slot,overlay} of overlays) {
      const rect=slot.getBoundingClientRect();
      overlay.style.top=top+rect.top+'px';
      overlay.style.left=left+rect.left+'px';
      overlay.style.width=rect.width+'px';
      overlay.style.height=rect.height+'px';
    }
  }
  const schedule=()=>{ if (!scheduled) scheduled=requestAnimationFrame(place); };

  function start(slot:HTMLElement,figure:ArchiveFigure) {
    const token=crypto.randomUUID();
    const overlay=document.createElement('iframe');
    overlay.className='archive-figure';
    overlay.title='Interactive figure from the original article';
    overlay.setAttribute('sandbox','allow-scripts');
    overlay.referrerPolicy='no-referrer';
    overlay.src='/figure-frame';
    // Transparent rather than hidden: Chromium never renders a hidden cross-origin frame,
    // so its size observer would never report and the figure would never appear.
    overlay.style.opacity='0';
    overlay.style.pointerEvents='none';
    let loads=0,live=false;
    function stop() {
      overlay.remove();
      window.removeEventListener('message',receive);
      const index=overlays.findIndex(entry=>entry.overlay===overlay);
      if (index>=0) overlays.splice(index,1);
      slot.style.height='';
      for (const child of slot.children) (child as HTMLElement).style.visibility='';
    }
    function receive(event:MessageEvent) {
      if (event.source!==overlay.contentWindow || event.data?.wcFigure!==token) return;
      const height=Number(event.data.height);
      if (!Number.isFinite(height) || height<=0 || height>4000) return;
      if (!live) {
        live=true;
        overlay.style.opacity='';
        overlay.style.pointerEvents='';
        for (const child of slot.children) (child as HTMLElement).style.visibility='hidden';
      }
      slot.style.height=height+'px';
      schedule();
    }
    overlay.addEventListener('load',()=>{
      // A second load means the publisher script navigated its frame away.
      if (++loads>1) { stop();return; }
      const css=figure.cssFrom===undefined?figure.css:figures[figure.cssFrom]?.css ?? '';
      overlay.contentWindow?.postMessage({token,...figure,css},'*');
    });
    window.addEventListener('message',receive);
    overlays.push({slot,overlay,stop});
    shell.append(overlay);
    schedule();
  }

  const observer=new win.IntersectionObserver(changes=>{
    for (const change of changes) if (change.isIntersecting) {
      observer.unobserve(change.target);
      const index=Number((change.target as HTMLElement).dataset.wcFigureSlot);
      if (figures[index]) start(change.target as HTMLElement,figures[index]);
    }
  },{rootMargin:'600px'});
  for (const slot of doc.querySelectorAll<HTMLElement>('[data-wc-figure-slot]')) observer.observe(slot);

  doc.addEventListener('scroll',schedule,{passive:true,capture:true});
  win.addEventListener('resize',schedule);
  window.addEventListener('resize',schedule);
  const resized=new win.ResizeObserver(schedule);
  resized.observe(doc.documentElement);
  return ()=>{
    observer.disconnect();
    resized.disconnect();
    window.removeEventListener('resize',schedule);
    if (scheduled) cancelAnimationFrame(scheduled);
    for (const {stop} of overlays.slice()) stop();
  };
}
