import React, { type ReactNode } from 'react';
import { agentInfo } from './agents';
import { FloatingSurface, GhostReply, InlineInput, MessageRow, PillButton } from './components';
import { CheckCircleIcon, ExternalIcon } from './icons';

export type CardMessage = {
  id:string;role:'user'|'assistant';name:string;agent?:string|null;chatUrl?:string|null;time?:string;body:ReactNode;
};
type Shared = {busy?:boolean;notice?:ReactNode};
export type ThreadCardProps = Shared & ({
  mode:'new';draft:string;onDraft:(value:string)=>void;onPost:()=>void;onCancel:()=>void;
} | {
  mode:'thread';messages:CardMessage[];onResolve:()=>void;
  // null hides the ghost row, for example when the AI wrote the last message.
  aiRequested:boolean|null;onToggleAi:()=>void;
  reply:string;onReply:(value:string)=>void;onSend:()=>void;onCancel?:()=>void;
});

// One card for writing, reading and replying, in the web app and the extension alike.
export function ThreadCard(props:ThreadCardProps) {
  const label=props.mode==='new'?'New comment':'Comment thread';
  return <FloatingSurface as="section" className="wc-card" aria-label={label}>
    {props.notice && <p className="wc-card-notice" role="status">{props.notice}</p>}
    {props.mode==='new'
      ? <div className="wc-card-new">
        <InlineInput label="Comment" placeholder="Comment…" value={props.draft} onChange={props.onDraft} onSubmit={props.onPost}
          onCancel={props.onCancel} busy={props.busy} send emphasis autoFocus/>
      </div>
      : <div className="wc-card-thread">
        {props.messages.map((message,index)=><MessageRow key={message.id}
          name={message.role==='assistant'?agentInfo(message.agent).label:message.name}
          agent={message.role==='assistant'?(message.agent ?? null):undefined} time={message.time}
          action={index===0
            ? <PillButton icon={<CheckCircleIcon/>} onClick={props.onResolve} disabled={props.busy}
              aria-keyshortcuts="E" title="Resolve (E)">Resolve</PillButton>
            : message.role==='assistant' && message.chatUrl
              ? <a className="wc-chat-link" href={message.chatUrl} target="_blank" rel="noopener noreferrer"
                title={'Open the chat where '+agentInfo(message.agent).label+' wrote this'}>Open chat<ExternalIcon size="sm"/></a>
              : undefined}>
          {message.body}
        </MessageRow>)}
        {props.aiRequested!==null && <GhostReply requested={props.aiRequested} onToggle={props.onToggleAi} disabled={props.busy}/>}
        <InlineInput label="Reply" placeholder="Reply…" value={props.reply} onChange={props.onReply} onSubmit={props.onSend}
          onCancel={props.onCancel} busy={props.busy}/>
      </div>}
  </FloatingSurface>;
}
