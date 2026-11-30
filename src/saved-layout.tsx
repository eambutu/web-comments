import React from 'react';
import type { SavedArchive } from './archive-storage';
import { mountArchive } from './archive-frame';
import { mountFigures } from './archive-figures';

export function SavedLayout({archive,onRoot,onFailure}:{
  archive:SavedArchive;onRoot:(root:HTMLElement)=>void;onFailure:()=>void;
}) {
  const shell=React.useRef<HTMLDivElement>(null);
  const unmountFigures=React.useRef<(()=>void)|null>(null);
  React.useEffect(()=>()=>unmountFigures.current?.(),[]);
  return <>
    {archive.bundle.missingAssets>0 && <p className="archive-status">{archive.bundle.missingAssets} source {archive.bundle.missingAssets===1?'asset was':'assets were'} unavailable.</p>}
    <div className="archive-shell" ref={shell}>
      <iframe className="article-archive" title="Saved article layout" sandbox="allow-same-origin"
        referrerPolicy="no-referrer" src="/archive-frame" onLoad={event=>{
          try {
            const root=mountArchive(event.currentTarget,archive.bundle,archive.readVideo);
            unmountFigures.current?.();
            unmountFigures.current=archive.bundle.figures?.length && shell.current?
              mountFigures(event.currentTarget,shell.current,archive.bundle.figures):null;
            onRoot(root);
          }
          catch { onFailure(); }
        }}/>
    </div>
  </>;
}
