import React, { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from './client';
import type { CommentStore } from './comment-store';
import { CommentBody } from './document-panel';
import type { CardToPage, PageToCard } from './inline-protocol';
import { aiRequest, type Capture, type Message, type Thread } from './model';
import { ThreadCard, ThreadList, type CardMessage, type ThreadListItem } from './ui';

export type CardView=Extract<PageToCard,{type:'closed'|'draft'|'thread'|'list'}>;
export type SendToPage=(message:CardToPage)=>void;

export function shortTime(value?:string,now=Date.now()) {
  if (!value) return '';
  const time=new Date(value).getTime(),minutes=Math.floor((now-time)/60000);
  if (minutes<1) return 'now';
  if (minutes<60) return minutes+'m';
  if (minutes<60*24) return Math.floor(minutes/60)+'h';
  return new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric'});
}

// The list's rows: threads with an unread AI reply first, then the rest, each group in page order.
export function listItems({threads,messages}:{threads:Thread[];messages:Message[]},order:string[]):ThreadListItem[] {
  const items=order.flatMap(id=>{
    const thread=threads.find(item=>item.id===id && !item.resolved);
    const own=messages.filter(message=>message.thread_id===id);
    if (!thread || !own.length) return [];
    const seen=thread.seen_at?new Date(thread.seen_at).getTime():-Infinity;
    const unread=own.filter(message=>message.role==='assistant' && new Date(message.created_at ?? 0).getTime()>seen).at(-1);
    const first=own[0];
    const item:ThreadListItem={id,quote:thread.anchor.exact.replace(/\s+/g,' ').trim(),name:'You',body:first.body.replace(/\s+/g,' ').trim(),
      replies:own.length-1,time:shortTime(own.at(-1)!.created_at)};
    if (unread) item.unreadAgent=unread.agent ?? null;
    return [item];
  });
  return [...items.filter(item=>item.unreadAgent!==undefined),...items.filter(item=>item.unreadAgent===undefined)];
}

// The thread card bound to a comment store. The page layer decides where it sits.
export function Conversation({store,source,view,missing,send,setView,resolveRequests=0,prepare}:{
  store:CommentStore;source:string;view:CardView;missing:string[];send:SendToPage;setView:(view:CardView)=>void;
  resolveRequests?:number;
  // Lets a saved document map the selection onto its pinned text before posting.
  prepare?:(capture:Capture)=>Promise<Capture>;
}) {
  const [records,setRecords]=useState<{threads:Thread[];messages:Message[]}>({threads:[],messages:[]});
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [draft,setDraft]=useState('');
  const [reply,setReply]=useState('');
  const ids=useRef({draft:crypto.randomUUID(),reply:crypto.randomUUID()});
  const refresh=useRef<()=>Promise<typeof records|undefined>>(async()=>undefined);
  useEffect(()=>{
    let live=true,revision=0,last='';
    async function read() {
      const current=++revision;
      try {
        const next=await store.read(source);
        if (!live || current!==revision) return;
        setRecords(next);
        const counts:Record<string,number>={};
        for (const message of next.messages) counts[message.thread_id]=(counts[message.thread_id] ?? 0)+1;
        const summary=JSON.stringify([next.threads,counts]);
        if (summary!==last) { last=summary;send({type:'threads',threads:next.threads,counts}); }
        return next;
      } catch (reason) {if (live && current===revision) setError(errorText(reason));}
    }
    refresh.current=read;
    const unsubscribe=store.subscribe?.(()=>void read());
    void read();
    return ()=>{live=false;unsubscribe?.();send({type:'threads',threads:[],counts:{}});};
  },[source,store,send]);
  useEffect(()=>{setError('');setReply('');setDraft('');},[view.type,view.type==='thread'?view.id:'']);
  useEffect(()=>{send({type:'dirty',value:!!(view.type==='draft'?draft:reply).trim()});},[draft,reply,view.type,send]);

  const thread=view.type==='thread'?records.threads.find(item=>item.id===view.id):undefined;
  const messages=useMemo(()=>thread?records.messages.filter(message=>message.thread_id===thread.id):[],[records,thread]);
  const hasReply=messages.some(message=>message.role==='assistant');
  useEffect(()=>{
    // Opening a thread clears its "New AI reply" state in the library.
    if (thread && hasReply) void store.markSeen?.(thread.id).catch(()=>{});
  },[thread?.id,hasReply,store]);

  async function act(task:()=>Promise<void>) {
    setBusy(true);setError('');
    try {await task();return true;} catch (reason) {setError(errorText(reason));return false;} finally {setBusy(false);}
  }
  async function resolve() {
    if (!thread || busy) return;
    if (await act(async()=>{await store.resolve(thread.id,true);await refresh.current();})) send({type:'dismiss'});
  }
  const resolveRef=useRef(resolve);
  resolveRef.current=resolve;
  useEffect(()=>{if (resolveRequests) void resolveRef.current();},[resolveRequests]);

  if (view.type==='closed') return null;
  if (view.type==='list') return <ThreadList items={listItems(records,view.order)} onOpen={id=>send({type:'open',id})}/>;
  if (view.type==='draft') return <ThreadCard mode="new" draft={draft} onDraft={setDraft} busy={busy} notice={error || undefined}
    onCancel={()=>send({type:'dismiss'})}
    onPost={()=>void act(async()=>{
      if (view.capture.url!==source) throw Error('Select the passage again on this page.');
      const id=ids.current.draft;
      const capture=prepare?await prepare(view.capture):view.capture;
      const page=await store.save(capture);
      await store.add({source,page,thread:null,anchor:capture.anchor,body:draft.trim(),id});
      const next=await refresh.current();
      const added=next?.messages.find(message=>message.id===id);
      ids.current.draft=crypto.randomUUID();
      setDraft('');
      if (added) {setView({type:'thread',id:added.thread_id});send({type:'focus',id:added.thread_id});}
      else send({type:'dismiss'});
    })}/>;
  if (!thread) return null;
  const request=aiRequest(thread,messages);
  const cards:CardMessage[]=messages.map(message=>({id:message.id,role:message.role,name:'You',agent:message.agent ?? null,
    chatUrl:message.chat_url,time:shortTime(message.created_at),body:<CommentBody text={message.body}/>}));
  return <ThreadCard mode="thread" messages={cards} busy={busy}
    notice={error || (missing.includes(thread.id)?'The original passage could not be located.':undefined)}
    aiRequested={request ? request.requested : null}
    onToggleAi={()=>request && void act(async()=>{await store.setAiRequest(request.message.id,!request.requested);await refresh.current();})}
    onResolve={()=>void resolve()}
    reply={reply} onReply={setReply} onCancel={()=>send({type:'dismiss'})}
    onSend={()=>void act(async()=>{
      await store.add({source,thread:thread.id,body:reply.trim(),id:ids.current.reply});
      ids.current.reply=crypto.randomUUID();
      setReply('');
      await refresh.current();
    })}/>;
}
