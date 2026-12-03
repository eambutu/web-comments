import React, { useLayoutEffect, useRef, useState } from 'react';
import { errorText } from './client';
import type { Entry } from './library-data';
import { PillButton } from './ui';

// Confirms removing a saved page, or a canvas when given its own detail text.
export function RemoveSourceDialog({entry,detail='Your comments will be available if you import this URL again.',onCancel,onRemove}:{
  entry:Pick<Entry,'title'> & {source?:string};detail?:string;onCancel:()=>void;onRemove:()=>Promise<void>;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  useLayoutEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);

  async function remove() {
    setPending(true);
    setError('');
    try { await onRemove(); }
    catch (error) {
      setError('Could not remove it. '+errorText(error));
      setPending(false);
    }
  }
  return <dialog className="wc-surface app-dialog" ref={dialog} aria-labelledby="remove-source-title"
    aria-describedby="remove-source-url remove-source-detail"
    onCancel={event=>{event.preventDefault();if (!pending) onCancel();}}>
    <h2 id="remove-source-title">Remove “{entry.title}” from your library?</h2>
    {entry.source && <p id="remove-source-url">{entry.source}</p>}
    <p id="remove-source-detail">{detail}</p>
    {error && <p className="app-error" role="alert">{error}</p>}
    <div className="app-dialog-actions">
      <PillButton autoFocus disabled={pending} onClick={onCancel}>Cancel</PillButton>
      <PillButton variant="filled" className="app-danger" disabled={pending}
        onClick={()=>void remove()}>{pending?'Removing…':'Remove'}</PillButton>
    </div>
  </dialog>;
}
