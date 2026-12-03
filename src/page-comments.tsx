import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { commentLayer, type PageAdapter } from './comment-layer';
import type { CommentStore } from './comment-store';
import type { Capture } from './model';
import { Conversation, type CardView, type SendToPage } from './inline-conversation';

// In-page comments for the web app and the playground: the shared layer plus the thread card.
export function PageComments({adapter,store,source,alwaysShowPill=false,prepare,topInset}:{
  adapter:()=>PageAdapter;store:CommentStore;source:string;alwaysShowPill?:boolean;topInset?:()=>number;
  prepare?:(capture:Capture)=>Promise<Capture>;
}) {
  const [surface]=useState(()=>document.createElement('div'));
  const [view,setView]=useState<CardView>({type:'closed'});
  const [missing,setMissing]=useState<string[]>([]);
  const [resolveRequests,setResolveRequests]=useState(0);
  const layer=useRef<ReturnType<typeof commentLayer>|null>(null);
  const send=useCallback<SendToPage>(message=>layer.current?.receive(message),[]);
  useLayoutEffect(()=>{
    const controls=commentLayer({
      adapter:adapter(),surface,alwaysShowPill,topInset,
      post(message) {
        if (message.type==='missing') setMissing(message.ids);
        else if (message.type==='resolve') setResolveRequests(count=>count+1);
        else if (message.type!=='page') setView(message);
      },
    });
    layer.current=controls;
    const size=new ResizeObserver(()=>{
      const card=surface.firstElementChild as HTMLElement|null;
      if (card?.offsetHeight) controls.receive({type:'height',pixels:card.offsetHeight});
    });
    size.observe(surface,{box:'border-box'});
    const observer=new MutationObserver(()=>{
      const card=surface.firstElementChild;
      if (card) size.observe(card);
    });
    observer.observe(surface,{childList:true});
    return ()=>{
      layer.current=null;size.disconnect();observer.disconnect();controls.dispose();
    };
  },[adapter,surface,alwaysShowPill,topInset]);
  return createPortal(<Conversation {...{store,source,view,missing,send,setView,resolveRequests,prepare}}/>,surface);
}
