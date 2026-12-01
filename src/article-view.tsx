import React, { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './client';
import { htmlAdapter, pdfAdapter, type PageAdapter } from './comment-layer';
import { htmlDocument } from './html-document';
import type { Snapshot } from './library-data';
import { alignHtmlAnchor, type Capture } from './model';
import { SavedLayout } from './saved-layout';
import { StoredText } from './stored-text';

// A saved document on screen, ready for comments.
export type ReadyPage = {
  // The whole document, to save an import.
  capture():Promise<Capture>;
  // Maps a selection onto the pinned version before a comment is posted.
  prepare(capture:Capture):Promise<Capture>;
  adapter():PageAdapter;
};
export const highlightName='web-comments';

// The saved layout fills the page. The stored text is shown only when the layout cannot open.
export function ArticleView({snapshot,onReady}:{
  snapshot:Extract<Snapshot,{kind:'html'}>;onReady:(page:ReadyPage)=>void;
}) {
  const [root,setRoot]=useState<HTMLElement|null>(null);
  const [failed,setFailed]=useState(false);
  const ready=useCallback((node:HTMLElement|null)=>{if (node) setRoot(node);},[]);
  const archive=snapshot.archive;
  const showArchive=!!archive && !failed;

  useEffect(()=>{
    if (!root?.isConnected) return;
    const source=()=>({url:snapshot.source,title:snapshot.title});
    async function finish(capture:Capture):Promise<Capture> {
      if (failed && !snapshot.saved) throw Error('The saved layout could not be opened. Try importing the URL again.');
      if (!snapshot.saved) return {...capture,complete:capture.complete && snapshot.complete,
        note:[snapshot.note,capture.note].filter(Boolean).join(' ')};
      const text=await snapshot.saved.text();
      let anchor=capture.anchor;
      if (anchor?.kind==='html' && text!==capture.text) {
        anchor=alignHtmlAnchor(text,anchor);
        if (!anchor || anchor.exact.length>6000) throw Error('This passage could not be matched to the saved document text.');
      }
      return {...capture,text,anchor,complete:snapshot.complete,note:snapshot.note};
    }
    onReady({
      async capture() {
        if (!root.isConnected) throw Error('The page is opening. Try again in a moment.');
        const doc=root.ownerDocument;
        if (doc.readyState!=='complete') await new Promise<void>(resolve=>doc.defaultView!.addEventListener('load',()=>resolve(),{once:true}));
        const page=htmlDocument(root,source);
        try {return await finish(page.capture());} finally {page.dispose();}
      },
      prepare:finish,
      adapter() {
        const page=htmlDocument(root,source);
        const base=htmlAdapter({root,capture:range=>page.capture(range),highlightName});
        return {...base,dispose(){base.dispose();page.dispose();}};
      },
    });
  },[root,snapshot,onReady,failed]);

  const problem=failed?'The saved layout could not be displayed.':snapshot.archiveError;
  return <>
    {problem && <p className="app-page-note" role="status">{problem}</p>}
    {showArchive && archive
      ? <SavedLayout archive={archive} onRoot={ready} onFailure={()=>setFailed(true)}/>
      : <div className="app-page-scroll"><StoredText html={snapshot.html} onRoot={ready}/></div>}
  </>;
}

export function PdfView({snapshot,onReady,onFailure}:{
  snapshot:Extract<Snapshot,{kind:'pdf'}>;onReady:(page:ReadyPage)=>void;onFailure:(message:string)=>void;
}) {
  const pages=useRef<HTMLDivElement>(null);
  const status=useRef<HTMLParagraphElement>(null);
  const failed=useRef(onFailure);
  failed.current=onFailure;
  useEffect(()=>{
    let live=true;
    let dispose:(()=>void)|undefined;
    void import('./pdf-document').then(async ({pdfDocument})=>{
      if (!live) return;
      const viewer=pdfDocument({source:snapshot.source,assets:new URL('/assets/',location.origin),
        pages:pages.current!,status:status.current!,deriveTitle:true});
      dispose=viewer.dispose;
      await viewer.load(()=>snapshot.bytes.arrayBuffer());
      if (!live) return;
      viewer.capture();
      const stored=(capture:Capture):Capture=>({...capture,pdfPath:snapshot.path,pdfBlob:snapshot.path?undefined:snapshot.bytes});
      onReady({
        capture:async()=>stored(viewer.capture().capture),
        prepare:async capture=>stored(capture),
        adapter:()=>pdfAdapter({pages:pages.current!,viewer,highlightName}),
      });
    }).catch(error=>{
      if (!live) return;
      const message=status.current?.textContent?.startsWith('Could not open PDF') ?
        status.current.textContent : errorText(error);
      failed.current(message);
    });
    return ()=>{live=false;dispose?.();};
  },[snapshot,onReady]);

  return <div className="app-page-scroll app-pdf" aria-label="PDF snapshot">
    <p ref={status} className="app-pdf-status" role="status">Opening PDF…</p>
    <div ref={pages} className="pdf-pages"/>
  </div>;
}
