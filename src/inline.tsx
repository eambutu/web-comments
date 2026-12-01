import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ExtensionAccount } from './extension-account';
import { savedComments } from './comment-store';
import { Conversation, type CardView, type SendToPage } from './inline-conversation';
import type { PageToCard } from './inline-protocol';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './ui/ui.css';
import './styles.css';
import './inline.css';

function Card() {
  const [source,setSource]=useState('');
  const [view,setView]=useState<CardView>({type:'closed'});
  const [missing,setMissing]=useState<string[]>([]);
  const [resolveRequests,setResolveRequests]=useState(0);
  const port=useRef<chrome.runtime.Port|null>(null);
  const send=useMemo<SendToPage>(()=>message=>port.current?.postMessage(message),[]);
  useEffect(()=>{
    if (window===window.top || !/^#[a-f\d]{32}$/.test(location.hash)) return;
    let live=true;
    void chrome.runtime.sendMessage({type:'wc-inline-tab'}).then(result=>{
      if (!live || !Number.isInteger(result?.tabId)) return;
      const channel=chrome.tabs.connect(result.tabId,{name:'wc-inline:'+location.hash.slice(1),frameId:0});
      port.current=channel;
      channel.onMessage.addListener((message:PageToCard)=>{
        if (message.type==='page') setSource(message.source);
        else if (message.type==='missing') setMissing(message.ids);
        else if (message.type==='resolve') setResolveRequests(count=>count+1);
        else setView(message);
      });
      channel.onDisconnect.addListener(()=>{port.current=null;if (live) setSource('');});
    }).catch(()=>{});
    const app=document.getElementById('app')!;
    const size=new ResizeObserver(()=>send({type:'height',pixels:app.offsetHeight}));
    size.observe(app);
    const escape=(event:KeyboardEvent)=>{if (event.key==='Escape' && !event.defaultPrevented) {event.preventDefault();send({type:'dismiss'});}};
    document.addEventListener('keydown',escape);
    return ()=>{live=false;size.disconnect();document.removeEventListener('keydown',escape);port.current?.disconnect();};
  },[send]);
  // The conversation stays mounted while the card is closed: it reads the threads that
  // the page highlights. The page hides this frame until a card opens.
  if (!source) return null;
  return <ExtensionAccount compact>{({db,owner})=>
    <AccountConversation key={owner+source} {...{db,owner,source,view,missing,send,setView,resolveRequests}}/>}</ExtensionAccount>;
}

function AccountConversation({db,owner,...props}:{db:SupabaseClient;owner:string} & Omit<React.ComponentProps<typeof Conversation>,'store'>) {
  const store=useMemo(()=>savedComments(db,owner),[db,owner]);
  return <Conversation store={store} {...props}/>;
}

createRoot(document.getElementById('app')!).render(<Card/>);
