import React from 'react';
import type { SavedArchive } from './archive-storage';
import { mountArchive } from './archive-frame';

export function SavedLayout({archive,onRoot,onFailure}:{
  archive:SavedArchive;onRoot:(root:HTMLElement)=>void;onFailure:()=>void;
}) {
  return <>
    {archive.bundle.missingAssets>0 && <p className="archive-status">{archive.bundle.missingAssets} source {archive.bundle.missingAssets===1?'asset was':'assets were'} unavailable.</p>}
    <iframe className="article-archive" title="Saved article layout" sandbox="allow-same-origin"
      referrerPolicy="no-referrer" src="/archive-frame" onLoad={event=>{
        try { onRoot(mountArchive(event.currentTarget,archive.bundle,archive.readVideo)); }
        catch { onFailure(); }
      }}/>
  </>;
}
