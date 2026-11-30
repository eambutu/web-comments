// Local preview instrumentation. No report is allocated or stored by the Library.
export type Layout='archive';
// `data` is a file that a page script would read, such as a bibliography or a figure SVG.
export type AssetKind='image'|'style'|'font'|'video'|'data';
export type Failure={code:string;detail:string};
export type AssetEntry={
  layout:Layout;kind:AssetKind|'media';source:string;context:string;
  outcome:'saved'|'missing'|'omitted';code:string;detail:string;digest?:string;
};

export class ImportAudit {
  readonly assets:AssetEntry[]=[];
  readonly errors:Partial<Record<'source'|Layout,Failure>>={};
  // Wall-clock milliseconds per import phase and per asset host, for production logs.
  readonly timing:Record<string,number>={};
  readonly hosts:Record<string,{requests:number;ms:number;bytes:number;slowest:number}>={};
  time<T>(phase:string,task:Promise<T>):Promise<T> {
    const started=performance.now();
    return task.finally(()=>{ this.timing[phase]=Math.round(performance.now()-started); });
  }
  downloaded(url:URL,ms:number,bytes:number) {
    const host=this.hosts[url.hostname] ??= {requests:0,ms:0,bytes:0,slowest:0};
    host.requests++;host.ms+=Math.round(ms);host.bytes+=bytes;host.slowest=Math.max(host.slowest,Math.round(ms));
  }
  private readonly downloads=new Map<string,Failure>();

  downloadFailed(kind:AssetKind,url:URL,failure:Failure) {
    this.downloads.set(kind+' '+url.href.split('#',1)[0],failure);
  }

  record(layout:Layout,kind:AssetEntry['kind'],source:string,context:string,
    outcome:AssetEntry['outcome'],code:string,detail:string,digest?:string) {
    const failure=code==='unavailable'?this.downloads.get(kind+' '+source.split('#',1)[0]):undefined;
    this.assets.push({layout,kind,source,context,outcome,...(failure ?? {code,detail}),...(digest?{digest}:{})});
  }
}

export function assetSource(raw:string|null|undefined,base:URL) {
  if (!raw) return '(no URL)';
  if (/^data:/i.test(raw)) return 'inline '+raw.slice(5).split(/[;,]/,1)[0].slice(0,80)+' data';
  try {
    const url=new URL(raw,base);
    if (url.protocol==='http:' || url.protocol==='https:') {
      url.username='';url.password='';
      return url.href.slice(0,2048);
    }
    return url.protocol+' URL';
  } catch { return '(invalid URL)'; }
}

export function assetContext(element:Element) {
  const figure=element.closest('figure');
  const id=element.id || figure?.id;
  const label=element.getAttribute('alt') || element.getAttribute('aria-label') ||
    figure?.querySelector('figcaption')?.textContent;
  return [id?'#'+id:element.localName,label?.trim().replace(/\s+/g,' ').slice(0,120)].filter(Boolean).join(' · ');
}

export function mediaSource(element:Element,base:URL) {
  return assetSource(element.getAttribute('src') || element.getAttribute('data') ||
    element.querySelector('source[src]')?.getAttribute('src'),base);
}

export function auditSvgReferences(audit:ImportAudit,layout:Layout,svg:Element,base:URL) {
  // SVG image elements are embedded like img elements. External use references are not.
  for (const node of svg.querySelectorAll('use')) {
    const raw=node.getAttribute('href') || node.getAttribute('xlink:href');
    if (raw && !raw.startsWith('#')) audit.record(layout,'image',assetSource(raw,base),assetContext(svg)+' · '+node.localName,
      'omitted','svg-reference','Only local fragment references survive SVG sanitization.');
  }
}
