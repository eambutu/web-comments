import React, { useCallback, useEffect, useState } from 'react';
import type { DocumentView } from './document-panel';
import { htmlDocument } from './html-document';
import type { Snapshot } from './library-data';
import { alignHtmlAnchor } from './model';
import { SavedLayout } from './saved-layout';
import { StoredText } from './stored-text';

export function ArticleView({snapshot,onReady}:{
  snapshot:Extract<Snapshot,{kind:'html'}>;onReady:(view:DocumentView)=>void;
}) {
  const [root,setRoot]=useState<HTMLElement|null>(null);
  const [failed,setFailed]=useState(false);
  const ready=useCallback((node:HTMLElement|null)=>{if (node) setRoot(node);},[]);
  const archive=snapshot.archive;
  const showArchive=!!archive && !failed;

  useEffect(()=>{
    if (!root?.isConnected) return;
    const page=htmlDocument(root,()=>({url:snapshot.source,title:snapshot.title}));
    onReady({source:snapshot.source,title:snapshot.title,
      capture:async ()=>{
        if (!root.isConnected) throw Error('The article view is opening. Try again in a moment.');
        if (failed && !snapshot.saved) throw Error('The saved layout could not be opened. Try importing the URL again.');
        const doc=root.ownerDocument;
        if (doc.readyState!=='complete') await new Promise<void>(resolve=>doc.defaultView!.addEventListener('load',()=>resolve(),{once:true}));
        const capture=page.capture();
        if (!snapshot.saved) return {...capture,complete:capture.complete && snapshot.complete,
          note:[snapshot.note,capture.note].filter(Boolean).join(' ')};
        const text=await snapshot.saved.text();
        let anchor=capture.anchor;
        if (anchor?.kind==='html' && text!==capture.text) {
          anchor=alignHtmlAnchor(text,anchor);
          if (!anchor || anchor.exact.length>6000) throw Error('This passage could not be matched to the saved document text.');
        }
        return {...capture,text,anchor,complete:snapshot.complete,note:snapshot.note};
      },
      highlight:async (threads,focus)=>page.highlight(threads,focus,true),
    });
    return ()=>page.dispose();
  },[root,snapshot,onReady,failed]);

  const problem=failed?'The saved layout could not be displayed.':snapshot.archiveError;
  return <>
    {problem && <p className="archive-status" role="status">{problem}</p>}
    {showArchive && archive
      ? <SavedLayout archive={archive} onRoot={ready} onFailure={()=>setFailed(true)}/>
      : <StoredText html={snapshot.html} onRoot={ready}/>}
  </>;
}
