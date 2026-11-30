import type { ArticleAsset, AssetKind } from './public-document';
import { canvasPlaceholder } from './archive-figures';

// Transformer Circuits articles load each figure as an SVG exported from Figma
// (`div.sn-figma-div`), number sections in a script, and draw attribution graphs
// interactively (`div.cg-div`). This does what their scripts do for a static page.
type Load=(url:URL,kind:AssetKind)=>Promise<ArticleAsset|null>;
export type CircuitsResult={figures:number;missing:{url:string;what:string}[]};

const maxFigures=80;
const args=(node:Element)=>{
  try { return JSON.parse((node.getAttribute('data-args') ?? '').replaceAll(`'`,`"`)) as Record<string,unknown>; } catch { return null; }
};

// The scripts resolve `/figma/…` against the article's folder.
function articleRoot(address:URL) {
  const href=address.href.split('#')[0].split('?')[0];
  return href.includes('/static_js/')?href.split('/static_js/')[0]+'/':href.split(/[^/]+\.html/)[0].replace(/\/?$/,'/');
}

export function isCircuits(document:Document) {
  return !!document.querySelector('.sn-figma-div[data-args],.cg-div[data-args]');
}

export async function renderCircuits(document:Document,address:URL,load:Load):Promise<CircuitsResult> {
  const missing:CircuitsResult['missing']=[];
  const root=articleRoot(address);
  const hosts=Array.from(document.querySelectorAll('.sn-figma-div[data-args]')).slice(0,maxFigures);
  const text=async (path:string,what:string)=>{
    const url=new URL(path,root);
    const asset=await load(url,'data');
    if (!asset) missing.push({url:url.href,what});
    return asset?.body.toString('utf8') ?? null;
  };
  let figures=0;
  if (hosts.length) {
    const manifestText=await text('figma/manifest.json','figure manifest');
    let numbered:string[]=[];
    try { numbered=JSON.parse(manifestText ?? '{}').figures ?? []; } catch {}
    const slugs=hosts.map(host=>{
      const slug=args(host)?.figma_slug;
      return typeof slug==='string' && /^[\w.-]{1,120}$/.test(slug)?slug:null;
    });
    const files=await Promise.all(slugs.map(slug=>slug?text('figma/'+slug+'.svg','figure '+slug):null));
    let figureCount=0;
    hosts.forEach((host,index)=>{
      const slug=slugs[index];
      if (slug && numbered.includes(slug)) figureCount++;
      const raw=files[index];
      // Parse the file once, in place, the way the script sets the container's HTML.
      if (raw) host.innerHTML=raw.replace(/^\s*<\?xml[^>]*\?>/,'').replace(/<!DOCTYPE[^>]*>/i,'').replace('https://static_js','./static_js');
      const parsed=raw?host.querySelector('svg'):null;
      if (!slug || !parsed) {
        const link=new URL(address);
        link.hash=slug ?? '';
        host.replaceChildren(canvasPlaceholder(document,link.href));
        return;
      }
      host.replaceChildren(parsed);
      const scale=Number(args(host)?.scale) || 1;
      if (scale!==1) for (const name of ['width','height']) {
        const value=Number(parsed.getAttribute(name));
        if (value) parsed.setAttribute(name,String(value*scale));
      }
      // Number the caption the way the script does: "Figure 00:" becomes "Figure N:".
      if (numbered.includes(slug)) for (const tspan of parsed.querySelectorAll('tspan')) {
        const content=tspan.textContent ?? '';
        if (!content.includes('Figure 00')) continue;
        const [, rest]=content.split('Figure 00');
        tspan.innerHTML='<tspan font-weight="bold">Figure '+figureCount+'</tspan>';
        tspan.append(rest ?? '');
      }
      figures++;
    });
  }

  // Interactive graph explorers need the publisher's data server. Link to them.
  for (const graph of document.querySelectorAll('.cg-div')) {
    const link=new URL(address);
    link.hash=graph.closest('[id]')?.id ?? '';
    // The explorer's stylesheet reserves its height. The placeholder fills it.
    const placeholder=canvasPlaceholder(document,link.href);
    placeholder.setAttribute('style',placeholder.getAttribute('style')+';height:100%');
    graph.replaceChildren(placeholder);
  }

  numberSections(document);
  return {figures,missing};
}

// Section counters (§ 1.2) in headings, the contents and "§" cross-references.
function numberSections(document:Document) {
  const sections=new Map<string,string>();
  const prepend=(node:Element,label:string)=>{
    if (Array.from(node.children).some(child=>child.getAttribute('class')==='toc-counter')) return;
    const span=document.createElement('span');
    span.setAttribute('class','toc-counter');
    span.textContent=label+' ';
    node.insertBefore(span,node.firstChild);
  };
  const appendix=[0,0];
  for (const heading of document.querySelectorAll('d-appendix h3, d-appendix h4')) {
    if (heading.closest('d-footnote-list,d-citation-list')) continue;
    const level=Number(heading.localName.at(-1))-3;
    appendix[level]++;
    const pieces=appendix.slice(0,level+1);
    if (pieces[0]>26) break;
    const label='§ '+[String.fromCharCode(64+pieces[0]),...pieces.slice(1)].join('.');
    for (let after=level+1;after<appendix.length;after++) appendix[after]=0;
    const id=heading.querySelector('a')?.getAttribute('id');
    if (id) sections.set(id,label);
    prepend(heading,label);
  }
  const article=document.querySelector('d-article');
  const counter=[0,0,0];
  for (const heading of article?.querySelectorAll('h2,h3,h4') ?? []) {
    const level=Number(heading.localName.at(-1))-2;
    counter[level]++;
    if (counter[0]===0) continue;
    const label='§ '+counter.slice(0,level+1).filter(Boolean).join('.');
    for (let after=level+1;after<counter.length;after++) counter[after]=0;
    const id=heading.querySelector('a')?.getAttribute('id');
    if (id) sections.set(id,label);
    prepend(heading,label);
  }
  if (!sections.size) return;
  for (const link of document.querySelectorAll('.toc a[href^="#"]')) {
    const label=sections.get(link.getAttribute('href')!.slice(1));
    if (label) prepend(link,label);
  }
  for (const link of article?.querySelectorAll('a[href^="#"]:not([id])') ?? []) {
    if (link.querySelector('.toc-counter') || !(link.textContent ?? '').startsWith('§')) continue;
    const label=sections.get(link.getAttribute('href')!.slice(1));
    if (label) link.textContent=label+(link.textContent ?? '').slice(1);
  }
}
