import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import { FloatingSurface, IconButton, StatusIndicator, type Status } from './components';
import { CanvasIcon, ChevronIcon, FolderIcon, MoreIcon, SidebarIcon, TextIcon } from './icons';

// Rows in a folder are indented one step per level.
const indent=(depth:number)=>({'--wc-depth':depth} as React.CSSProperties);

// One document in the drawer: type icon, title, and a status that becomes ⋯ on hover.
// A row with onDragStart can be dragged onto a folder.
export function DocumentRow({title,kind,host,icon,current=false,status,menuOpen=false,onOpen,onMenu,id,autoFocus=false,depth=0,onDragStart,onDragEnd,dropFolder}:{
  title:string;kind:'html'|'pdf'|'canvas'|'text';host?:string;icon?:string;current?:boolean;status:Status;menuOpen?:boolean;
  onOpen:()=>void;onMenu:(anchor:HTMLElement)=>void;id?:string;autoFocus?:boolean;depth?:number;
  onDragStart?:(event:React.DragEvent)=>void;onDragEnd?:()=>void;
  // What a drop on this row moves into: the folder holding it ('' for the top level).
  dropFolder?:string;
}) {
  const row=useRef<HTMLDivElement>(null);
  // An icon the browser cannot decode falls back to the site's initial.
  const [broken,setBroken]=useState(false);
  useEffect(()=>setBroken(false),[icon]);
  useEffect(()=>{if (autoFocus) row.current?.querySelector<HTMLElement>('.wc-doc-open')?.focus({preventScroll:true});},[autoFocus]);
  const initial=(host?.replace(/^www\./,'')[0] ?? title.trim()[0] ?? '?').toUpperCase();
  return <div ref={row} className={'wc-doc-row'+(current?' wc-doc-row-current':'')+(status==='reply'?' wc-doc-row-unread':'')}
    data-menu-open={menuOpen || undefined} data-drop-folder={dropFolder} style={indent(depth)}
    draggable={!!onDragStart || undefined} onDragStart={onDragStart} onDragEnd={onDragEnd}
    onContextMenu={event=>{event.preventDefault();onMenu(row.current!);}}
    onKeyDown={event=>{
      if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) {event.preventDefault();onMenu(row.current!);}
    }}>
    <button type="button" id={id} className="wc-doc-open" aria-current={current?'page':undefined} onClick={onOpen} title={title}>
      {kind==='canvas'
        ? <span className="wc-type-icon wc-type-icon-canvas" aria-hidden="true"><CanvasIcon size="sm"/></span>
        : kind==='text'
        ? <span className="wc-type-icon wc-type-icon-text" aria-hidden="true"><TextIcon size="sm"/></span>
        : icon && kind!=='pdf' && !broken
        ? <img className="wc-type-icon wc-site-icon" src={icon} alt="" onError={()=>setBroken(true)}/>
        : <span className={'wc-type-icon'+(kind==='pdf'?' wc-type-icon-pdf':'')} aria-hidden="true">{kind==='pdf'?'PDF':initial}</span>}
      <span className="wc-doc-title">{title}</span>
    </button>
    <span className="wc-doc-status"><StatusIndicator state={status}/></span>
    <IconButton className="wc-doc-more" label={'More actions for '+title} aria-haspopup="menu" aria-expanded={menuOpen}
      onClick={()=>onMenu(row.current!)}><MoreIcon size="lg"/></IconButton>
  </div>;
}

// A folder in the drawer: chevron, folder icon and name. A closed folder shows the most urgent
// status of what is inside it. dropTarget highlights it while a row is dragged over it.
export function FolderRow({name,open,status='none',depth=0,menuOpen=false,dropTarget=false,id,autoFocus=false,
  onToggle,onMenu,onDragStart,onDragEnd,dropFolder}:{
  name:string;open:boolean;status?:Status;depth?:number;menuOpen?:boolean;dropTarget?:boolean;id?:string;autoFocus?:boolean;
  onToggle:()=>void;onMenu:(anchor:HTMLElement)=>void;onDragStart?:(event:React.DragEvent)=>void;onDragEnd?:()=>void;
  // What a drop on this row moves into: this folder's id.
  dropFolder?:string;
}) {
  const row=useRef<HTMLDivElement>(null);
  useEffect(()=>{if (autoFocus) row.current?.querySelector<HTMLElement>('.wc-doc-open')?.focus({preventScroll:true});},[autoFocus]);
  return <div ref={row} className={'wc-doc-row wc-folder-row'+(status==='reply' && !open?' wc-doc-row-unread':'')}
    data-menu-open={menuOpen || undefined} data-drop={dropTarget || undefined} data-drop-folder={dropFolder} style={indent(depth)}
    draggable={!!onDragStart || undefined} onDragStart={onDragStart} onDragEnd={onDragEnd}
    onContextMenu={event=>{event.preventDefault();onMenu(row.current!);}}
    onKeyDown={event=>{
      if (event.key==='ContextMenu' || (event.shiftKey && event.key==='F10')) {event.preventDefault();onMenu(row.current!);}
      else if ((event.key==='ArrowRight' && !open) || (event.key==='ArrowLeft' && open)) {event.preventDefault();onToggle();}
    }}>
    <button type="button" id={id} className="wc-doc-open" aria-expanded={open} onClick={onToggle} title={name}>
      <span className="wc-folder-chevron" data-open={open || undefined}><ChevronIcon size="sm"/></span>
      <span className="wc-type-icon wc-folder-icon" aria-hidden="true"><FolderIcon/></span>
      <span className="wc-doc-title">{name}</span>
    </button>
    <span className="wc-doc-status">{!open && <StatusIndicator state={status}/>}</span>
    <IconButton className="wc-doc-more" label={'More actions for folder '+name} aria-haspopup="menu" aria-expanded={menuOpen}
      onClick={()=>onMenu(row.current!)}><MoreIcon size="lg"/></IconButton>
  </div>;
}

// A labeled button in the top left that opens a floating drawer on hover, click or focus. The
// drawer overlays the page and closes when the pointer leaves, unless a menu or field inside it
// is open. The button's status shows activity in documents other than the open one.
export function HoverDrawer({label,button='My Pages',status='none',children,footer,keepOpen=false,open:forced,onOpenChange}:{
  label:string;button?:string;status?:Status;children:ReactNode;footer?:ReactNode;keepOpen?:boolean;open?:boolean;
  onOpenChange?:(open:boolean)=>void;
}) {
  const [shown,setShown]=useState(false);
  const open=forced ?? shown;
  const nav=useRef<HTMLElement>(null);
  const keep=useRef(keepOpen);
  keep.current=keepOpen;
  const byKeyboard=useRef(false);
  const returning=useRef(false);
  // Starting a drag fires pointerleave in some browsers. The drawer stays open until the drop.
  const dragging=useRef(false);
  useEffect(()=>{
    if (open && byKeyboard.current) nav.current?.querySelector<HTMLElement>('[aria-current="page"],button')?.focus();
    byKeyboard.current=false;
  },[open]);
  // A menu or field kept the drawer open while the pointer left. Close once it is done.
  useEffect(()=>{
    if (keepOpen || forced!==undefined || !shown) return;
    const node=nav.current;
    if (node && !node.matches(':hover') && !node.contains(document.activeElement)) change(false);
  },[keepOpen]);
  function change(next:boolean) {
    setShown(next);
    onOpenChange?.(next);
  }
  useEffect(()=>{
    if (!open) return;
    const escape=(event:KeyboardEvent)=>{
      if (event.key==='Escape' && !keep.current) {
        returning.current=true;change(false);
        requestAnimationFrame(()=>document.getElementById('wc-drawer-tab')?.focus());
      }
    };
    // A tap or click outside closes it too, which is how touch screens dismiss it.
    const outside=(event:PointerEvent)=>{
      if (keep.current || forced!==undefined || nav.current?.contains(event.target as Node)) return;
      change(false);
    };
    // Tapping into a framed page moves focus out of this window.
    const away=()=>{if (!keep.current && forced===undefined) change(false);};
    document.addEventListener('keydown',escape);
    document.addEventListener('pointerdown',outside,true);
    window.addEventListener('blur',away);
    return ()=>{
      document.removeEventListener('keydown',escape);document.removeEventListener('pointerdown',outside,true);
      window.removeEventListener('blur',away);
    };
  },[open]);
  return <>
    {!open && <button type="button" id="wc-drawer-tab" className="wc-drawer-tab" title={'Show '+label.toLowerCase()}
      aria-expanded="false" onPointerEnter={event=>{if (event.pointerType==='mouse') change(true);}} onFocus={event=>{
        if (returning.current) {returning.current=false;return;}
        byKeyboard.current=event.currentTarget.matches(':focus-visible');change(true);
      }} onClick={()=>change(true)}>
      <SidebarIcon/><span className="wc-drawer-tab-label">{button}</span><StatusIndicator state={status}/>
    </button>}
    {open && <FloatingSurface as="nav" ref={nav} className="wc-drawer" aria-label={label}
      onPointerLeave={event=>{if (event.pointerType==='mouse' && !keep.current && !dragging.current) change(false);}}
      onDragStart={()=>{dragging.current=true;}} onDragEnd={()=>{dragging.current=false;}}
      onBlur={event=>{
        if (!keep.current && !event.currentTarget.contains(event.relatedTarget as Node) && event.relatedTarget) change(false);
      }}>
      <div className="wc-drawer-list">{children}</div>
      {footer && <div className="wc-drawer-footer">{footer}</div>}
    </FloatingSurface>}
  </>;
}
