import katex from 'katex';
import { katexStylesheet } from './archive-distill';

// Pages that load KaTeX's auto-render script write TeX between delimiters such as
// $$...$$ or \(...\) and typeset it in the browser. The saved frame runs no scripts,
// so typeset it here with the delimiters and ignored tags the page passes.
type Delimiter={left:string;right:string;display:boolean};
const defaultDelimiters:Delimiter[]=[
  {left:'$$',right:'$$',display:true},
  {left:'\\(',right:'\\)',display:false},
  {left:'\\begin{equation}',right:'\\end{equation}',display:true},
  {left:'\\begin{align}',right:'\\end{align}',display:true},
  {left:'\\begin{gather}',right:'\\end{gather}',display:true},
  {left:'\\[',right:'\\]',display:true},
];
const defaultIgnored=['script','noscript','style','textarea','pre','code','option'];

function autoRenderCall(document:Document) {
  for (const script of document.querySelectorAll('script')) {
    const code=(script.getAttribute('onload') ?? '')+'\n'+(script.getAttribute('src')?.includes('auto-render')?'':script.textContent ?? '');
    const index=code.indexOf('renderMathInElement(');
    if (index>=0) return code.slice(index);
  }
  const loader=Array.from(document.querySelectorAll('script[src]')).some(node=>/katex[^/]*\/(?:.*\/)?auto-render/i.test(node.getAttribute('src')!));
  return loader?'':null;
}

// Reads JavaScript string literals as the browser would.
const unquote=(literal:string)=>{
  try { return JSON.parse('"'+literal.slice(1,-1).replace(/\\'/g,"'").replace(/"/g,'\\"')+'"') as string; } catch { return null; }
};
function options(call:string) {
  const delimiters:Delimiter[]=[];
  const list=call.match(/delimiters\s*:\s*\[([\s\S]*?)\]\s*[,}]/);
  if (list) {
    const string=String.raw`('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")`;
    for (const entry of list[1].matchAll(/\{([^{}]*)\}/g)) {
      const left=entry[1].match(new RegExp('left\\s*:\\s*'+string))?.[1];
      const right=entry[1].match(new RegExp('right\\s*:\\s*'+string))?.[1];
      const display=/display\s*:\s*true/.test(entry[1]);
      const pair={left:left && unquote(left),right:right && unquote(right),display};
      if (pair.left && pair.right) delimiters.push(pair as Delimiter);
    }
  }
  const ignored=call.match(/ignoredTags\s*:\s*\[([^\]]*)\]/)?.[1].match(/[\w-]+/g)?.map(tag=>tag.toLowerCase());
  const ignoredClasses=call.match(/ignoredClasses\s*:\s*\[([^\]]*)\]/)?.[1].match(/[\w-]+/g);
  return {delimiters:delimiters.length?delimiters:defaultDelimiters,ignored:new Set(ignored ?? defaultIgnored),ignoredClasses:ignoredClasses ?? []};
}

// KaTeX auto-render's own rule: the closing delimiter is the first one outside braces.
function endOfMath(delimiter:string,text:string,start:number) {
  let braces=0;
  for (let index=start;index<text.length;index++) {
    const char=text[index];
    if (braces<=0 && text.startsWith(delimiter,index)) return index;
    if (char==='\\') index++;
    else if (char==='{') braces++;
    else if (char==='}') braces--;
  }
  return -1;
}

function split(text:string,delimiters:Delimiter[]) {
  const parts:({text:string}|{tex:string;display:boolean;raw:string})[]=[];
  let rest=text;
  for (;;) {
    let first:{index:number;delimiter:Delimiter}|undefined;
    for (const delimiter of delimiters) {
      const index=rest.indexOf(delimiter.left);
      if (index>=0 && (!first || index<first.index)) first={index,delimiter};
    }
    if (!first) break;
    const {index,delimiter}=first;
    const end=endOfMath(delimiter.right,rest,index+delimiter.left.length);
    if (end<0) break;
    if (index) parts.push({text:rest.slice(0,index)});
    const raw=rest.slice(index,end+delimiter.right.length);
    // Environments keep their \begin and \end, as auto-render does.
    const tex=/^\\begin\{/.test(delimiter.left)?raw:rest.slice(index+delimiter.left.length,end);
    parts.push({tex,display:delimiter.display,raw});
    rest=rest.slice(end+delimiter.right.length);
  }
  if (rest) parts.push({text:rest});
  return parts;
}

export function renderAutoMath(document:Document) {
  const call=autoRenderCall(document);
  if (call===null || !document.body) return false;
  const {delimiters,ignored,ignoredClasses}=options(call);
  let rendered=0;
  function visit(node:Node) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType===1) {
        const element=child as Element;
        const classes=(element.getAttribute('class') ?? '').split(/\s+/);
        if (!ignored.has(element.localName.toLowerCase()) && element.localName!=='svg' && !classes.includes('katex') &&
            !ignoredClasses.some(name=>classes.includes(name))) visit(element);
      } else if (child.nodeType===3) {
        // Adjacent text nodes read as one string, as in the browser.
        let text=child.textContent ?? '';
        if (!child.parentNode) continue;
        const merged=[];
        for (let next=child.nextSibling;next?.nodeType===3;next=next.nextSibling) { text+=next.textContent ?? '';merged.push(next); }
        const parts=split(text,delimiters);
        if (parts.length===1 && 'text' in parts[0]) continue;
        merged.forEach(node=>node.remove());
        const nodes=parts.map(part=>{
          if ('text' in part) return document.createTextNode(part.text);
          const holder=document.createElement('span');
          try {
            holder.innerHTML=katex.renderToString(part.tex,{displayMode:part.display,throwOnError:false,output:'html'});
            rendered++;
          } catch { holder.textContent=part.raw; }
          return holder.firstElementChild && holder.childNodes.length===1?holder.firstElementChild:holder;
        });
        (child as ChildNode).replaceWith(...nodes);
      }
    }
  }
  visit(document.body);
  if (rendered) {
    // The page's KaTeX build may be older than the renderer here, so use the
    // stylesheet that matches the renderer's markup.
    const links=Array.from(document.querySelectorAll('link[rel~="stylesheet"]')).filter(link=>/katex[^/]*\/dist\/katex(?:\.min)?\.css/i.test(link.getAttribute('href') ?? ''));
    for (const link of links) link.setAttribute('href',katexStylesheet);
    if (!links.length) {
      const link=document.createElement('link');
      link.setAttribute('rel','stylesheet');
      link.setAttribute('href',katexStylesheet);
      document.head?.append(link);
    }
  }
  return rendered>0;
}
