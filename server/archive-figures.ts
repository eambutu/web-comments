import { parseHTML } from 'linkedom';
import postcss, { type AtRule, type Rule } from 'postcss';
import { styleText } from './css-text';
import { maxArchiveFigures, maxFigureCss, maxFigureMarkup, maxFigureScript, type ArchiveFigure } from '../shared/article-archive';

// A canvas or SVG figure the publisher draws with an inline script. The script runs later in
// a sandboxed, network-less frame over the figure's slot in the saved layout.
type PreparedFigure={host:Element;markup:string;script:string;open:string;close:string;htmlClass:string;bodyClass:string};

const scriptTypes=new Set(['','text/javascript','application/javascript','text/ecmascript','application/ecmascript']);
const quote=(value:string)=>value.replace(/[&<>"]/g,char=>'&#'+char.charCodeAt(0)+';');

const escapeRegExp=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const outerTags=['html','body','main','article'];

// Names a script declares at its top level, which other figure scripts may call
// (a shared helper such as `var PK=(function(){...})()`).
function declaredNames(script:string) {
  const names=new Set<string>();
  for (const match of script.matchAll(/^(?:var|let|const|class|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1]);
  for (const match of script.matchAll(/^\s*(?:window|globalThis|self)\.([A-Za-z_$][\w$]*)\s*=[^=]/gm)) names.add(match[1]);
  return names;
}

// Elements a publisher script fills in: a canvas, or an inline SVG saved with no content.
export function isDrawnElement(node:Element) {
  return node.localName==='canvas' ||
    (node.localName==='svg' && !node.parentElement?.closest('svg') && !node.children.length && !node.textContent?.trim());
}

function scriptHosts(document:Document,scripts:string[]) {
  const hosts=new Map<Element,number[]>();
  for (const drawn of Array.from(document.querySelectorAll('canvas,svg')).filter(isDrawnElement)) {
    // The host is the nearest element with an id that an inline script names.
    for (let node=drawn.parentElement;node && !outerTags.includes(node.localName);node=node.parentElement) {
      if (!node.id) continue;
      if (hosts.has(node)) break;
      const pattern=new RegExp('[\'"#]'+escapeRegExp(node.id)+'[\'"\\s.:\\[]');
      const using=scripts.flatMap((text,index)=>pattern.test(text)?[index]:[]);
      if (!using.length) continue;
      if (node.querySelectorAll('*').length<=400 &&
          !Array.from(hosts.keys()).some(host=>host.contains(node) || node.contains(host))) hosts.set(node,using);
      break;
    }
  }
  // A chart whose script reveals or toggles series from a button, such as "Spoil our
  // results", has its interaction in the script too. Its SVG can hold over a thousand shapes.
  for (const button of document.querySelectorAll('figure[id] button')) {
    const host=button.closest('figure[id]')!;
    if (outerTags.includes(host.localName) || host.querySelectorAll('*').length>4000 ||
        Array.from(hosts.keys()).some(other=>other.contains(host) || host.contains(other))) continue;
    const ids:string[]=[];
    for (let node:Element|null=button;node && node!==host.parentElement;node=node.parentElement) if (node.id) ids.push(node.id);
    const pattern=new RegExp('[\'"#](?:'+ids.map(escapeRegExp).join('|')+')[\'"\\s.:\\[]');
    const using=scripts.flatMap((text,index)=>pattern.test(text)?[index]:[]);
    if (using.length) hosts.set(host,using);
  }
  return hosts;
}

// The figure's own scripts, plus the earlier scripts that declare helpers they call, in page order.
function figureScript(scripts:string[],declared:Set<string>[],using:number[]) {
  const needed=new Set(using);
  const queue=[...using];
  while (queue.length) {
    const text=scripts[queue.pop()!];
    declared.forEach((names,index)=>{
      if (needed.has(index)) return;
      for (const name of names) {
        if (new RegExp('(?<![\\w$.])'+escapeRegExp(name)+'(?![\\w$])').test(text)) { needed.add(index);queue.push(index);return; }
      }
    });
  }
  return Array.from(needed).sort((a,b)=>a-b).map(index=>scripts[index]).join('\n;\n');
}

export function prepareFigures(document:Document):PreparedFigure[] {
  const scripts=Array.from(document.querySelectorAll('script:not([src])')).filter(script=>
    scriptTypes.has((script.getAttribute('type') ?? '').trim().toLowerCase()) && script.textContent?.trim()).map(script=>script.textContent!);
  const declared=scripts.map(declaredNames);
  const prepared:PreparedFigure[]=[];
  for (const [host,using] of scriptHosts(document,scripts)) {
    if (prepared.length>=maxArchiveFigures) break;
    const script=figureScript(scripts,declared,using);
    if (script.length>maxFigureScript) continue;
    const clone=host.cloneNode(true) as Element;
    clone.setAttribute('data-wc-host','');
    clone.querySelectorAll('figcaption,script,noscript,iframe,frame,object,embed,base,meta,link,form').forEach(node=>node.remove());
    const markup=clone.outerHTML;
    if (markup.length>maxFigureMarkup) continue;
    // Recreate the ancestor chain so descendant selectors in the publisher CSS still apply.
    const ancestors:Element[]=[];
    for (let node=host.parentElement;node && node.localName!=='body' && node.localName!=='html';node=node.parentElement) ancestors.unshift(node);
    const open=ancestors.map(node=>'<'+node.localName+' data-wc-ancestor=""'+(node.id?' id="'+quote(node.id)+'"':'')+
      (node.getAttribute('class')?' class="'+quote(node.getAttribute('class')!)+'"':'')+'>').join('');
    const close=ancestors.reverse().map(node=>'</'+node.localName+'>').join('');
    prepared.push({host,markup,script,open,close,
      htmlClass:(document.documentElement.getAttribute('class') ?? '').slice(0,1024),
      bodyClass:(document.body?.getAttribute('class') ?? '').slice(0,1024)});
  }
  return prepared;
}

// Shown wherever a canvas cannot be replayed, and under a replayed figure until its frame reports a size.
export function canvasPlaceholder(document:Document,link:string) {
  const box=document.createElement('div');
  box.setAttribute('data-wc-placeholder','');
  box.setAttribute('style','display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:.35em;min-height:10em;'+
    'padding:1em;box-sizing:border-box;border:1px dashed #b9b5ab;border-radius:8px;color:#6b665c;font:14px/1.4 system-ui,sans-serif;text-align:center');
  box.append('Interactive figure. ');
  const anchor=document.createElement('a');
  anchor.setAttribute('href',link);
  anchor.setAttribute('target','_blank');
  anchor.setAttribute('rel','noopener noreferrer');
  anchor.textContent='Open it on the original page';
  box.append(anchor);
  return box;
}

// Keep the caption in the saved page for reading and comments. Everything else moves into
// a slot that the replayed figure covers.
export function slotFigures(document:Document,figures:PreparedFigure[]) {
  figures.forEach(({host},index)=>{
    if (!host.isConnected) return;
    const slot=document.createElement('div');
    slot.setAttribute('data-wc-figure-slot',String(index));
    for (const child of Array.from(host.childNodes)) {
      if ((child as Element).localName!=='figcaption') slot.append(child);
    }
    host.prepend(slot);
  });
}

function hostSelector(selector:string) {
  return selector.replace(/::?(?:before|after|first-line|first-letter|marker|placeholder|selection|backdrop)\b/gi,'')
    .replace(/::?[\w-]+(?:\([^)]*\))?/g,match=>/^:(?:not|is|where|has)\(/i.test(match)?match:'').trim() || '*';
}

// The figure's frame gets only the rules that can match its markup, plus the fonts,
// keyframes and custom properties those rules name.
export function finishFigures(figures:PreparedFigure[],sheets:string[]):ArchiveFigure[] {
  const roots=sheets.map(css=>{ try { return postcss.parse(css); } catch { return null; } }).filter(root=>root!==null);
  const result:ArchiveFigure[]=[];
  for (const figure of figures) {
    const {document}=parseHTML('<!doctype html><html class="'+quote(figure.htmlClass)+'"><body class="'+quote(figure.bodyClass)+'">'+
      figure.open+figure.markup+figure.close+'</body></html>');
    const kept=postcss.root();
    for (const source of roots) {
      const root=source.clone();
      root.walkRules(rule=>{
        if (rule.parent?.type==='atrule' && /keyframes$/i.test((rule.parent as AtRule).name)) return;
        const matches=rule.selectors.some(selector=>{
          try { return !!document.querySelector(hostSelector(selector)); } catch { return false; }
        });
        if (!matches) rule.remove();
      });
      kept.append(root.nodes);
    }
    const text=kept.toString();
    // Compute the text outside each rule once. Embedded fonts make it megabytes long.
    const outsideFaces=text.toLowerCase().replace(/@font-face\s*{[^}]*}/g,'');
    const outsideKeyframes=text.replace(/@[\w-]*keyframes[^{]*{(?:[^{}]*{[^}]*})*[^}]*}/g,'');
    kept.walkAtRules(/^font-face$/i,face=>{
      let family='';
      face.walkDecls(/^font-family$/i,decl=>{ family=decl.value.replace(/^['"]|['"]$/g,'').toLowerCase(); });
      if (!family || !outsideFaces.includes(family)) face.remove();
    });
    kept.walkAtRules(/keyframes$/i,frames=>{
      const name=frames.params.trim();
      if (!outsideKeyframes.includes(name)) frames.remove();
    });
    let removed=true;
    while (removed) {
      removed=false;
      kept.walkAtRules(rule=>{
        if (rule.nodes && !rule.nodes.length) { rule.remove();removed=true; }
      });
    }
    // Keep the slot and the frame aligned. Without its rules the script still runs unstyled.
    let css=styleText(kept);
    if (css.length>maxFigureCss) css='';
    // Figures from one page usually keep the same rules and fonts. Store them once.
    const shared=css?result.findIndex(earlier=>earlier.cssFrom===undefined && earlier.css===css):-1;
    result.push({markup:figure.open+figure.markup+figure.close,css:shared>=0?'':css,...(shared>=0?{cssFrom:shared}:{}),
      script:figure.script,htmlClass:figure.htmlClass,bodyClass:figure.bodyClass});
  }
  return result;
}

export type { PreparedFigure, Rule };
