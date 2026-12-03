import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { commentLayer, type PageAdapter } from './comment-layer';
import type { CommentStore } from './comment-store';
import type { Capture } from './model';
import { Conversation, type CardView, type SendToPage } from './inline-conversation';

// In-page comments for the web app and the playground: the shared layer plus the thread card.
// covered: something fills the screen over the page, such as the drawer on a phone, so the pill and Comment button step aside.
export function PageComments({adapter,store,source,alwaysShowPill=false,prepare,topInset,covered=false}:{
  adapter:()=>PageAdapter;store:CommentStore;source:string;alwaysShowPill?:boolean;topInset?:()=>number;covered?:boolean;
  prepare?:(capture:Capture)=>Promise<Capture>;
}) {
  const [surface]=useState(()=>document.createElement('div'));
  const [view,setView]=useState<CardView>({type:'closed'});
  const [missing,setMissing]=useState<string[]>([]);
  const [resolveRequests,setResolveRequests]=useState(0);
  const layer=useRef<ReturnType<typeof commentLayer>|null>(null);
  const coveredRef=useRef(covered);
  coveredRef.current=covered;
  useLayoutEffect(()=>{layer.current?.setCovered(covered);},[covered]);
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
    controls.setCovered(coveredRef.current);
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
