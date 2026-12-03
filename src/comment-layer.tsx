import React, { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { htmlThreadRanges } from './html-document';
import { inlineQuoteIndex } from './inline-anchors';
import { cardPosition, frameOffset, readingColumn, translate, visibleLine } from './inline-geometry';
import type { CardToPage, PageToCard } from './inline-protocol';
import type { Capture, Thread } from './model';
import { BubbleIcon, PillButton, SelectionBar, ThreadMarker } from './ui';
import tokens from './ui/tokens.css?text';
import components from './ui/ui.css?text';

// A thread's passage on the page. Every box is in top-window coordinates.
export type Target = {
  range?:Range;
  // The passage's first and last line boxes and reading column, even when scrolled out of view.
  place():{line:DOMRect;last:DOMRect;column:DOMRect}|null;
  line():DOMRect|null;last():DOMRect|null;column():DOMRect|null;reveal():void;hit(x:number,y:number):boolean;order:number;
};
// How the layer reads one kind of page: a saved HTML layout, a publisher's page, or a PDF.
export type PageAdapter = {
  doc:Document;
  contains(node:Node):boolean;
  capture(range:Range):Capture|null;
  targets(threads:Thread[]):Map<string,Target>;
  paint(threads:Thread[],targets:Map<string,Target>,draft:Range|null):void;
  observe(changed:()=>void):()=>void;
  dispose():void;
};

const layerCss=`
  :host { all:initial; }
  .layer { position:fixed; inset:0; pointer-events:none; font-family:var(--wc-font); }
  .threads { position:absolute; right:20px; bottom:20px; pointer-events:auto; }
  [hidden], ::slotted([hidden]) { display:none!important; }
  iframe, ::slotted(.wc-card-surface) { position:absolute; pointer-events:auto; box-sizing:border-box; border:0; background:transparent;
    color-scheme:light; overflow:auto; overscroll-behavior:contain; border-radius:var(--wc-radius-card);
    /* A long thread scrolls inside the card. The outline keeps its edge visible at the cut. */
    outline:1px solid var(--wc-border); outline-offset:-1px; }
`;

type Marker = {id:string;x:number;y:number;count:number;index:number};
type View = {markers:Marker[];bar:{x:number;y:number;docked?:boolean}|null;threads:number;showPill:boolean;unavailable:boolean;listing:boolean};
type Active = {type:'draft';range:Range}|{type:'thread';id:string}|{type:'list'}|null;

function Controls({read,subscribe,onMarker,onComment,onList,onUnavailable}:{
  read:()=>View;subscribe:(listener:()=>void)=>()=>void;onMarker:(id:string)=>void;onComment:()=>void;onList:()=>void;onUnavailable:()=>void;
}) {
  const view=useSyncExternalStore(subscribe,read);
  return <div className="layer">
    {view.markers.map(marker=><ThreadMarker key={marker.id} count={marker.count}
      label={`Open comment ${marker.index+1}, ${marker.count} ${marker.count===1?'message':'messages'}`}
      style={{left:marker.x,top:marker.y}} onOpen={()=>onMarker(marker.id)}/>)}
    {view.bar && (view.bar.docked
      ? <SelectionBar docked onComment={onComment} style={{left:'50%',bottom:view.bar.y,transform:'translateX(-50%)'}}/>
      : <SelectionBar onComment={onComment} style={{left:view.bar.x,top:view.bar.y}}/>)}
    {view.unavailable
      ? <PillButton className="threads wc-threads-pill" variant="outline" onClick={onUnavailable}
        title="The comment card could not load on this page">Use Chrome side panel</PillButton>
      : view.showPill && <PillButton className="threads wc-threads-pill" icon={<BubbleIcon/>} onClick={onList}
        disabled={!view.threads} aria-expanded={view.threads?view.listing:undefined}
        title={view.threads?(view.listing?'Hide comments':'Show all comments'):'Select text to comment'}>
        {view.threads ? `${view.threads} ${view.threads===1?'thread':'threads'}` : 'Select text to comment'}
      </PillButton>}
  </div>;
}

export function commentLayer({adapter,surface,post,openPanel,alwaysShowPill=false,cardWidth=348,topInset}:{
  adapter:PageAdapter;surface:HTMLElement;post:(message:PageToCard)=>void;openPanel?:()=>void;
  alwaysShowPill?:boolean;cardWidth?:number;
  // The bottom edge of the page's own top controls, such as the web app's Share bar.
  topInset?:()=>number;
}) {
  const embedded=surface instanceof HTMLIFrameElement;
  const host=document.createElement('div');
  host.setAttribute(embedded?'data-web-comments-overlay':'data-web-comments-layer','');
  host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;display:block!important;pointer-events:none!important;z-index:2147483000!important;';
  const shadow=host.attachShadow({mode:embedded?'closed':'open'});
  const sheet=new CSSStyleSheet();sheet.replaceSync(tokens+components+layerCss);
  shadow.adoptedStyleSheets=[sheet];
  const mount=document.createElement('div');
  shadow.append(mount);
  if (embedded) shadow.append(surface);
  else {
    // The web app renders its own card into this element. Publisher pages only ever get
    // the extension-origin frame, inside a closed shadow root.
    surface.classList.add('wc-card-surface');
    surface.tabIndex=-1;
    shadow.append(document.createElement('slot'));
    host.append(surface);
  }
  surface.hidden=true;

  const abort=new AbortController();
  const {signal}=abort;
  let active:Active=null,threads:Thread[]=[],counts:Record<string,number>={};
  let targets=new Map<string,Target>(),selected:Range|null=null;
  let raf=0,reindex=0,cardHeight=120,dirty=false,unavailable=false,covered=false;
  let returnFocus:Element|null=null;
  let view:View={markers:[],bar:null,threads:0,showPill:alwaysShowPill,unavailable:false,listing:false};
  // An open card keeps its offset from its passage, so it scrolls with the page instead of following.
  let pin:{offset:number;left:number;width:number;height:number;key:string}|null=null;
  const listeners=new Set<()=>void>();
  function publish(next:View) {
    if (JSON.stringify(next)===JSON.stringify(view)) return;
    view=next;
    for (const listener of listeners) listener();
  }
  const open=()=>threads.filter(thread=>!thread.resolved && targets.has(thread.id))
    .sort((a,b)=>targets.get(a.id)!.order-targets.get(b.id)!.order);

  function show(message:PageToCard) {
    post(message);
    if (!surface.hidden) return drawSoon();
    returnFocus=document.activeElement;
    surface.hidden=false;
    pin=null;
    surface.focus({preventScroll:true});
    drawSoon();
  }
  function openThread(id:string) {
    selected=null;dirty=false;pin=null;
    active={type:'thread',id};
    show({type:'thread',id});
    paint();
  }
  function startDraft() {
    if (!selected || unavailable) return;
    const capture=adapter.capture(selected);
    if (!capture?.anchor) return;
    if (capture.anchor.kind==='html') {
      const count=inlineQuoteIndex(capture.text).count(capture.anchor.exact);
      if (count>1) capture.anchor.occurrences=count;
    }
    active={type:'draft',range:selected.cloneRange()};
    selected=null;adapter.doc.getSelection()?.removeAllRanges();
    paint();
    show({type:'draft',capture});
  }
  function close() {
    active=null;dirty=false;surface.hidden=true;
    post({type:'closed'});
    paint();
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus({preventScroll:true});
    drawSoon();
  }
  function toggleList() {
    if (active?.type==='list' && !surface.hidden) return close();
    const list=open();
    if (!list.length) return;
    selected=null;dirty=false;
    active={type:'list'};
    show({type:'list',order:list.map(thread=>thread.id)});
    paint();
  }
  function reveal(id:string) {
    const target=targets.get(id);
    if (!target) return;
    target.reveal();
    openThread(id);
  }
  function paint() {
    adapter.paint(threads.filter(thread=>!thread.resolved),targets,active?.type==='draft'?active.range:null);
  }

  function selectionChanged() {
    const selection=adapter.doc.getSelection();
    selected=null;
    if (selection?.rangeCount && !selection.isCollapsed) {
      const range=selection.getRangeAt(0);
      const fields='input,textarea,[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
      const inField=[range.startContainer,range.endContainer].some(node=>
        (node instanceof Element?node:node.parentElement)?.closest(fields));
      const text=range.toString();
      if (!inField && adapter.contains(range.commonAncestorContainer) && text.trim() && text.length<=6000) selected=range.cloneRange();
    }
    drawSoon();
  }
  function draw() {
    raf=0;
    const width=document.documentElement.clientWidth;
    const narrow=width<=phoneWidth;
    let bar:View['bar']=null;
    if (selected && active?.type!=='draft' && !unavailable && !covered) {
      const line=visibleLine(selected,true),box=line && translate(line,adapter.doc.defaultView!);
      // A phone draws its own Copy menu at the selection, so the bar docks at the bottom of the screen.
      if (box && touch()) bar={x:0,y:Math.round(innerHeight-keyboardTop()+20),docked:true};
      else if (box) bar={x:Math.round(Math.max(4,Math.min(box.right-96,width-110))),y:Math.round(Math.min(box.bottom+8,innerHeight-44))};
    }
    const markers:Marker[]=[];
    const list=open();
    list.forEach((thread,index)=>{
      if (active?.type==='thread' && active.id===thread.id && !surface.hidden) return;
      const target=targets.get(thread.id)!,line=target.line();
      if (!line) return;
      const column=target.column() ?? line;
      // Without a margin beside the text, a count would cover words. The highlight itself opens the thread.
      if (narrow && column.right+52>width) return;
      const x=Math.round(Math.max(4,Math.min((column.right+52<=width?column.right:line.right)+8,width-52)));
      let y=Math.round(Math.max(2,line.top));
      for (const other of markers) if (Math.abs(other.x-x)<44 && Math.abs(other.y-y)<26) y=other.y+26;
      if (y+24>innerHeight) return;
      markers.push({id:thread.id,x,y,count:counts[thread.id] ?? 1,index});
    });
    const sheetOpen=narrow && !!active && !surface.hidden;
    publish({markers,bar,threads:list.length,showPill:(alwaysShowPill || list.length>0) && !bar?.docked && !sheetOpen && !covered,unavailable,
      listing:active?.type==='list' && !surface.hidden});
    if (!active || surface.hidden) return;
    const anchor=active.type==='draft'?rangePlace(active.range,adapter.doc.defaultView!)
      : active.type==='thread'?targets.get(active.id)?.place() ?? null : null;
    // The card stays between the top controls and the threads pill, with room to breathe.
    const pill=shadow.querySelector('.wc-threads-pill')?.getBoundingClientRect();
    const band={top:Math.max(8,(topInset?.() ?? 0)+12),bottom:pill?.height?pill.top-12:innerHeight-8};
    if (narrow) return drawSheet(anchor,band.top);
    surface.classList.remove('wc-card-sheet');
    let bounds=cardPosition(anchor,cardHeight,cardWidth,band);
    if (anchor) {
      // Placed once where it fits on screen, then fixed to the passage: scrolling away
      // carries the card off screen with it. New content, a resize or moved controls place it again.
      const key=[cardHeight,band.top,band.bottom].join();
      if (!pin || pin.key!==key) pin={offset:bounds.top-anchor.line.top,left:bounds.left,width:bounds.width,height:bounds.height,key};
      bounds={left:pin.left,top:Math.round(anchor.line.top+pin.offset),width:pin.width,height:pin.height};
    }
    surface.style.left=bounds.left+'px';surface.style.top=bounds.top+'px';
    surface.style.width=bounds.width+'px';surface.style.height=bounds.height+'px';
    // A pinned card scrolling out of the band is cut off at its edges instead of covering the controls.
    const above=Math.max(0,band.top-bounds.top),below=Math.max(0,bounds.top+bounds.height-band.bottom);
    surface.style.clipPath=above || below ? `inset(${Math.min(above,bounds.height)}px -24px ${Math.min(below,bounds.height)}px -24px)` : '';
  }
  // On a phone the card is a sheet docked to the bottom of the screen, above the keyboard when it is open.
  // When it first opens, the page scrolls so the passage sits just above the sheet.
  function drawSheet(anchor:ReturnType<typeof rangePlace>,top:number) {
    const gap=8,bottom=keyboardTop()-gap;
    const height=Math.max(96,Math.min(cardHeight,Math.round((bottom-top)*sheetShare)));
    surface.classList.add('wc-card-sheet');
    surface.style.left=gap+'px';surface.style.width=(document.documentElement.clientWidth-2*gap)+'px';
    surface.style.top=(bottom-height)+'px';surface.style.height=height+'px';surface.style.clipPath='';
    if (anchor && !pin) {
      pin={offset:0,left:gap,width:0,height,key:'sheet'};
      const room=bottom-height-gap-top,want=Math.min(anchor.last.bottom-anchor.line.top,room);
      const goal=top+Math.max(gap,(room-want)/2);
      const shift=Math.round(anchor.line.top-goal);
      if (Math.abs(shift)>4) scrollPage(shift);
    }
  }
  // Scrolls whatever holds the passage: the saved layout's frame, or the window.
  function scrollPage(pixels:number) {
    const range=active?.type==='draft'?active.range:active?.type==='thread'?targets.get(active.id)?.range:undefined;
    const scroller=range && scrollerOf(range.startContainer);
    if (scroller) scroller.scrollBy({top:pixels,behavior:'smooth'});
  }
  function drawSoon() { if (!raf && !signal.aborted) raf=requestAnimationFrame(draw); }
  function index() {
    reindex=0;
    targets=adapter.targets(threads);
    paint();
    post({type:'missing',ids:threads.filter(thread=>!targets.has(thread.id)).map(thread=>thread.id)});
    drawSoon();
  }
  function changed() {
    if (threads.length && !reindex) reindex=window.setTimeout(index,120);
    drawSoon();
  }
  function receive(message:CardToPage) {
    switch (message.type) {
      case 'threads': {
        threads=message.threads;counts=message.counts;
        const current=active;
        if (current?.type==='thread' && !threads.some(thread=>thread.id===current.id && !thread.resolved)) close();
        index();break;
      }
      case 'focus': {
        const target=targets.get(message.id);
        if (target && !target.line()) target.reveal();
        active={type:'thread',id:message.id};dirty=false;paint();drawSoon();break;
      }
      case 'open': reveal(message.id);break;
      case 'height': cardHeight=Math.max(48,Math.ceil(message.pixels)+2);drawSoon();break;
      case 'dirty': dirty=message.value;break;
      case 'dismiss': close();break;
    }
  }

  const root=createRoot(mount);
  root.render(<Controls read={()=>view} subscribe={listener=>{listeners.add(listener);return ()=>listeners.delete(listener);}}
    onMarker={openThread} onComment={startDraft} onList={toggleList} onUnavailable={()=>openPanel?.()}/>);
  (embedded?document.documentElement:document.body).append(host);

  const stopObserving=adapter.observe(changed);
  const docs=[...new Set([document,adapter.doc])];
  for (const doc of docs) {
    const win=doc.defaultView!;
    doc.addEventListener('scroll',drawSoon,{capture:true,passive:true,signal});
    win.addEventListener('resize',()=>{pin=null;changed();},{signal});
    // The on-screen keyboard shrinks the visual viewport without resizing the window.
    win.visualViewport?.addEventListener('resize',drawSoon,{signal});
    win.visualViewport?.addEventListener('scroll',drawSoon,{signal});
    doc.addEventListener('keydown',event=>{
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target=event.composedPath()[0];
      const typing=target instanceof Element && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
      if (typing) return;
      if ((event.key==='c' || event.key==='C') && selected && active?.type!=='draft') { event.preventDefault();startDraft(); }
      else if ((event.key==='e' || event.key==='E') && active?.type==='thread' && !surface.hidden) { event.preventDefault();post({type:'resolve'}); }
      else if (event.key==='Escape' && active) { event.preventDefault();close(); }
    },{signal});
    // Clicking away closes the card, unless a comment is half written.
    doc.addEventListener('pointerdown',event=>{
      if (!active || surface.hidden || dirty) return;
      if (event.composedPath().some(node=>node===host || node===surface)) return;
      close();
    },{capture:true,signal});
  }
  adapter.doc.addEventListener('selectionchange',selectionChanged,{signal});
  adapter.doc.fonts?.addEventListener('loadingdone',changed,{signal});
  // On a touch screen, tapping a highlighted link opens its thread rather than the link, which a long
  // press still offers. Otherwise a comment on a link could only be reached from the threads list.
  adapter.doc.addEventListener('click',event=>{
    if (!touch() || event.button!==0 || !(event.target instanceof Element) || !event.target.closest('a[href]')
      || !adapter.doc.getSelection()?.isCollapsed) return;
    const id=threadAt(event);
    if (!id) return;
    event.preventDefault();event.stopImmediatePropagation();
    openThread(id);
  },{capture:true,signal});
  function threadAt(event:MouseEvent) {
    const offset=translate(new DOMRect(event.clientX,event.clientY,0,0),adapter.doc.defaultView!) ?? new DOMRect(event.clientX,event.clientY,0,0);
    return open().find(thread=>targets.get(thread.id)!.hit(offset.x,offset.y))?.id;
  }
  // Clicking a highlighted passage opens its thread.
  adapter.doc.addEventListener('click',event=>{
    if (event.defaultPrevented || event.button!==0 || !adapter.doc.getSelection()?.isCollapsed || !(event.target instanceof Element)
      || event.target.closest('a,button,input,textarea,select,[contenteditable]')) return;
    const offset=translate(new DOMRect(event.clientX,event.clientY,0,0),adapter.doc.defaultView!) ?? new DOMRect(event.clientX,event.clientY,0,0);
    for (const thread of open()) if (targets.get(thread.id)!.hit(offset.x,offset.y)) { openThread(thread.id);break; }
  },{signal});
  selectionChanged();drawSoon();

  return {
    receive,
    current:():PageToCard=>active?.type==='thread'?{type:'thread',id:active.id}:{type:'closed'},
    setCovered(value:boolean) {
      if (covered===value) return;
      covered=value;
      drawSoon();
    },
    setUnavailable(value:boolean) {
      if (unavailable===value) return;
      unavailable=value;
      if (value) {active=null;surface.hidden=true;}
      drawSoon();
    },
    dispose() {
      abort.abort();clearTimeout(reindex);cancelAnimationFrame(raf);stopObserving();
      adapter.dispose();host.remove();
      // React may still be rendering the component that disposed the layer.
      queueMicrotask(()=>root.unmount());
    },
  };
}

// Below this width the card becomes a bottom sheet and counts beside passages are hidden. Matches library.css.
const phoneWidth=640;
// The sheet takes at most this share of the space between the top controls and the keyboard.
const sheetShare=.62;
const touch=()=>matchMedia('(pointer:coarse)').matches;
// The top of the on-screen keyboard, or the bottom of the window when it is closed.
function keyboardTop() {
  const viewport=window.visualViewport;
  return viewport ? Math.min(innerHeight,viewport.offsetTop+viewport.height) : innerHeight;
}
// The nearest element that scrolls a passage: a pane, the saved layout's frame, or the window.
function scrollerOf(node:Node):Element|null {
  const doc=node.ownerDocument!,view=doc.defaultView!;
  for (let element=node.nodeType===Node.ELEMENT_NODE?node as Element:node.parentElement;element && element!==doc.documentElement;element=element.parentElement) {
    if (/(auto|scroll)/.test(view.getComputedStyle(element).overflowY) && element.scrollHeight>element.clientHeight+1) return element;
  }
  return doc.scrollingElement;
}

// A range's first and last line boxes and its reading column in top-window coordinates,
// whether or not they are scrolled into view.
function rangePlace(range:Range,view:Window) {
  if (!range.startContainer.isConnected) return null;
  const lines=Array.from(range.getClientRects()).filter(rect=>rect.width>0 && rect.height>0);
  if (!lines.length) return null;
  const {x,y}=frameOffset(view);
  const shift=(rect:DOMRect)=>new DOMRect(rect.x+x,rect.y+y,rect.width,rect.height);
  const column=readingColumn(range);
  return {line:shift(lines[0]),last:shift(lines.at(-1)!),column:shift(column ?? lines[0])};
}

// A saved layout or publisher page: anchors are text ranges, highlights use the CSS Highlight API.
// Reads token values without touching the page's own styles.
export function tokenValues(names:string[]) {
  const probe=document.createElement('div');
  const shadow=probe.attachShadow({mode:'closed'});
  const sheet=new CSSStyleSheet();sheet.replaceSync(tokens);
  shadow.adoptedStyleSheets=[sheet];
  document.documentElement.append(probe);
  const style=getComputedStyle(probe);
  const values=Object.fromEntries(names.map(name=>[name,style.getPropertyValue(name).trim()]));
  probe.remove();
  return values;
}

export function htmlAdapter({root,capture,highlightName}:{
  root:HTMLElement;capture:(range:Range)=>Capture;highlightName:string;
}):PageAdapter {
  const doc=root.ownerDocument,view=doc.defaultView!;
  const draftName=highlightName+'-draft';
  // ::highlight rules must live in the page's own document. Colors come from the tokens.
  const token=tokenValues(['--wc-highlight','--wc-highlight-text','--wc-highlight-line','--wc-highlight-draft','--wc-highlight-draft-text']);
  // A constructed sheet, because page CSPs (ours included) block <style> elements.
  const style=new view.CSSStyleSheet();
  style.replaceSync(`::highlight(${highlightName}){background-color:${token['--wc-highlight']};color:${token['--wc-highlight-text']};`+
    `text-decoration:underline 2px ${token['--wc-highlight-line']};text-underline-offset:3px}`+
    `::highlight(${draftName}){background-color:${token['--wc-highlight-draft']};color:${token['--wc-highlight-draft-text']}}`);
  doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,style];
  return {
    doc,
    contains:node=>root.contains(node),
    capture:range=>capture(range),
    targets(threads) {
      const ranges=htmlThreadRanges(root,threads,'inline');
      const result=new Map<string,Target>();
      for (const [id,range] of ranges) {
        const box=(line:DOMRect|null)=>line && translate(line,view);
        const anchor=threads.find(thread=>thread.id===id)!.anchor;
        result.set(id,{
          range,
          order:anchor.kind==='html'?anchor.start:0,
          place:()=>rangePlace(range,view),
          line:()=>box(visibleLine(range)),
          last:()=>box(visibleLine(range,true)),
          column:()=>{const column=readingColumn(range);return column?translate(column,view):null;},
          reveal:()=>range.startContainer.parentElement?.scrollIntoView({block:'center',inline:'nearest'}),
          hit:(x,y)=>Array.from(range.getClientRects()).some(rect=>{
            const moved=translate(rect,view);
            return !!moved && x>=moved.left && x<moved.right && y>=moved.top && y<moved.bottom;
          }),
        });
      }
      return result;
    },
    paint(threads,targets,draft) {
      const ranges=threads.flatMap(thread=>targets.get(thread.id)?.range ?? []);
      view.CSS.highlights.set(highlightName,new view.Highlight(...ranges));
      if (draft) view.CSS.highlights.set(draftName,new view.Highlight(draft));
      else view.CSS.highlights.delete(draftName);
    },
    observe(changed) {
      const mutations=new MutationObserver(changed);
      mutations.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','open']});
      const size=new view.ResizeObserver(changed);size.observe(doc.documentElement);
      return ()=>{mutations.disconnect();size.disconnect();};
    },
    dispose() {
      view.CSS.highlights.delete(highlightName);view.CSS.highlights.delete(draftName);
      doc.adoptedStyleSheets=doc.adoptedStyleSheets.filter(sheet=>sheet!==style);
    },
  };
}

// A PDF in the pdf.js viewer: anchors are page boxes, highlights are the viewer's markers.
type PdfViewer = {
  captureRange(range:Range):Capture|null;binaryHash():string|undefined;highlight(threads:Thread[]):string[];
};
export function pdfAdapter({pages,viewer,highlightName}:{pages:HTMLElement;viewer:PdfViewer;highlightName:string}):PageAdapter {
  const doc=pages.ownerDocument,view=doc.defaultView!;
  const draftName=highlightName+'-draft';
  const token=tokenValues(['--wc-highlight-draft','--wc-highlight-draft-text']);
  const style=new view.CSSStyleSheet();
  style.replaceSync(`::highlight(${draftName}){background-color:${token['--wc-highlight-draft']};color:${token['--wc-highlight-draft-text']}}`);
  doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,style];
  return {
    doc,
    contains:node=>pages.contains(node),
    capture:range=>viewer.captureRange(range),
    targets(threads) {
      const result=new Map<string,Target>();
      const binaryHash=viewer.binaryHash();
      for (const thread of threads) {
        const anchor=thread.anchor;
        if (anchor.kind!=='pdf' || !binaryHash || anchor.binaryHash!==binaryHash) continue;
        const sheet=pages.querySelector<HTMLElement>(`.sheet[data-page="${anchor.page}"]`);
        if (!sheet) continue;
        const sorted=[...anchor.rects].sort((a,b)=>a.y-b.y || a.x-b.x);
        const boxes=()=>{
          const page=sheet.getBoundingClientRect();
          return sorted.map(rect=>new DOMRect(page.left+rect.x*page.width,page.top+rect.y*page.height,rect.w*page.width,rect.h*page.height));
        };
        const visible=(box:DOMRect|undefined)=>box && box.bottom>0 && box.top<view.innerHeight ? box : null;
        result.set(thread.id,{
          order:anchor.page*10+(sorted[0]?.y ?? 0),
          place:()=>{
            const all=boxes();
            return all.length?{line:all[0],last:all.at(-1)!,column:sheet.getBoundingClientRect()}:null;
          },
          line:()=>visible(boxes()[0]),
          last:()=>visible(boxes().at(-1)),
          column:()=>{
            const page=sheet.getBoundingClientRect();
            return page.bottom>0 && page.top<view.innerHeight ? page : null;
          },
          reveal:()=>sheet.scrollIntoView({block:'center'}),
          hit:(x,y)=>boxes().some(box=>x>=box.left && x<box.right && y>=box.top && y<box.bottom),
        });
      }
      return result;
    },
    paint(threads,targets,draft) {
      viewer.highlight(threads.filter(thread=>targets.has(thread.id)));
      if (draft) view.CSS.highlights.set(draftName,new view.Highlight(draft));
      else view.CSS.highlights.delete(draftName);
    },
    observe(changed) {
      const mutations=new MutationObserver(changed);
      mutations.observe(pages,{childList:true});
      const size=new view.ResizeObserver(changed);size.observe(pages);
      return ()=>{mutations.disconnect();size.disconnect();};
    },
    dispose() {
      view.CSS.highlights.delete(draftName);
      doc.adoptedStyleSheets=doc.adoptedStyleSheets.filter(sheet=>sheet!==style);
    },
  };
}
