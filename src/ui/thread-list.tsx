import React, { type ReactNode } from 'react';
import { agentInfo } from './agents';
import { Avatar, FloatingSurface, StatusIndicator } from './components';

export type ThreadListItem = {
  id:string;
  // The commented passage, shown as a one-line quote.
  quote:string;
  // The thread's first comment, and who wrote it.
  name:string;body:ReactNode;
  replies:number;time?:string;
  // The assistant whose reply has not been read yet, or undefined.
  unreadAgent?:string|null;
};

// Every open thread on the page, opened from the threads pill. The caller orders the items:
// unread AI replies first, then page order. Choosing one scrolls the page to its passage.
export function ThreadList({items,onOpen}:{items:ThreadListItem[];onOpen:(id:string)=>void}) {
  return <FloatingSurface as="section" className="wc-card wc-thread-list" aria-label="All comments">
    <ul>
      {items.map(item=><li key={item.id}>
        <button type="button" className={'wc-thread-row'+(item.unreadAgent!==undefined?' wc-thread-row-unread':'')} onClick={()=>onOpen(item.id)}>
          <span className="wc-thread-quote">{item.quote}</span>
          <span className="wc-thread-comment">
            <Avatar name={item.name}/>
            <span className="wc-thread-body">{item.body}</span>
          </span>
          <span className="wc-thread-meta">
            {item.unreadAgent!==undefined
              ? <><StatusIndicator state="reply"/><span className="wc-thread-new">New reply from {agentInfo(item.unreadAgent).label}</span></>
              : <span>{item.replies ? `${item.replies} ${item.replies===1?'reply':'replies'}` : 'No replies'}</span>}
            {item.time && <span className="wc-time">{item.time}</span>}
          </span>
        </button>
      </li>)}
    </ul>
  </FloatingSurface>;
}
