import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { maxMarkdownChars, type ArticleArchive } from '../shared/article-archive';
import { escapeArticleText } from '../shared/article-text';
import { prepareArchive } from './archive-storage';
import type { Snapshot } from './library-data';
import { textTitle } from './text-source';
import { PillButton, ViewTabs } from './ui';

// A text document is Markdown rendered into a saved layout, so it opens, takes comments and
// goes to an AI assistant exactly like an imported page. The layout keeps the Markdown for editing.

// The reading style of a text document. The editor preview and the saved layout share it,
// so what a person sees while writing is what they comment on. Everything sits under .md.
export const textDocumentCss=`
.md { box-sizing:border-box; max-width:720px; margin:0 auto; padding:72px 24px 120px; color:#2a2a30;
  font:17px/1.7 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; overflow-wrap:anywhere; }
.md > :first-child { margin-top:0; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { color:#1b1b1f; line-height:1.25; margin:1.6em 0 .6em; font-weight:650; letter-spacing:-.01em; }
.md h1 { font-size:2em; letter-spacing:-.02em; }
.md h2 { font-size:1.45em; padding-bottom:.25em; border-bottom:1px solid #ececef; }
.md h3 { font-size:1.2em; }
.md h4, .md h5, .md h6 { font-size:1em; }
.md p, .md ul, .md ol, .md blockquote, .md pre, .md table { margin:0 0 1em; }
.md ul, .md ol { padding-left:1.5em; }
.md li { margin:.25em 0; }
.md li > ul, .md li > ol { margin:.25em 0; }
.md li:has(> .md-check) { list-style:none; margin-left:-1.4em; }
.md .md-check { display:inline-block; box-sizing:border-box; width:.9em; height:.9em; margin:0 .55em 0 0; vertical-align:-.1em;
  border:1.5px solid #c4c4cc; border-radius:3px; }
.md .md-check-on { border-color:#2f7a4f; background:#2f7a4f url("data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>')}") center/100% no-repeat; }
.md a { color:#5b5bd6; text-decoration:underline; text-underline-offset:2px; }
.md strong { color:#1b1b1f; font-weight:650; }
.md blockquote { padding:.1em 1em; border-left:3px solid #e2e2e6; color:#55555c; }
.md code { padding:.15em .35em; border-radius:5px; background:#f4f4f6; font:.88em/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.md pre { padding:14px 16px; overflow:auto; border-radius:9px; background:#f6f6f8; border:1px solid #ececef; }
.md pre code { padding:0; background:none; font-size:.85em; white-space:pre; }
.md hr { height:1px; margin:2em 0; border:0; background:#e2e2e6; }
.md table { display:block; max-width:100%; overflow:auto; border-collapse:collapse; font-size:.94em; }
.md th, .md td { padding:6px 12px; border:1px solid #e2e2e6; text-align:left; vertical-align:top; }
.md th { background:#f6f6f8; font-weight:600; }
.md img { max-width:100%; height:auto; }
.md .md-image { display:inline-block; padding:.1em .5em; border-radius:5px; background:#f4f4f6; color:#6e6e76; font-size:.9em; }
.md math[display=block] { display:block; margin:1em 0; overflow-x:auto; }
`;

// Images: a saved layout keeps only embedded data, so a linked image shows its description.
// Math renders as MathML, which browsers draw without KaTeX's fonts and styles.
export function MarkdownBody({markdown}:{markdown:string}) {
  return <Markdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[[rehypeKatex,{output:'mathml',throwOnError:false}]]}
    components={{
      img:({alt})=><span className="md-image">{alt ? 'Image: '+alt : 'Image'}</span>,
      a:({href,children})=><a href={href}>{children}</a>,
      // Saved layouts drop form controls, so a task's box is drawn instead.
      input:({checked})=><span className={'md-check'+(checked?' md-check-on':'')}/>,
    }}>{markdown}</Markdown>;
}

export function renderMarkdown(markdown:string) {
  const host=document.createElement('div');
  const root=createRoot(host);
  flushSync(()=>root.render(<MarkdownBody markdown={markdown}/>));
  const html=host.innerHTML;
  root.unmount();
  return html;
}

export function textArchive(title:string,markdown:string):ArticleArchive {
  const body=renderMarkdown(markdown);
  const html='<!doctype html><html lang="en"><head><title>'+escapeArticleText(title)+'</title><style>'+textDocumentCss+
    'html,body{margin:0;background:#fff}</style></head><body><main class="md">'+body+'</main></body></html>';
  return {version:1,html,missingAssets:0,markdown};
}

// A snapshot ready for the library's import path: the view opens it, captures its text and saves it.
export async function textSnapshot(db:SupabaseClient,owner:string,{source,title,markdown}:{source:string;title:string;markdown:string}):Promise<Snapshot> {
  if (markdown.length>maxMarkdownChars) throw Error('This text is too long to save (500,000 characters).');
  return {kind:'html',source,title,html:'',complete:true,note:'',
    archive:await prepareArchive(textArchive(title,markdown),db,owner)};
}

export type TextDraft={key:string;source:string;title:string;markdown:string;entryId?:string};

// Write or paste Markdown on the left and see the page on the right. On a phone, tabs switch between them.
export default function TextEditor({draft,phone,busy,onSave,onCancel,onDirty}:{
  draft:TextDraft;phone:boolean;busy:boolean;onDirty?:(dirty:boolean)=>void;
  onSave:(title:string,markdown:string)=>void;onCancel:()=>void;
}) {
  const [title,setTitle]=useState(draft.title);
  const [markdown,setMarkdown]=useState(draft.markdown);
  const [tab,setTab]=useState<'write'|'preview'>('write');
  // The title follows the first heading until the person types their own.
  const [ownTitle,setOwnTitle]=useState(!!draft.entryId);
  const source=useRef<HTMLTextAreaElement>(null);
  const dirty=title!==draft.title || markdown!==draft.markdown;
  const empty=!markdown.trim();
  const [preview,setPreview]=useState(markdown);
  // Typing stays quick in long documents: the preview catches up after a short pause.
  useEffect(()=>{const timer=setTimeout(()=>setPreview(markdown),120);return ()=>clearTimeout(timer);},[markdown]);
  useEffect(()=>{if (!draft.entryId) source.current?.focus();},[draft.entryId]);
  useEffect(()=>{onDirty?.(dirty);},[dirty,onDirty]);
  useEffect(()=>{
    if (!dirty) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();};
    addEventListener('beforeunload',warn);
    return ()=>removeEventListener('beforeunload',warn);
  },[dirty]);
  const shownTitle=ownTitle ? title : (markdown.trim() ? textTitle(markdown) : '');
  function save() {
    if (empty || busy) return;
    onSave(shownTitle.trim() || textTitle(markdown),markdown);
  }
  const body=useMemo(()=><MarkdownBody markdown={preview}/>,[preview]);
  const showSource=!phone || tab==='write',showPreview=!phone || tab==='preview';
  return <section className="app-text" aria-label={draft.entryId?'Edit text':'New text'}
    onKeyDown={event=>{
      if ((event.metaKey || event.ctrlKey) && (event.key==='Enter' || event.key==='s')) {event.preventDefault();save();}
    }}>
    <header className="app-text-bar">
      <input className="app-text-title" aria-label="Title" placeholder="Untitled text" value={shownTitle} maxLength={300}
        onChange={event=>{setOwnTitle(true);setTitle(event.target.value);}}/>
      {phone && <ViewTabs label="Editor view" className="app-text-tabs" value={tab} onChange={setTab}
        options={[{value:'write',label:'Write'},{value:'preview',label:'Preview'}]}/>}
      <div className="app-text-buttons">
        <PillButton variant="ghost" onClick={onCancel} disabled={busy}>Cancel</PillButton>
        <PillButton variant="filled" onClick={save} disabled={empty || busy} title="Save, then select any passage to comment (⌘↵)">
          {busy ? 'Saving…' : draft.entryId ? 'Save changes' : 'Save'}</PillButton>
      </div>
    </header>
    <div className="app-text-panes" data-single={phone || undefined}>
      {showSource && <textarea ref={source} className="app-text-source" aria-label="Markdown" spellCheck
        placeholder={'Write or paste text here. Markdown works: # headings, **bold**, lists, tables, `code` and links.\n\nPaste an answer from ChatGPT, Claude or Gemini to read it closely and comment on it.'}
        value={markdown} maxLength={maxMarkdownChars} onChange={event=>setMarkdown(event.target.value)}/>}
      {showPreview && <div className="app-text-preview" aria-label="Preview">
        <style>{textDocumentCss}</style>
        {preview.trim() ? <div className="md">{body}</div> : <p className="app-text-placeholder">The page preview appears here.</p>}
      </div>}
    </div>
  </section>;
}
