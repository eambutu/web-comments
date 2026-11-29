import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CommentStore } from './comment-store';
import { Conversation, InlineCard, type InlineView, type SendToPage } from './inline-conversation';
import { inlineOverlay } from './inline-overlay';
import type { Capture } from './model';
import './inline.css';

export type PlaygroundArticle={element:HTMLElement;capture:(range:Range)=>Capture};

export function PlaygroundComments({article,store,source}:{article:PlaygroundArticle;store:CommentStore;source:string}) {
  const [surface]=useState(()=>document.createElement('div'));
  const [view,setView]=useState<InlineView>({type:'overview'});
  const [missing,setMissing]=useState<string[]>([]);
  const overlay=useRef<ReturnType<typeof inlineOverlay>|null>(null);
  const send=useCallback<SendToPage>(message=>overlay.current?.receive(message),[]);
  useLayoutEffect(()=>{
    const controls=inlineOverlay({
      root:()=>article.element,capture:article.capture,surface,highlightName:'web-comments-playground',
      post(message) {
        if (message.type==='missing') setMissing(message.ids);
        else if (message.type!=='page') setView(message);
      },
    });
    overlay.current=controls;
    const content=surface.firstElementChild as HTMLElement;
    const size=new ResizeObserver(()=>{
      if (content.offsetHeight) controls.receive({type:'height',pixels:content.offsetHeight});
    });
    size.observe(content);
    function escape(event:KeyboardEvent) {
      if (event.key==='Escape') {event.preventDefault();controls.receive({type:'dismiss'});}
    }
    surface.addEventListener('keydown',escape);
    return ()=>{
      overlay.current=null;size.disconnect();surface.removeEventListener('keydown',escape);controls.dispose();
    };
  },[article,surface]);
  return createPortal(<InlineCard dismiss={()=>send({type:'dismiss'})}>
    <Conversation {...{store,source,view,missing,send,setView}}/>
  </InlineCard>,surface);
}
