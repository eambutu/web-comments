import { parseHTML } from 'linkedom';
import postcss, { type AtRule, type Declaration } from 'postcss';
import valueParser from 'postcss-value-parser';
import { maxArchiveBytes, type ArticleArchive } from '../shared/article-archive';
import { plainArticleHtml } from '../shared/article-text';
import { documentTooComplex, inlineSvg, rasterMime } from './article-image';
import { describeFailure, type AssetKind, type LoadAsset, type ArticleAsset } from './public-document';
import { assetContext, assetSource, auditSvgReferences, mediaSource, type ImportAudit } from './import-audit';
import { captureVideos, prefetchVideos, prepareVideos } from './archive-video';
import { canvasPlaceholder, finishFigures, isDrawnElement, prepareFigures, slotFigures } from './archive-figures';
import { isDistill, renderDistill } from './archive-distill';
import { isCircuits, renderCircuits } from './archive-circuits';

const maxRequests=240;

function webUrl(value:string|null,base:URL) {
  if (!value?.trim()) return null;
  try {
    const url=new URL(value,base);
    if (['http:','https:'].includes(url.protocol) && !url.username && !url.password &&
        !url.port && url.href.length<=2048) return url;
  } catch {}
  return null;
}

function fontMime(bytes:Buffer) {
  const magic=bytes.toString('ascii',0,4);
  if (magic==='wOFF') return 'font/woff';
  if (magic==='wOF2') return 'font/woff2';
  if (magic==='OTTO') return 'font/otf';
  return bytes.readUInt32BE(0)===0x00010000?'font/ttf':null;
}

// Preserve the publisher's DOM and CSS. The archive frame enforces its own CSP and
// sanitizes this representation again, including when it comes from private Storage.
export async function bundleArticle(source:string,address:URL,load:LoadAsset,audit?:ImportAudit) {
  function failed(code:string,detail:string) {
    if (audit) audit.errors.archive={code,detail};
    return null;
  }
  let {document}=parseHTML(source);
  if (document.documentElement?.localName!=='html') {
    document=parseHTML('<html><head></head><body>'+source+'</body></html>').document;
  }
  const complexity=documentTooComplex(document);
  if (complexity) return failed('element-limit',complexity);
  const title=(document.querySelector('h1')?.textContent?.trim() || document.title?.trim() || address.hostname).slice(0,350);
  const omittedMedia=!!document.querySelector('audio,canvas,iframe,frame,object,embed');
  const base=webUrl(document.querySelector('base[href]')?.getAttribute('href') ?? null,address) ?? address;
  const missing=new Set<string>();
  const resources=new Map<string,Promise<ArticleAsset|null>>();
  let encodedBytes=0;
  // Starts a download without waiting for it. Prefetching lets stylesheet fonts and
  // images download concurrently while the sheets are still inlined in cascade order.
  function request(url:URL,kind:AssetKind) {
    url=new URL(url);
    url.hash='';
    const key=kind+' '+url.href;
    let pending=resources.get(key);
    if (!pending && resources.size<maxRequests) {
      pending=load(url,kind).catch(error=>{
        audit?.downloadFailed(kind,url,describeFailure(error));
        return null;
      });
      resources.set(key,pending);
    } else if (!pending) {
      audit?.downloadFailed(kind,url,{code:'resource-limit',detail:'Saved layout reached '+maxRequests+' distinct asset requests.'});
    }
    return {url,pending:pending ?? Promise.resolve(null)};
  }
  async function resource(url:URL,kind:AssetKind,deferred?:(()=>void)[]) {
    const started=request(url,kind);
    const result=await started.pending;
    if (!result) deferMissing(deferred,started.url.href);
    return result;
  }
  // A failed @font-face source only counts as missing when no later source loads.
  function deferMissing(deferred:(()=>void)[]|undefined,href:string) {
    if (deferred) deferred.push(()=>missing.add(href));
    else missing.add(href);
  }
  function deferRecord(deferred:(()=>void)[]|undefined,...entry:Parameters<ImportAudit['record']>) {
    if (!audit) return;
    if (deferred) deferred.push(()=>audit.record(...entry));
    else audit.record(...entry);
  }
  function cssUrls(declaration:Declaration) {
    const urls:valueParser.FunctionNode[]=[];
    valueParser(declaration.value).walk(node=>{
      if (node.type==='function' && node.value.toLowerCase()==='url') {
        urls.push(node);
        return false;
      }
    });
    return urls.map(node=>node.nodes[0]?.type==='string'?node.nodes[0].value:valueParser.stringify(node.nodes).trim())
      .filter(raw=>!raw.startsWith('#'));
  }
  function isFontSource(declaration:Declaration) {
    return declaration.prop.toLowerCase()==='src' && declaration.parent?.type==='atrule' &&
      (declaration.parent as AtRule).name.toLowerCase()==='font-face';
  }
  function importUrlOf(rule:AtRule,baseUrl:URL) {
    const first=valueParser(rule.params).nodes[0];
    const raw=first?.type==='string'?first.value:first?.type==='function' && first.value.toLowerCase()==='url'?
      first.nodes[0]?.value:null;
    return {raw,url:webUrl(raw ?? null,baseUrl)};
  }
  // Request what a stylesheet will need: other CSS images and imported sheets.
  // Font faces wait until every sheet is parsed, so only families the page uses load.
  type ParsedSheet={root:ReturnType<typeof postcss.parse>;baseUrl:URL};
  async function prefetchSheet(css:string,baseUrl:URL,ancestors:Set<string>,parsed:ParsedSheet[]):Promise<void> {
    if (css.length>512000) return;
    let root;
    try { root=postcss.parse(css); } catch { return; }
    parsed.push({root,baseUrl});
    const nested:Promise<void>[]=[];
    // Match the inlining order: declarations first, then imported sheets.
    root.walkDecls(decl=>{
      if (!/url\s*\(/i.test(decl.value) || isFontSource(decl)) return;
      for (const raw of cssUrls(decl)) {
        if (/^data:/i.test(raw)) continue;
        const url=webUrl(raw,baseUrl);
        if (url) request(url,'image');
      }
    });
    root.walkAtRules(/^import$/i,rule=>{
      const {url}=importUrlOf(rule,baseUrl);
      if (!url || ancestors.has(url.href) || ancestors.size>=4) return;
      nested.push(request(url,'style').pending.then(asset=>asset?
        prefetchSheet(asset.body.toString('utf8'),asset.url,new Set([...ancestors,url.href]),parsed):undefined));
    });
    await Promise.all(nested);
  }
  const familyName=(value:string)=>value.trim().replace(/^(['"])(.*)\1$/,'$2').trim().toLowerCase();
  function faceFamily(face:AtRule) {
    let family:string|undefined;
    face.each(node=>{ if (node.type==='decl' && node.prop.toLowerCase()==='font-family') family=familyName(node.value); });
    return family;
  }
  // Families named by a rule that matches an element, an inline style, an SVG
  // attribute or a custom property. Unknown selectors count as matching.
  let usedFamilies:Set<string>|undefined;
  function findUsedFamilies(sheets:ParsedSheet[]) {
    const declared=new Set<string>();
    for (const {root} of sheets) root.walkAtRules(/^font-face$/i,face=>{ const family=faceFamily(face);if (family) declared.add(family); });
    const used=new Set<string>();
    const names=(value:string)=>{
      const lower=value.toLowerCase();
      return [...declared].filter(family=>lower.includes(family));
    };
    const matches=new Map<string,boolean>();
    function matched(selector:string) {
      let result=matches.get(selector);
      if (result===undefined) {
        const host=selector.replace(/::?(?:before|after|first-line|first-letter|marker|placeholder|selection|backdrop)\b/gi,'')
          .replace(/::?[\w-]+(?:\([^)]*\))?/g,match=>/^:(?:not|is|where|has)\(/i.test(match)?match:'').trim() || '*';
        try { result=!!document.querySelector(host); } catch { result=true; }
        matches.set(selector,result);
      }
      return result;
    }
    for (const {root} of sheets) {
      root.walkDecls(decl=>{
        const prop=decl.prop.toLowerCase();
        if (prop!=='font-family' && prop!=='font' && !prop.startsWith('--')) return;
        if (decl.parent?.type==='atrule' && (decl.parent as AtRule).name.toLowerCase()==='font-face') return;
        const families=names(decl.value);
        if (!families.length || families.every(family=>used.has(family))) return;
        const rule=decl.parent?.type==='rule'?decl.parent as postcss.Rule:undefined;
        if (prop.startsWith('--') || !rule || rule.selectors.some(matched)) families.forEach(family=>used.add(family));
      });
    }
    for (const node of document.querySelectorAll('[style],[font-family]')) {
      names((node.getAttribute('style') ?? '')+' '+(node.getAttribute('font-family') ?? '')).forEach(family=>used.add(family));
    }
    return used;
  }
  function fontUsed(face:AtRule) {
    const family=faceFamily(face);
    return !usedFamilies || !family || usedFamilies.has(family);
  }
  async function dataUrl(raw:string,baseUrl:URL,kind:'font'|'image',context:string,htmlImage=false,deferred?:(()=>void)[]) {
    // Existing inline data is already offline. Keep only static resource types here.
    if ((kind==='image' && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[\da-z+/=\s]+$/i.test(raw)) ||
        (kind==='font' && /^data:font\/(?:woff2?|[ot]tf);base64,[\da-z+/=\s]+$/i.test(raw))) {
      audit?.record('archive',kind,assetSource(raw,baseUrl),context,'saved',htmlImage?'embedded-image':'embedded','Already embedded in the source.');
      return raw;
    }
    const url=webUrl(raw,baseUrl);
    if (!url) {
      deferRecord(deferred,'archive',kind,assetSource(raw,baseUrl),context,'missing','unsupported-url','No supported public URL or static data URI.');
      return null;
    }
    const asset=await resource(url,kind,deferred);
    if (!asset) {
      const requested=new URL(url);requested.hash='';
      deferRecord(deferred,'archive',kind,requested.href,context,'missing','unavailable','The asset loader returned no file.');
      return null;
    }
    let bytes=asset.body;
    let mime=kind==='image'?rasterMime(bytes):bytes.length>=4?fontMime(bytes):null;
    if (!mime && kind==='image' && asset.contentType==='image/svg+xml' && bytes.length<=480000) {
      const svg=parseHTML(bytes.toString('utf8')).document.documentElement;
      const staticSvg=svg?.localName==='svg' && inlineSvg(svg);
      if (staticSvg) { bytes=staticSvg;mime='image/svg+xml'; }
    }
    const size=4*Math.ceil(bytes.length/3);
    if (!mime || encodedBytes+size>maxArchiveBytes-markupBytes) {
      deferMissing(deferred,url.href);
      deferRecord(deferred,'archive',kind,url.href,context,'missing',mime?'archive-bytes':'unsupported-bytes',
        mime?'Embedding this asset would exceed the 12 MiB archive budget.':'The bytes did not match a supported static '+kind+' (SVG limit 480000 bytes).');
      return null;
    }
    encodedBytes+=size;
    audit?.record('archive',kind,url.href,context,'saved',htmlImage?'embedded-image':'embedded','Embedded as '+mime+'.');
    return 'data:'+mime+';base64,'+bytes.toString('base64');
  }

  async function cssValue(declaration:Declaration,baseUrl:URL) {
    if (!/url\s*\(/i.test(declaration.value)) return;
    const value=valueParser(declaration.value);
    const urls:valueParser.FunctionNode[]=[];
    value.walk(node=>{
      if (node.type==='function' && node.value.toLowerCase()==='url') {
        urls.push(node);
        return false;
      }
    });
    const isFont=isFontSource(declaration);
    if (isFont && !fontUsed(declaration.parent as AtRule)) {
      audit?.record('archive','font',cssUrls(declaration).map(raw=>assetSource(raw,baseUrl))[0] ?? '(no URL)',
        baseUrl.href+' · @font-face','omitted','unused-font','No element in the saved page uses this font family.');
      declaration.parent!.remove();
      return;
    }
    const fontFailures:(()=>void)[]=[];
    for (const node of urls) {
      const raw=node.nodes[0]?.type==='string'?node.nodes[0].value:valueParser.stringify(node.nodes).trim();
      if (raw.startsWith('#')) continue;
      if (isFont) {
        // A font face needs one usable source. Reserve space for other families and figures.
        const data=await dataUrl(raw,baseUrl,'font',audit?baseUrl.href+' · @font-face':'',false,fontFailures);
        if (data) { declaration.value='url("'+data+'")';return; }
        continue;
      }
      // An empty CSS URL represents a missing image/font without contacting an origin.
      const data=await dataUrl(raw,baseUrl,'image',audit?baseUrl.href+' · '+declaration.prop:'');
      node.nodes=[{type:'string',quote:'"',value:data ?? '',sourceIndex:0,sourceEndIndex:0}];
    }
    if (isFont) {
      for (const report of fontFailures) report();
      declaration.remove();
    } else declaration.value=value.toString();
  }

  async function sheet(css:string,baseUrl:URL,ancestors:Set<string>,sourceName:string,context:string):Promise<string> {
    if (css.length>512000) {
      missing.add(baseUrl.href);
      audit?.record('archive','style',sourceName,context,'missing','stylesheet-size-limit','The stylesheet exceeded 512000 characters.');
      return '';
    }
    let root;
    try { root=postcss.parse(css); } catch {
      missing.add(baseUrl.href);
      audit?.record('archive','style',sourceName,context,'missing','invalid-css','The stylesheet could not be parsed.');
      return '';
    }
    const declarations:Declaration[]=[];
    const imports:AtRule[]=[];
    root.walkDecls(decl=>{ declarations.push(decl); });
    root.walkAtRules(/^import$/i,rule=>{ imports.push(rule); });
    for (const decl of declarations) await cssValue(decl,baseUrl);
    for (const rule of imports) {
      const parsed=valueParser(rule.params).nodes;
      const {raw,url}=importUrlOf(rule,baseUrl);
      if (url && !ancestors.has(url.href) && ancestors.size<4) {
        const asset=await resource(url,'style');
        if (asset) {
          const nested=await sheet(asset.body.toString('utf8'),asset.url,new Set([...ancestors,url.href]),url.href,baseUrl.href+' · @import');
          const media=valueParser.stringify(parsed.slice(1)).trim();
          if (nested) {
            if (media) {
              const wrapper=postcss.atRule({name:'media',params:media});
              wrapper.append(postcss.parse(nested).nodes);
              rule.replaceWith(wrapper);
            } else rule.replaceWith(...postcss.parse(nested).nodes);
            continue;
          }
        } else audit?.record('archive','style',url.href,baseUrl.href+' · @import','missing','unavailable','No stylesheet was downloaded.');
      } else if (audit) {
        const circular=url && ancestors.has(url.href);
        audit.record('archive','style',assetSource(raw,baseUrl),baseUrl.href+' · @import',circular?'omitted':'missing',
          !url?'unsupported-url':circular?'css-import-cycle':'css-import-depth',
          !url?'No supported stylesheet URL.':circular?'This stylesheet already appears in the import chain.':'The import chain reached four levels.');
      }
      rule.remove();
    }
    // Style is serialized as HTML raw text. Escaping the less-than character in
    // CSS prevents a string or comment from closing the style element.
    audit?.record('archive','style',sourceName,context,'saved','embedded','Inlined the stylesheet.');
    return root.toString().replaceAll('<','\\3c ');
  }

  // Pages whose layout and figures come from their own scripts: render what those
  // scripts would have added, while the script elements are still present.
  for (const [applies,render] of [[isDistill,renderDistill],[isCircuits,renderCircuits]] as const) {
    if (!applies(document)) continue;
    const result=await render(document,base,(url,kind)=>request(url,kind).pending);
    for (const {url,what} of result.missing) {
      missing.add(url);
      audit?.record('archive','data',url,what,'missing','unavailable','The page script would have loaded this file.');
    }
  }
  const rendered=documentTooComplex(document);
  if (rendered) return failed('element-limit',rendered);
  // Rendered figures and lists count toward the archive like the source markup.
  const markupBytes=Math.max(source.length,document.documentElement.outerHTML.length);

  const stripped='script,noscript,iframe,frame,frameset,object,embed,portal,base,meta,template,foreignObject,animate,animateMotion,animateTransform,set,form,input,select,textarea,button';
  // Capture script-drawn canvas figures before their scripts are removed.
  const scriptFigures=prepareFigures(document);
  if (audit) {
    for (const media of document.querySelectorAll('audio,canvas,iframe,frame,object,embed')) {
      audit.record('archive','media',mediaSource(media,base),assetContext(media),'omitted','interactive-media',
        'The saved frame removes '+media.localName+(media.hasAttribute('poster')?' and tries its poster as a separate image.':'.'));
    }
    for (const image of document.querySelectorAll('img,svg')) {
      if (image.closest(stripped)) audit.record('archive','image',image.localName==='svg'?'inline SVG':assetSource(image.getAttribute('src'),base),
        assetContext(image),'omitted','removed-element','Inside an element removed from the saved frame.');
    }
  }
  document.querySelectorAll(stripped).forEach(node=>node.remove());
  // An empty SVG in a figure is drawn by script, like a canvas. Never leave its blank box.
  for (const svg of document.querySelectorAll('svg')) {
    // Decorative layers, such as wires over a diagram, stay as they are.
    if (!isDrawnElement(svg) || svg.getAttribute('aria-hidden')==='true' ||
        !(svg.closest('figure') || scriptFigures.some(({host})=>host.contains(svg)))) continue;
    const link=new URL(address);
    link.hash=svg.closest('[id]')?.id ?? '';
    svg.replaceWith(canvasPlaceholder(document,link.href));
  }
  for (const media of document.querySelectorAll('audio,canvas')) {
    const poster=media.getAttribute('poster');
    if (!poster && media.localName==='canvas') {
      // Never leave blank space where a script drew the figure.
      const link=new URL(address);
      link.hash=media.closest('[id]')?.id ?? '';
      media.replaceWith(canvasPlaceholder(document,link.href));
      continue;
    }
    if (!poster) { media.remove();continue; }
    const image=document.createElement('img');
    for (const attr of ['style','class','id','width','height']) {
      if (media.hasAttribute(attr)) image.setAttribute(attr,media.getAttribute(attr)!);
    }
    image.setAttribute('src',poster);
    image.setAttribute('alt',media.getAttribute('aria-label') ?? 'Video poster');
    media.replaceWith(image);
  }
  slotFigures(document,scriptFigures);
  if (audit) for (const {host} of scriptFigures) {
    audit.record('archive','media','inline script','#'+host.id,'saved','script-figure','Replays the publisher script in a sandboxed frame without network access.');
  }
  const players=prepareVideos(document,base,address);
  // Capture plain text before inlining binary assets. The library stores it in the
  // HTML column and shows it if the saved layout cannot be displayed.
  const body=document.body.cloneNode(true) as HTMLElement;
  body.querySelectorAll('style,svg,template,[hidden]').forEach(node=>node.remove());
  const text=body.innerText.trim();
  if (!text && !body.querySelector('img,video')) return failed('empty-layout','No article text, image or video remained.');
  const textFallback=plainArticleHtml(text);
  const loadVideo=prefetchVideos(players,load);
  const images=new Map<Element,string>();
  for (const element of document.querySelectorAll('*')) {
    if (element.localName==='img') {
      const srcset=element.getAttribute('data-srcset') || element.getAttribute('srcset') ||
        element.closest('picture')?.querySelector('source')?.getAttribute('srcset');
      const raw=element.getAttribute('data-src') || element.getAttribute('data-original') ||
        element.getAttribute('src') || srcset?.split(',')[0]?.trim().split(/\s+/)[0];
      if (raw) images.set(element,raw);
      else audit?.record('archive','image','(no URL)',assetContext(element),'missing','no-image-source','The image had no supported source attribute.');
    } else if (element.localName==='video' && element.hasAttribute('poster')) {
      images.set(element,element.getAttribute('poster')!);
    } else if (element.localName==='image' && element.closest('svg')) {
      // Figures exported from design tools fill shapes with raster images.
      const raw=element.getAttribute('href') ?? element.getAttribute('xlink:href');
      if (raw && !raw.startsWith('#')) images.set(element,raw);
    } else if (audit && element.localName==='svg') {
      audit.record('archive','image','inline SVG',assetContext(element),'saved','inline-svg','Kept vector markup for frame sanitization.');
      auditSvgReferences(audit,'archive',element,base);
    }
  }
  for (const element of document.querySelectorAll('*')) {
    for (const {name} of Array.from(element.attributes)) {
      if (/^on/i.test(name) || ['target','ping','download','autofocus','contenteditable','srcdoc','srcset','action','formaction','manifest','background','nonce','integrity'].includes(name)) {
        element.removeAttribute(name);
      }
    }
    if (element.localName==='a' || element.localName==='area') {
      const raw=element.getAttribute('href') ?? element.getAttribute('xlink:href');
      element.removeAttribute('xlink:href');
      const url=webUrl(raw,base);
      if (raw?.startsWith('#')) element.setAttribute('href',raw);
      else if (url) {
        // A placeholder's link must open the original page, not scroll the saved copy.
        const local=!element.parentElement?.hasAttribute('data-wc-placeholder') &&
          url.origin===address.origin && url.pathname===address.pathname && url.search===address.search && url.hash;
        element.setAttribute('href',local?url.hash:url.href);
        if (!local) {
          element.setAttribute('target','_blank');
          element.setAttribute('rel','noopener noreferrer');
        }
      } else element.removeAttribute('href');
    }
  }
  // Request article figures first so optional font variants cannot exhaust the budget.
  // The shared loader assigns its byte budget in request order.
  const figures=Array.from(images);
  for (const [,raw] of figures) {
    const url=webUrl(raw,base);
    if (url) request(url,'image');
  }
  const sheets=[...document.querySelectorAll('style'),...document.querySelectorAll('link')];
  const parsedSheets:ParsedSheet[]=[];
  const prefetched=Promise.all(sheets.map(node=>{
    if (node.localName==='style') return prefetchSheet(node.textContent ?? '',base,new Set([base.href]),parsedSheets);
    const rel=node.getAttribute('rel')?.toLowerCase().split(/\s+/) ?? [];
    const url=webUrl(node.getAttribute('href'),base);
    if (!url || !rel.includes('stylesheet') || rel.includes('alternate') || node.hasAttribute('disabled')) return;
    return request(url,'style').pending.then(asset=>asset?
      prefetchSheet(asset.body.toString('utf8'),asset.url,new Set([asset.url.href]),parsedSheets):undefined);
  })).then(()=>{
    for (const node of document.querySelectorAll('[style]')) {
      const css='x{'+node.getAttribute('style')+'}';
      if (/url\s*\(/i.test(css)) void prefetchSheet(css,base,new Set(),[]);
    }
    usedFamilies=findUsedFamilies(parsedSheets);
    // Each used face's first source. Later formats load only if it fails.
    for (const {root,baseUrl} of parsedSheets) root.walkDecls(decl=>{
      if (!isFontSource(decl) || !fontUsed(decl.parent as AtRule)) return;
      const raw=cssUrls(decl).find(raw=>!/^data:/i.test(raw));
      const url=raw && webUrl(raw,baseUrl);
      if (url) request(url,'font');
    });
  }).catch(()=>{});
  for (let index=0;index<figures.length;index+=4) {
    const batch=figures.slice(index,index+4);
    await Promise.all(batch.map(([,raw])=>{
      const url=webUrl(raw,base);
      return url?resource(url,'image'):null;
    }));
    // Apply the byte budget in DOM order even when downloads finish out of order.
    for (const [image,raw] of batch) {
      const attribute=image.localName==='video'?'poster':image.localName==='image'?'href':'src';
      const data=await dataUrl(raw,base,'image',audit?assetContext(image):'',image.localName==='img');
      image.removeAttribute('xlink:href');
      image.removeAttribute('loading');
      if (data) image.setAttribute(attribute,data);
      else image.removeAttribute(attribute);
    }
  }
  document.querySelectorAll('source,track').forEach(node=>node.remove());
  // Replace each sheet in place to keep CSS cascade order. Resolve inline author fonts first.
  await prefetched;
  for (const node of sheets) {
    let css='',cssBase=base,sourceName='inline stylesheet';
    if (node.localName==='link') {
      const url=webUrl(node.getAttribute('href'),base);
      const rel=node.getAttribute('rel')?.toLowerCase().split(/\s+/) ?? [];
      if (!rel.includes('stylesheet') || rel.includes('alternate') ||
          node.hasAttribute('disabled')) { node.remove();continue; }
      if (!url) {
        audit?.record('archive','style',assetSource(node.getAttribute('href'),base),'link[rel=stylesheet]','missing','unsupported-url','No supported stylesheet URL.');
        node.remove();continue;
      }
      const asset=await resource(url,'style');
      if (!asset) {
        audit?.record('archive','style',url.href,'link[rel=stylesheet]','missing','unavailable','No stylesheet was downloaded.');
        node.remove();continue;
      }
      css=asset.body.toString('utf8');cssBase=asset.url;sourceName=url.href;
    } else css=node.textContent ?? '';
    const style=document.createElement('style');
    const media=node.getAttribute('media');
    if (media) style.setAttribute('media',media);
    style.textContent=await sheet(css,cssBase,new Set([cssBase.href]),sourceName,node.localName);
    node.replaceWith(style);
  }
  for (const node of document.querySelectorAll('[style]')) {
    const css=node.getAttribute('style')!;
    if (!/url\s*\(/i.test(css) || /^\s*[\w-]+\s*:\s*url\(#[\w.-]+\)\s*;?\s*$/.test(css)) continue;
    try {
      const rule=postcss.parse('x{'+css+'}').first;
      if (rule?.type!=='rule') { node.removeAttribute('style');continue; }
      for (const decl of rule.nodes) if (decl.type==='decl') await cssValue(decl,base);
      node.setAttribute('style',rule.nodes.filter(decl=>decl.type==='decl').map(decl=>decl.toString()).join(';'));
    } catch {
      audit?.record('archive','style','inline style attribute',assetContext(node),'missing','invalid-css','The style attribute containing a URL could not be parsed.');
      node.removeAttribute('style');
    }
  }
  const videoFiles=await captureVideos(players,loadVideo,missing,audit);
  const savedFigures=scriptFigures.length?finishFigures(scriptFigures,Array.from(document.querySelectorAll('style'),style=>style.textContent ?? '')):[];
  const html='<!doctype html>'+document.documentElement.outerHTML;
  if (Buffer.byteLength(html)>maxArchiveBytes) return failed('archive-bytes','The final saved layout exceeded 12 MiB.');
  const note=[omittedMedia?'Embedded media can be opened on the original page.':'',
    missing.size?'Some source assets could not be saved.':''].filter(Boolean).join(' ');
  const bundle:ArticleArchive={version:1,html,missingAssets:missing.size};
  if (videoFiles.length) bundle.videos=videoFiles.map(file=>file.video);
  if (savedFigures.length) bundle.figures=savedFigures;
  return {bundle,title,note,textFallback,videoFiles};
}
