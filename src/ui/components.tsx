import React, { forwardRef, useEffect, useRef, type ReactNode } from 'react';
import { agentInfo } from './agents';
import { ArrowUpIcon, CloseIcon, SparkleIcon } from './icons';

const cx=(...names:(string|false|null|undefined)[])=>names.filter(Boolean).join(' ');

// Card, drawer and menu shell.
export const FloatingSurface=forwardRef<HTMLElement,{as?:'section'|'nav'|'div';className?:string;children:ReactNode}
  & Omit<React.HTMLAttributes<HTMLElement>,'className'|'children'>>(function FloatingSurface({as='div',className,children,...rest},ref) {
  const Tag=as as 'div';
  return <Tag ref={ref as React.Ref<HTMLDivElement>} className={cx('wc-surface',className)} {...rest}>{children}</Tag>;
});

// Resolve, Live page, Share and the threads pill.
export function PillButton({icon,children,variant='outline',className,...rest}:{
  icon?:ReactNode;variant?:'outline'|'ghost'|'filled';
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={cx('wc-pill','wc-pill-'+variant,className)} {...rest}>{icon}{children}</button>;
}
export function PillLink({icon,children,className,...rest}:{icon?:ReactNode} & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a className={cx('wc-pill','wc-pill-ghost',className)} target="_blank" rel="noopener noreferrer" {...rest}>{children}{icon}</a>;
}
// A floating group of pills, such as Live page and Share.
export function PillGroup({children,className,label}:{children:ReactNode;className?:string;label:string}) {
  return <div role="group" aria-label={label} className={cx('wc-pill-group',className)}>{children}</div>;
}

// ⋯, × and the send arrow. Always give a label.
export const IconButton=forwardRef<HTMLButtonElement,{label:string;variant?:'ghost'|'ink'|'quiet';size?:'sm'|'md'}
  & React.ButtonHTMLAttributes<HTMLButtonElement>>(function IconButton({label,variant='ghost',size='md',className,children,...rest},ref) {
  return <button ref={ref} type="button" aria-label={label} title={rest.title ?? label}
    className={cx('wc-icon-button','wc-icon-button-'+variant,'wc-icon-button-'+size,className)} {...rest}>{children}</button>;
});

export type Status='incomplete'|'saving'|'reply'|'responding'|'none';
export const statusLabels:Record<Status,string>={
  incomplete:'Import incomplete',saving:'Saving',reply:'New AI reply',
  responding:'AI is responding',none:'',
};
// The drawer's per-document state. No numbers: color and motion carry it.
export function StatusIndicator({state}:{state:Status}) {
  if (state==='none') return null;
  const label=statusLabels[state];
  const spinner=state==='saving' || state==='responding';
  return <span className={'wc-status wc-status-'+state} title={label} role="img" aria-label={label}>
    {spinner ? <svg className="wc-spinner" viewBox="0 0 24 24" aria-hidden="true" fill="none" strokeWidth="3" strokeLinecap="round">
      <path className="wc-spinner-head" d="M12 3a9 9 0 1 1-9 9"/>
    </svg> : <span className="wc-dot"/>}
  </span>;
}

// A person's initial, or an assistant's mark (sparkle when the assistant is unknown).
export function Avatar({name,agent,ghost=false}:{name?:string;agent?:string|null;ghost?:boolean}) {
  if (ghost) return <span className="wc-avatar wc-avatar-ghost" aria-hidden="true"><SparkleIcon size="sm"/></span>;
  if (agent!==undefined) {
    const info=agentInfo(agent);
    return <span className={'wc-avatar '+info.className} title={info.label} aria-hidden="true">{info.mark()}</span>;
  }
  return <span className="wc-avatar" aria-hidden="true">{(name?.trim()[0] ?? '?').toUpperCase()}</span>;
}

// One message: a 28px name row with an optional trailing action, then the body,
// which starts at the avatar's left edge.
export function MessageRow({name,agent,time,action,children}:{
  name:string;agent?:string|null;time?:string;action?:ReactNode;children:ReactNode;
}) {
  return <div className="wc-message">
    <div className="wc-name-row">
      <Avatar name={name} agent={agent}/>
      <span className="wc-name">{name}</span>
      {time && <time className="wc-time">{time}</time>}
      {action && <span className="wc-name-action">{action}</span>}
    </div>
    <div className="wc-message-body">{children}</div>
  </div>;
}

// "AI will reply here next time", with × to skip, or the quiet restore link.
export function GhostReply({requested,onToggle,disabled}:{requested:boolean;onToggle:()=>void;disabled?:boolean}) {
  if (!requested) return <button type="button" className="wc-ghost-restore" onClick={onToggle} disabled={disabled}>
    <SparkleIcon size="sm"/>Ask AI to reply
  </button>;
  return <div className="wc-ghost">
    <Avatar ghost/>
    <span className="wc-ghost-text">AI will reply here next time</span>
    <IconButton label="Skip AI reply" variant="quiet" size="sm" onClick={onToggle} disabled={disabled}><CloseIcon size="sm"/></IconButton>
  </div>;
}

// The comment, reply and import fields: one line, Enter submits.
export function InlineInput({label,value,onChange,onSubmit,onCancel,placeholder,busy,autoFocus,send=false,emphasis=false,
  type='text',children,maxLength=12000}:{
  label:string;value:string;onChange:(value:string)=>void;onSubmit:()=>void;onCancel?:()=>void;placeholder?:string;
  busy?:boolean;autoFocus?:boolean;send?:boolean;emphasis?:boolean;type?:'text'|'url';children?:ReactNode;maxLength?:number;
}) {
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{if (autoFocus) input.current?.focus({preventScroll:true});},[autoFocus]);
  return <form className={cx('wc-input',emphasis && 'wc-input-emphasis')} onSubmit={event=>{
    event.preventDefault();
    if (!busy && value.trim()) onSubmit();
  }}>
    <input ref={input} aria-label={label} placeholder={placeholder} value={value} type={type} maxLength={maxLength}
      autoComplete="off" required={type==='url'} disabled={busy && !send}
      onChange={event=>onChange(event.target.value)}
      onKeyDown={event=>{if (event.key==='Escape' && onCancel) {event.preventDefault();event.stopPropagation();onCancel();}}}/>
    {send && <IconButton label={label==='Reply'?'Send reply':'Post comment'} variant="ink" type="submit" disabled={busy || !value.trim()}>
      <ArrowUpIcon size="sm"/>
    </IconButton>}
    {children}
  </form>;
}

export function Menu({label,header,children,className,style}:{label:string;header?:ReactNode;children:ReactNode;className?:string;style?:React.CSSProperties}) {
  const menu=useRef<HTMLDivElement>(null);
  useEffect(()=>{menu.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({preventScroll:true});},[]);
  function keys(event:React.KeyboardEvent) {
    const items=[...menu.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at=items.indexOf(document.activeElement as HTMLElement);
    if (event.key==='ArrowDown' || event.key==='ArrowUp') {
      event.preventDefault();
      items[(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
    }
  }
  return <FloatingSurface as="div" ref={menu as React.Ref<HTMLElement>} role="menu" aria-label={label}
    className={cx('wc-menu',className)} style={style} onKeyDown={keys}>
    {header && <div className="wc-menu-header">{header}</div>}
    {children}
  </FloatingSurface>;
}
export function MenuItem({icon,children,detail,danger=false,className,...rest}:{icon?:ReactNode;detail?:string;danger?:boolean}
  & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" role="menuitem" className={cx('wc-menu-item',danger && 'wc-menu-item-danger',detail && 'wc-menu-item-two',className)} {...rest}>
    {icon}<span className="wc-menu-item-text">{children}{detail && <small>{detail}</small>}</span>
  </button>;
}
export const MenuDivider=()=><div className="wc-menu-divider" role="separator"/>;

// The floating "Comment" bar shown over a text selection.
export function SelectionBar({onComment,style,docked=false}:{onComment:()=>void;style?:React.CSSProperties;docked?:boolean}) {
  return <div className={cx('wc-selection-bar',docked && 'wc-selection-bar-docked')} style={style}>
    <button type="button" onMouseDown={event=>event.preventDefault()} onClick={onComment}>Comment<kbd>C</kbd></button>
  </div>;
}

// The pill beside a passage that opens its thread.
export function ThreadMarker({count,label,style,onOpen}:{count:number;label:string;style?:React.CSSProperties;onOpen:()=>void}) {
  return <button type="button" className="wc-marker" aria-label={label} style={style} onClick={onOpen}>
    <svg className="wc-icon wc-icon-sm" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round"><path d="M4 5h16v11H9l-5 4z"/></svg>
    {count}
  </button>;
}

// Switches what fills the screen, such as the saved page and its summary.
export function ViewTabs<T extends string>({label,value,options,onChange,className}:{
  label:string;value:T;options:{value:T;label:string;icon?:ReactNode}[];onChange:(value:T)=>void;className?:string;
}) {
  return <div role="tablist" aria-label={label} className={cx('wc-pill-group','wc-tabs',className)}
    onKeyDown={event=>{
      if (event.key!=='ArrowLeft' && event.key!=='ArrowRight') return;
      const at=options.findIndex(option=>option.value===value);
      const next=options[(at+(event.key==='ArrowRight'?1:-1)+options.length)%options.length];
      onChange(next.value);
      requestAnimationFrame(()=>(event.currentTarget.querySelector('[aria-selected="true"]') as HTMLElement|null)?.focus());
    }}>
    {options.map(option=><button key={option.value} type="button" role="tab" className="wc-tab"
      aria-selected={option.value===value} tabIndex={option.value===value?0:-1} onClick={()=>onChange(option.value)}>
      {option.icon}{option.label}
    </button>)}
  </div>;
}

// The main area while a page imports or opens, and when an import failed. An import says it keeps
// going in the background, since the person can open another page meanwhile.
export function PagePlaceholder({state,title,host,message,action}:{
  state:'importing'|'opening'|'failed';title:string;host?:string;message?:string;action?:ReactNode;
}) {
  if (state==='opening') return <p className="wc-placeholder wc-placeholder-opening" role="status">
    <StatusIndicator state="saving"/><span>Opening <span className="wc-placeholder-name">{title}</span>…</span>
  </p>;
  const failed=state==='failed';
  return <FloatingSurface className={'wc-placeholder wc-placeholder-'+state} role={failed?'alert':'status'}>
    <p className="wc-placeholder-state">{failed
      ? <><span className="wc-status wc-status-incomplete" aria-hidden="true"><span className="wc-dot"/></span>Import failed</>
      : <><StatusIndicator state="saving"/>Importing</>}</p>
    <p className="wc-placeholder-title">{title}</p>
    {host && host!==title && <p className="wc-placeholder-host">{host}</p>}
    <p className="wc-placeholder-note">{message ?? 'It opens here when it’s ready. You can read other pages meanwhile.'}</p>
    {action}
  </FloatingSurface>;
}
