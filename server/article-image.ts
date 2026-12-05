import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
export const maxArticleImageBytes=5*1024*1024;

export function rasterMime(bytes:Buffer) {
  if (bytes.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff]))) return 'image/jpeg';
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6))) return 'image/gif';
  if (bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'image/webp';
  if (['ftypavif','ftypavis'].includes(bytes.toString('ascii',4,12))) return 'image/avif';
  return null;
}

// Keep only local SVG references in archived and rasterized figures.
export function staticSvg(element:Element) {
  const svg=element.cloneNode(true) as Element;
  svg.querySelectorAll('script,foreignObject,style,animate,animateMotion,animateTransform,set').forEach(node=>node.remove());
  for (const node of [svg,...svg.querySelectorAll('*')]) {
    for (const {name,value} of Array.from(node.attributes)) {
      if (/^on/i.test(name) || (/^(?:xlink:)?href$/i.test(name) && !value.startsWith('#')) ||
          /url\s*\(/i.test(value) && !/^url\(#[\w.-]+\)$/.test(value)) node.removeAttribute(name);
    }
  }
  svg.setAttribute('xmlns','http://www.w3.org/2000/svg');
  return Buffer.from(svg.outerHTML);
}

export const maxInlineSvgBytes=480000;
export function inlineSvg(element:Element) {
  const bytes=staticSvg(element);
  return bytes.length<=maxInlineSvgBytes ? bytes : null;
}

// Figure files exported from plotting libraries can be several megabytes of vector
// paths (arXiv's LaTeXML figures reach 7 MB each), far past what an archive can hold
// as markup. Draw those to a PNG instead: the figure looks the same and costs a few
// hundred kilobytes.
export const maxRasterSvgBytes=16*1024*1024;

// Runs in the child process below, from its source text: it must not refer to
// anything outside itself. The renderer would read local file paths in href, so every
// reference that does not point inside the SVG is removed first. This works on the
// text: parsing a figure of this size into a DOM costs more than drawing it.
function rasterJob(resvgPath:string) {
  // `node -e` provides require as a global. Reading it there keeps bundlers from rewriting it.
  const {renderAsync}=(globalThis as unknown as {require:NodeJS.Require}).require(resvgPath) as typeof import('@resvg/resvg-js');
  const minWidth=1600,maxWidth=2400,maxPixels=2400*2400;
  const units:Record<string,number>={'':1,px:1,pt:4/3,pc:16,in:96,cm:96/2.54,mm:96/25.4,em:16,rem:16,ex:8};
  // The CSS pixel size of an SVG file, from its root element's width, height and viewBox.
  function size(markup:string) {
    const root=markup.match(/<svg\b[^>]*>/i)?.[0];
    if (!root) return null;
    const attribute=(name:string)=>{
      const match=root.match(new RegExp('\\s'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')','i'));
      return match?(match[1] ?? match[2]).trim():undefined;
    };
    const length=(value:string|undefined)=>{
      const match=value?.match(/^([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)$/i);
      const unit=match && units[match[2].toLowerCase()];
      return unit && Number(match[1])*unit || undefined;
    };
    const box=attribute('viewBox')?.split(/[\s,]+/).map(Number);
    const [boxWidth,boxHeight]=box?.length===4 && box[2]>0 && box[3]>0?[box[2],box[3]]:[undefined,undefined];
    let width=length(attribute('width')),height=length(attribute('height'));
    if (width && !height && boxWidth && boxHeight) height=width*boxHeight/boxWidth;
    if (height && !width && boxWidth && boxHeight) width=height*boxWidth/boxHeight;
    width ??= boxWidth;height ??= boxHeight;
    return width && height && Number.isFinite(width*height)?{width,height}:null;
  }
  process.on('message',async ({source,displayWidth}:{source:Uint8Array,displayWidth?:number})=>{
    let png:Buffer|null=null;
    try {
      const markup=Buffer.from(source.buffer,source.byteOffset,source.byteLength).toString('utf8')
        .replace(/(\s)(?:[\w.-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
          (match,space:string,double?:string,single?:string)=>(double ?? single ?? '').startsWith('#')?match:space);
      // Size the drawing from the root element: drawing an oversized SVG at its own
      // size could exhaust memory. Twice the figure's size, and at least wide enough
      // for a full-width figure on a high-density screen, within the pixel budget.
      const dimensions=size(markup);
      if (dimensions) {
        const {width,height}=dimensions;
        // When the page gives the figure's width, twice that is sharp on any screen.
        const target=Math.min(maxWidth,displayWidth?2*displayWidth:Math.max(2*width,minWidth),width*Math.sqrt(maxPixels/(width*height)));
        // System fonts take most of a second to load. Plotting exports draw text as
        // glyph paths, so load them only for figures with real text.
        const image=await renderAsync(markup,{font:{loadSystemFonts:/<text[\s>]/.test(markup)},logLevel:'off',
          fitTo:{mode:'width',value:Math.max(1,Math.floor(target))}});
        png=image.asPng();
      }
    } catch {}
    process.send!({png,rss:process.memoryUsage().rss});
  });
}

// Figures are drawn one at a time in a child process. A multi-megabyte SVG takes about
// a hundred megabytes to draw, and the allocator keeps that memory after the drawing
// is done; the hosted service has 512 MB. A process that grew is replaced, and the last
// one exits once no figure is waiting.
const rasterTimeout=20000,rasterIdle=1000,maxWorkerRss=96*1024*1024;
let worker:ChildProcess|undefined,idle:NodeJS.Timeout|undefined;
let drawing:Promise<unknown>=Promise.resolve();
function draw(source:Buffer,displayWidth?:number) {
  clearTimeout(idle);
  if (!worker || worker.exitCode!==null || worker.signalCode) {
    worker=spawn(process.execPath,['-e','('+rasterJob.toString()+')(process.argv[1])',createRequire(import.meta.url).resolve('@resvg/resvg-js')],
      {stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced'});
    worker.unref();
    worker.channel?.unref();
  }
  const child=worker;
  return new Promise<Buffer|null>(resolve=>{
    const done=(png:Buffer|null)=>{
      clearTimeout(timer);
      child.off('message',message);
      child.off('exit',exit);
      resolve(png);
    };
    const message=(reply:{png?:Uint8Array|null,rss?:number})=>{
      if (!reply.rss || reply.rss>maxWorkerRss) { child.kill();if (worker===child) worker=undefined; }
      done(reply.png?Buffer.from(reply.png):null);
    };
    const exit=()=>done(null);
    const timer=setTimeout(()=>{ child.kill();done(null); },rasterTimeout);
    child.on('message',message);
    child.on('exit',exit);
    child.send({source,displayWidth});
  });
}
function release() {
  clearTimeout(idle);
  idle=setTimeout(()=>{ worker?.kill();worker=undefined; },rasterIdle);
  idle.unref();
}
export function rasterizeSvg(source:Buffer,displayWidth?:number) {
  const result=drawing.then(()=>draw(source,displayWidth)).then(png=>png && rasterMime(png)?png:null,()=>null).finally(release);
  drawing=result.then(()=>undefined);
  return result;
}

// Inline SVG charts can hold thousands of shapes (Goodfire's scatter plots have over
// 13000 circles) while each figure is serialized whole and limited to 480000 bytes.
// Count that vector content separately from the document structure the importers walk.
const maxDocumentElements=100000;
const maxSvgElements=100000;
export function documentTooComplex(document:Document) {
  // Walking is cheaper than selector queries, which match each element in turn.
  const count=(root:Element)=>{
    const walker=root.ownerDocument.createTreeWalker(root,1);
    let total=0;
    while (walker.nextNode()) total++;
    return total;
  };
  let svgContent=0;
  for (const svg of document.querySelectorAll('svg')) {
    if (!svg.parentElement?.closest('svg')) svgContent+=count(svg);
  }
  const elements=count(document.documentElement)+1-svgContent;
  return elements>maxDocumentElements ? 'The source exceeded '+maxDocumentElements+' elements outside inline SVG.' :
    svgContent>maxSvgElements ? 'The inline SVG exceeded '+maxSvgElements+' elements.' : null;
}
