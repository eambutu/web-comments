import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { defaultSummaryPrompt } from '../shared/summary-prompt';
import { errorText } from './client';
import { htmlAdapter } from './comment-layer';
import type { CommentStore } from './comment-store';
import { htmlDocument } from './html-document';
import { shortTime } from './inline-conversation';
import type { Capture } from './model';
import { PageComments } from './page-comments';
import { loadSummary, requestSummary, saveSummaryPrompt, summaryComments, type SummaryState } from './summary-data';
import { Avatar, ExternalIcon, LinkIcon, PillButton, RefreshIcon, SparkleIcon, agentInfo } from './ui';

const summaryHighlight='web-comments-summary';

// The Summary tab: what the assistant wrote first when the page link was shared with it,
// with the same select-and-comment threads as the page. The prompt editor stays folded away.
export function SummaryView({db,owner,page,title,source,shareLink,comments,onCopy,onError,topInset}:{
  db:SupabaseClient;owner:string;page:string;title:string;source:string;shareLink:string;comments:CommentStore;
  onCopy:(text:string)=>void;onError:(message:string)=>void;topInset?:()=>number;
}) {
  const [state,setState]=useState<SummaryState|null>(null);
  const [editing,setEditing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  const refresh=useCallback(async()=>{
    try {setState(await loadSummary(db,owner,page));} catch (error) {onError(errorText(error));}
  },[db,owner,page]);
  useEffect(()=>{
    void refresh();
    return comments.subscribe?.(()=>void refresh());
  },[refresh,comments]);

  async function act(task:()=>Promise<void>,done:string) {
    setBusy(true);setNote('');
    try {await task();await refresh();setNote(done);} catch (error) {onError(errorText(error));} finally {setBusy(false);}
  }
  const current=state?.current ?? null;
  const store=useMemo(()=>current?summaryComments(db,comments,current):null,[db,comments,current?.id]);

  const editor=editing && state && <PromptEditor initial={state.customPrompt ?? defaultSummaryPrompt} custom={!!state.customPrompt} busy={busy}
    onCancel={()=>setEditing(false)}
    onSave={prompt=>void act(async()=>{
      await saveSummaryPrompt(db,prompt.trim()===defaultSummaryPrompt?'':prompt);
      if (current) await requestSummary(db,page);
      setEditing(false);
    },current?'Saved. Share the link again for a summary with this prompt.':'Saved. Your next summary uses this prompt.')}/>;
  const promptToggle=!editing && <button type="button" className="app-summary-prompt-toggle" onClick={()=>{setEditing(true);setNote('');}}>
    {state?.customPrompt?'Edit summary prompt (custom)':'Edit summary prompt'}
  </button>;

  return <section className="app-summary" aria-label={'Summary of '+title}>
    {!state ? <p className="app-summary-loading" role="status">Loading summary…</p>
      : !current ? <div className="app-summary-empty wc-surface">
        <span className="app-summary-mark" aria-hidden="true"><SparkleIcon/></span>
        <h1>No summary yet</h1>
        <p>Share this page’s link with your AI assistant. It reads the page and writes a summary here first, then replies to your comments.</p>
        <div className="app-summary-actions">
          <PillButton variant="filled" icon={<LinkIcon size="sm"/>} onClick={()=>onCopy(shareLink)}>Copy link for your AI</PillButton>
          {promptToggle}
        </div>
        {editor}
        {note && <p className="app-summary-note" role="status">{note}</p>}
      </div>
      : <article className="app-summary-column">
        <p className="app-summary-eyebrow">Summary</p>
        <h1 className="app-summary-title">{title}</h1>
        <div className="app-summary-byline">
          <Avatar agent={current.agent}/>
          <span>{current.agent ? agentInfo(current.agent).label : 'AI'}</span>
          <time dateTime={current.created_at} title={new Date(current.created_at).toLocaleString()}>{shortTime(current.created_at)}</time>
          {current.chat_url && <a href={current.chat_url} target="_blank" rel="noopener noreferrer">Open chat<ExternalIcon size="sm"/></a>}
        </div>
        <SummaryBody key={current.id} body={current.body} source={source} title={title} store={store!} topInset={topInset}/>
        <footer className="app-summary-footer">
          {state.requested
            ? <p className="app-summary-note">New summary requested. Share the link with your AI assistant to write it.
              <button type="button" className="app-summary-link" onClick={()=>onCopy(shareLink)}>Copy link</button></p>
            : <PillButton icon={<RefreshIcon size="sm"/>} disabled={busy}
              onClick={()=>void act(()=>requestSummary(db,page),'')}>Ask for a new summary</PillButton>}
          {promptToggle}
        </footer>
        {editor}
        {note && <p className="app-summary-note" role="status">{note}</p>}
      </article>}
  </section>;
}

// The summary text, with highlights and threads like the saved page.
function SummaryBody({body,source,title,store,topInset}:{body:string;source:string;title:string;store:CommentStore;topInset?:()=>number}) {
  const [root,setRoot]=useState<HTMLDivElement|null>(null);
  const ref=useCallback((node:HTMLDivElement|null)=>setRoot(node),[]);
  const adapter=useCallback(()=>{
    const doc=htmlDocument(root!,()=>({url:source,title}));
    const base=htmlAdapter({root:root!,capture:range=>doc.capture(range),highlightName:summaryHighlight});
    return {...base,dispose(){base.dispose();doc.dispose();}};
  },[root,source,title]);
  // The summary is its own text: anchors are offsets in what is shown.
  const prepare=useCallback(async(capture:Capture)=>capture,[]);
  return <>
    <div ref={ref} className="app-summary-body markdown">
      <Markdown remarkPlugins={[remarkGfm]} components={{
        img:({alt})=><span>{alt}</span>,
        a:({href,children})=><a href={href} target="_blank" rel="noreferrer">{children}</a>,
      }}>{body}</Markdown>
    </div>
    {root && <PageComments adapter={adapter} store={store} source={source} prepare={prepare} alwaysShowPill topInset={topInset}/>}
  </>;
}

function PromptEditor({initial,custom,busy,onSave,onCancel}:{
  initial:string;custom:boolean;busy:boolean;onSave:(prompt:string)=>void;onCancel:()=>void;
}) {
  const [value,setValue]=useState(initial);
  return <form className="app-summary-editor" onSubmit={event=>{event.preventDefault();if (value.trim()) onSave(value);}}>
    <label htmlFor="summary-prompt">Summary prompt</label>
    <p>Your AI assistant follows this when it writes a page summary. It applies to all your pages.</p>
    <textarea id="summary-prompt" value={value} maxLength={4000} rows={4} autoFocus onChange={event=>setValue(event.target.value)}
      onKeyDown={event=>{if (event.key==='Escape') {event.preventDefault();onCancel();}}}/>
    <div className="app-summary-editor-actions">
      {(custom || value.trim()!==defaultSummaryPrompt) &&
        <button type="button" className="app-summary-link" onClick={()=>setValue(defaultSummaryPrompt)}>Reset to default</button>}
      <PillButton variant="ghost" onClick={onCancel}>Cancel</PillButton>
      <PillButton variant="filled" type="submit" disabled={busy || !value.trim()}>Save</PillButton>
    </div>
  </form>;
}
