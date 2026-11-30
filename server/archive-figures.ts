import { parseHTML } from 'linkedom';
import postcss, { type AtRule, type Rule } from 'postcss';
import { styleText } from './css-text';
import { maxArchiveFigures, maxFigureCss, maxFigureMarkup, maxFigureScript, type ArchiveFigure } from '../shared/article-archive';

// A canvas figure the publisher draws with an inline script. The script runs later in
// a sandboxed, network-less frame over the figure's slot in the saved layout.
type PreparedFigure={host:Element;markup:string;script:string;open:string;close:string;htmlClass:string;bodyClass:string};

const scriptTypes=new Set(['','text/javascript','application/javascript','text/ecmascript','application/ecmascript']);
const quote=(value:string)=>value.replace(/[&<>"]/g,char=>'&#'+char.charCodeAt(0)+';');

export function prepareFigures(document:Document):PreparedFigure[] {
  const scripts=Array.from(document.querySelectorAll('script:not([src])')).filter(script=>
    scriptTypes.has((script.getAttribute('type') ?? '').trim().toLowerCase()) && script.textContent?.trim());
  // Each host with the ids a publisher script would use to find it: the host's own and
  // those between it and the canvas or button the script drives.
  const hosts=new Map<Element,Set<string>>();
  function addHost(host:Element|null,trigger:Element,maxElements:number) {
    if (!host || ['html','body','main','article'].includes(host.localName) || host.querySelectorAll('*').length>maxElements) return;
    const ids=hosts.get(host) ?? new Set<string>();
    for (let node:Element|null=trigger;node && node!==host.parentElement;node=node.parentElement) if (node.id) ids.add(node.id);
    hosts.set(host,ids);
  }
  for (const canvas of document.querySelectorAll('canvas')) addHost(canvas.closest('figure[id]') ?? canvas.closest('[id]'),canvas,400);
  // A chart whose script reveals or toggles series from a button, such as "Spoil our
  // results", has its interaction in the script too. Its SVG can hold over a thousand shapes.
  for (const button of document.querySelectorAll('figure[id] button')) addHost(button.closest('figure[id]'),button,4000);
  const escapeId=(id:string)=>id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const prepared:PreparedFigure[]=[];
  for (const [host,ids] of hosts) {
    if (prepared.length>=maxArchiveFigures) break;
    const pattern=new RegExp('[\'"#](?:'+[...ids].map(escapeId).join('|')+')[\'"\\s.:\\[]');
    const script=scripts.filter(node=>pattern.test(node.textContent!)).map(node=>node.textContent).join('\n;\n');
    if (!script || script.length>maxFigureScript) continue;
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
    kept.walkAtRules(/^font-face$/i,face=>{
      let family='';
      face.walkDecls(/^font-family$/i,decl=>{ family=decl.value.replace(/^['"]|['"]$/g,'').toLowerCase(); });
      if (!family || !text.toLowerCase().replace(/@font-face\s*{[^}]*}/g,'').includes(family)) face.remove();
    });
    kept.walkAtRules(/keyframes$/i,frames=>{
      const name=frames.params.trim();
      if (!text.replace(/@[\w-]*keyframes[^{]*{(?:[^{}]*{[^}]*})*[^}]*}/g,'').includes(name)) frames.remove();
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
    result.push({markup:figure.open+figure.markup+figure.close,css,script:figure.script,htmlClass:figure.htmlClass,bodyClass:figure.bodyClass});
  }
  return result;
}

export type { PreparedFigure, Rule };
