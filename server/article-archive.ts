import { parseHTML } from 'linkedom';
import postcss, { type AtRule, type ChildNode, type Declaration } from 'postcss';
import valueParser from 'postcss-value-parser';
import { maxArchiveBytes, type ArticleArchive } from '../shared/article-archive';
import { plainArticleHtml } from '../shared/article-text';
import { documentTooComplex, inlineSvg, maxInlineSvgBytes, maxRasterSvgBytes, rasterMime, rasterizeSvg } from './article-image';
import { describeFailure, maxStylesheetBytes, type AssetKind, type LoadAsset, type ArticleAsset } from './public-document';
import { assetContext, assetSource, auditSvgReferences, mediaSource, type ImportAudit } from './import-audit';
import { captureVideos, prefetchVideos, prepareVideos } from './archive-video';
import { canvasPlaceholder, finishFigures, isDrawnElement, prepareFigures, slotFigures } from './archive-figures';
import { isDistill, renderDistill } from './archive-distill';
import { isCircuits, renderCircuits } from './archive-circuits';
import { styleText } from './css-text';
import { renderAutoMath } from './archive-math';
import { renderSidenotes } from './archive-sidenotes';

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
// The width an image is laid out at, in CSS pixels, when its markup says so.
function cssWidth(image:Element) {
  const style=image.getAttribute('style')?.match(/(?:^|;)\s*width\s*:\s*([\d.]+)(px|r?em)\s*(?:;|$|!)/i);
  if (style) return Number(style[1])*(style[2].toLowerCase()==='px'?1:16) || undefined;
  const attribute=image.getAttribute('width')?.trim();
  return attribute && /^\d+(?:\.\d+)?(?:px)?$/.test(attribute)?parseFloat(attribute) || undefined:undefined;
}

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
    if (css.length>maxStylesheetBytes) return;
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
  // Whether a selector matches an element, ignoring state and pseudo-elements.
  // Unknown or unsupported selectors count as matching.
  const matches=new Map<string,boolean>();
  // Each name used anywhere in the document. A selector naming a tag, class, id or
  // attribute that no element has cannot match, and this check is cheap enough for
  // pages with 50000 elements, where querying every selector would block for seconds.
  let names:{tags:Set<string>;classes:Set<string>;ids:Set<string>;attributes:Set<string>;elements:number}|undefined;
  function indexNames() {
    const index={tags:new Set<string>(),classes:new Set<string>(),ids:new Set<string>(),attributes:new Set<string>(),elements:0};
    const walker=document.createTreeWalker(document.documentElement,1);
    for (let element=walker.currentNode as Element|null;element;element=walker.nextNode() as Element|null) {
      index.elements++;
      index.tags.add(element.localName.toLowerCase());
      for (const {name,value} of Array.from(element.attributes)) {
        index.attributes.add(name.toLowerCase());
        if (name==='class') value.split(/\s+/).forEach(token=>index.classes.add(token));
        else if (name==='id') index.ids.add(value);
      }
    }
    return index;
  }
  const unescapeCss=(value:string)=>value.replace(/\\(?:([\da-f]{1,6})\s?|(.))/gi,(_,hex,char)=>hex?String.fromCodePoint(parseInt(hex,16)):char);
  // Reads the selector's simple parts, skipping functional pseudo-classes such as
  // :not(), and honoring escapes in utility classes like .md\:flex or .\[clip-path\:x\].
  function possible(selector:string) {
    const index=names ??= indexNames();
    const ident=/^(?:\\(?:[\da-f]{1,6}\s?|[^\n\da-f])|[\w-]|[^\x00-\x7f])+/i;
    for (let i=0;i<selector.length;) {
      const char=selector[i],rest=selector.slice(i+1);
      if (char==='.' || char==='#') {
        const name=rest.match(ident)?.[0] ?? '';
        if (name && !(char==='.'?index.classes:index.ids).has(unescapeCss(name))) return false;
        i+=1+name.length;
      } else if (char==='[') {
        const name=rest.match(/^\s*([\w-]+)\s*(?:\]|[~^$*]?=|\|=)/)?.[1];
        if (name && !index.attributes.has(name.toLowerCase())) return false;
        let quote='';
        for (i++;i<selector.length;i++) {
          const c=selector[i];
          if (c==='\\') i++;
          else if (quote) { if (c===quote) quote=''; }
          else if (c==='"' || c==="'") quote=c;
          else if (c===']') break;
        }
        i++;
      } else if (char===':') {
        const name=rest.match(/^:?[\w-]+/)?.[0] ?? '';
        i+=1+name.length;
        if (selector[i]==='(') {
          for (let depth=0;i<selector.length;i++) {
            if (selector[i]==='\\') i++;
            else if (selector[i]==='(') depth++;
            else if (selector[i]===')' && !--depth) { i++;break; }
          }
        }
      } else if (/[a-z]/i.test(char)) {
        const name=selector.slice(i).match(/^[\w-]+/)![0];
        if (!index.tags.has(name.toLowerCase())) return false;
        i+=name.length;
      } else i+=char==='\\'?2:1;
    }
    return true;
  }
  function matched(selector:string) {
    let result=matches.get(selector);
    if (result===undefined) {
      // Only the names are checked, never a full selector query: compiling and running
      // one query per selector cost a third of a second on OpenAI's sheet, and keeping
      // a rule that matches nothing never changes the page.
      try { result=possible(selector); } catch { result=true; }
      matches.set(selector,result);
    }
    return result;
  }
  // Large framework sheets (OpenAI's is 640 KB) mostly style other pages. Drop rules
  // whose selectors match nothing here, then at-rules left empty.
  function pruneUnused(root:ReturnType<typeof postcss.parse>) {
    root.walkRules(rule=>{
      const parent=rule.parent;
      if (parent?.type==='atrule' && /keyframes$/i.test((parent as AtRule).name)) return;
      if (rule.selector.includes('&')) return;
      if (!rule.selectors.some(matched)) rule.remove();
    });
    root.walkAtRules(rule=>{
      if (/^(?:media|supports|layer|container)$/i.test(rule.name) && rule.nodes && !rule.nodes.length) rule.remove();
    });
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
  async function dataUrl(raw:string,baseUrl:URL,kind:'font'|'image',context:string,htmlImage=false,deferred?:(()=>void)[],displayWidth?:number) {
    // Existing inline data is already offline. Keep only static resource types here.
    if ((kind==='image' && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[\da-z+/=\s]+$/i.test(raw)) ||
        (kind==='font' && /^data:font\/(?:woff2?|[ot]tf);base64,[\da-z+/=\s]+$/i.test(raw))) {
      audit?.record('archive',kind,assetSource(raw,baseUrl),context,'saved',htmlImage?'embedded-image':'embedded','Already embedded in the source.');
      return raw;
    }
    // Icons and decorations are often URL-encoded SVG. Keep them once they are static.
    const svgData=kind==='image' && raw.match(/^data:image\/svg\+xml((?:;[\w-]+=[^;,]*)*)(;base64)?,(.*)$/is);
    if (svgData) {
      let markup:string|null=null;
      try { markup=svgData[2]?Buffer.from(svgData[3],'base64').toString('utf8'):decodeURIComponent(svgData[3]); } catch {}
      const svg=markup && markup.length<=480000?parseHTML(markup).document.documentElement:null;
      const bytes=svg?.localName==='svg'?inlineSvg(svg):null;
      if (bytes) {
        encodedBytes+=4*Math.ceil(bytes.length/3);
        audit?.record('archive',kind,assetSource(raw,baseUrl),context,'saved',htmlImage?'embedded-image':'embedded','Kept the static SVG data URI.');
        return 'data:image/svg+xml;base64,'+bytes.toString('base64');
      }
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
    let drawn=false;
    if (!mime && kind==='image' && asset.contentType==='image/svg+xml' && bytes.length<=maxRasterSvgBytes) {
      const svg=bytes.length<=maxInlineSvgBytes?parseHTML(bytes.toString('utf8')).document.documentElement:null;
      const markup=svg?.localName==='svg'?inlineSvg(svg):null;
      if (markup) { bytes=markup;mime='image/svg+xml'; }
      else if (bytes.length>maxInlineSvgBytes || svg?.localName==='svg') {
        const png=await rasterizeSvg(bytes,displayWidth);
        if (png) { bytes=png;mime='image/png';drawn=true; }
      }
    }
    const size=4*Math.ceil(bytes.length/3);
    if (!mime || encodedBytes+size>maxArchiveBytes-markupBytes) {
      deferMissing(deferred,url.href);
      deferRecord(deferred,'archive',kind,url.href,context,'missing',mime?'archive-bytes':'unsupported-bytes',
        mime?'Embedding this asset would exceed the 12 MiB archive budget.':'The bytes did not match a supported static '+kind+' (SVG limit '+maxRasterSvgBytes+' bytes).');
      return null;
    }
    encodedBytes+=size;
    audit?.record('archive',kind,url.href,context,'saved',htmlImage?'embedded-image':'embedded',
      drawn?'Drew the '+asset.body.length+'-byte SVG as a PNG.':'Embedded as '+mime+'.');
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

  // `@import url layer(name) supports(test) media` keeps its cascade layer, support
  // test and media query once inlined: wrap the rules in the matching at-rules.
  function importWrappers(conditions:valueParser.Node[],nodes:ChildNode[]):ChildNode[] {
    let rest=conditions.filter(node=>node.type!=='space' && node.type!=='comment');
    let layer:string|undefined;
    let supports:string|undefined;
    const first=rest[0];
    if (first && /^layer$/i.test(first.value) && (first.type==='word' || first.type==='function')) {
      layer=first.type==='function'?valueParser.stringify(first.nodes).trim():'';
      rest=rest.slice(1);
    }
    const next=rest[0];
    if (next?.type==='function' && /^supports$/i.test(next.value)) {
      const test=valueParser.stringify(next.nodes).trim();
      supports=/^\(|^(?:not|selector|font-tech|font-format)\b/i.test(test)?test:'('+test+')';
    }
    const start=conditions.findIndex(node=>node===(supports?next:layer!==undefined?first:undefined));
    const media=valueParser.stringify(conditions.slice(start+1)).trim();
    let wrapped=nodes;
    for (const [name,params] of [['media',media],['supports',supports],['layer',layer]] as const) {
      if (params===undefined || name!=='layer' && !params) continue;
      const wrapper=postcss.atRule({name,params});
      wrapper.append(wrapped);
      wrapped=[wrapper];
    }
    return wrapped;
  }

  async function sheet(css:string,baseUrl:URL,ancestors:Set<string>,sourceName:string,context:string):Promise<string> {
    if (css.length>maxStylesheetBytes) {
      missing.add(baseUrl.href);
      audit?.record('archive','style',sourceName,context,'missing','stylesheet-size-limit','The stylesheet exceeded '+maxStylesheetBytes+' characters.');
      return '';
    }
    let root;
    try { root=postcss.parse(css); } catch {
      missing.add(baseUrl.href);
      audit?.record('archive','style',sourceName,context,'missing','invalid-css','The stylesheet could not be parsed.');
      return '';
    }
    if (css.length>64000) pruneUnused(root);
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
          if (nested) {
            rule.replaceWith(...importWrappers(parsed.slice(1),postcss.parse(nested).nodes));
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
    audit?.record('archive','style',sourceName,context,'saved','embedded','Inlined the stylesheet.');
    return styleText(root);
  }

  // Pages whose layout and figures come from their own scripts: render what those
  // scripts would have added, while the script elements are still present.
  let scriptOutput=false;
  for (const [applies,render] of [[isDistill,renderDistill],[isCircuits,renderCircuits]] as const) {
    if (!applies(document)) continue;
    scriptOutput=true;
    const result=await render(document,base,(url,kind)=>request(url,kind).pending);
    for (const {url,what} of result.missing) {
      missing.add(url);
      audit?.record('archive','data',url,what,'missing','unavailable','The page script would have loaded this file.');
    }
  }
  if (renderSidenotes(document)) {
    scriptOutput=true;
    audit?.record('archive','media','sidenote script','body','saved','rendered-sidenotes','Placed the footnotes in the margin as the page script does.');
  }
  if (renderAutoMath(document)) {
    scriptOutput=true;
    audit?.record('archive','media','KaTeX auto-render','body','saved','rendered-math','Typeset the TeX that the page script renders in the browser.');
  }
  const rendered=documentTooComplex(document);
  if (rendered) return failed('element-limit',rendered);
  // Rendered figures and lists count toward the archive like the source markup.
  // Serializing a large page only to measure it is costly, so measure only after rendering.
  const markupBytes=scriptOutput?Math.max(source.length,document.documentElement.outerHTML.length):source.length;

  // LaTeXML (arXiv HTML) and other generators embed SVG and raster figures with
  // <object>. An image object shows nothing interactive: keep it as an image.
  for (const object of document.querySelectorAll('object[data]')) {
    const type=object.getAttribute('type')?.toLowerCase().trim() ?? '';
    const data=object.getAttribute('data')!;
    const extension=webUrl(data,base)?.pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? '';
    if (!(type?type.startsWith('image/'):/^(?:svg|png|jpe?g|gif|webp|avif)$/.test(extension))) continue;
    const image=document.createElement('img');
    for (const attr of ['style','class','id','width','height','title']) {
      if (object.hasAttribute(attr)) image.setAttribute(attr,object.getAttribute(attr)!);
    }
    image.setAttribute('src',data);
    image.setAttribute('alt',object.getAttribute('aria-label') ?? object.textContent?.trim() ?? '');
    object.replaceWith(image);
  }
  const stripped='script,noscript,iframe,frame,frameset,object,embed,portal,base,meta,template,foreignObject,animate,animateMotion,animateTransform,set,form,input,select,textarea';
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
  // Buttons carry visible labels and icons (menus, tabs, copy buttons). Without scripts
  // or forms they are inert, so keep them as plain buttons.
  for (const button of document.querySelectorAll('button')) {
    button.setAttribute('type','button');
    for (const name of ['form','formaction','formmethod','formtarget','formenctype','formnovalidate','popovertarget','popovertargetaction','commandfor','command']) button.removeAttribute(name);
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
  // Set the skipped elements aside and put them back, rather than copying the body:
  // copying a page with 50000 elements costs a quarter of a second of CPU.
  const body=document.body as HTMLElement;
  // Matches come in document order, so a nested match follows its outermost match.
  const skipped:{node:Element;parent:Node;next:Node|null}[]=[];
  for (const node of body.querySelectorAll('style,svg,template,[hidden]')) {
    if (!skipped.at(-1)?.node.contains(node)) skipped.push({node,parent:node.parentNode!,next:node.nextSibling});
  }
  for (const {node} of skipped) node.remove();
  const text=body.innerText.trim();
  const hasMedia=!!body.querySelector('img,video');
  for (const {node,parent,next} of skipped.reverse()) parent.insertBefore(node,next);
  if (!text && !hasMedia) return failed('empty-layout','No article text, image or video remained.');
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
    for (const {name} of Array.from(element.attributes)) {
      // A <source> keeps its srcset until a later <img> in its <picture> has read it.
      // Sources are removed before saving.
      if (name==='srcset' && element.localName==='source') continue;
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
      const data=await dataUrl(raw,base,'image',audit?assetContext(image):'',image.localName==='img',undefined,cssWidth(image));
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
