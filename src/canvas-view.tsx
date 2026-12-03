// The canvas file type: a tldraw editor that saves to wc_canvases. Loaded on demand,
// so pages never download the editor. An assistant edits the same snapshot over MCP
// (server/canvas.ts); those edits arrive here as newer revisions and merge into the
// open editor without losing what the person is drawing.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Tldraw, createTLStore, defaultBindingUtils, defaultShapeUtils, loadSnapshot,
  type Editor, type TLRecord, type TLStore,
} from 'tldraw';
import { getAssetUrls } from '@tldraw/assets/selfHosted';
import tldrawCss from '../node_modules/tldraw/tldraw.css?text';
import {
  CanvasConflict, loadCanvas, markCanvasSeen, saveCanvas, saveCanvasPreview, type CanvasDocument,
} from './canvas-data';

const assetUrls = getAssetUrls({baseUrl:'/assets/tldraw'});
// The page's CSP allows only same-origin stylesheets, so the editor's CSS is adopted, not injected.
let adopted = false;
function adoptEditorStyles() {
  if (adopted) return;
  adopted = true;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(tldrawCss);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
}

type Sync = {revision:number;base:Map<string,string>;saving:boolean;dirty:boolean};
const recordsOf = (document:CanvasDocument) => new Map(Object.entries(document.store).map(([id,record])=>[id,JSON.stringify(record)]));

// Puts the remote changes since the last synced snapshot into the store, keeping local edits to other records.
function mergeRemote(store:TLStore,sync:Sync,remote:CanvasDocument) {
  const migrated = store.schema.migrateStoreSnapshot(remote as Parameters<TLStore['schema']['migrateStoreSnapshot']>[0]);
  if (migrated.type!=='success') throw new Error('This canvas was saved by a newer version of the editor. Reload the page.');
  const next = migrated.value as Record<string,TLRecord>;
  const nextJson = new Map(Object.entries(next).map(([id,record])=>[id,JSON.stringify(record)]));
  const put:TLRecord[] = [];
  for (const [id,json] of nextJson) if (sync.base.get(id)!==json) put.push(next[id]);
  const removed = [...sync.base.keys()].filter(id=>!nextJson.has(id)) as TLRecord['id'][];
  store.mergeRemoteChanges(()=>{
    if (put.length) store.put(put);
    const present = removed.filter(id=>store.has(id));
    if (present.length) store.remove(present);
  });
  sync.base = nextJson;
}

export function CanvasView({db,id,licenseKey,revision,onError,onSaving}:{
  db:SupabaseClient;id:string;licenseKey?:string;
  // The latest revision the library has heard of. A newer one than the editor's means an assistant drew.
  revision:number;onError:(message:string)=>void;onSaving:(saving:boolean)=>void;
}) {
  adoptEditorStyles();
  const [store,setStore] = useState<TLStore|null>(null);
  const editor = useRef<Editor|null>(null);
  const sync = useRef<Sync>({revision:0,base:new Map(),saving:false,dirty:false});
  const timers = useRef({save:0,preview:0});
  const live = useRef(true);
  const report = useRef(onError);
  report.current = onError;
  const saving = useRef(onSaving);
  saving.current = onSaving;

  useEffect(()=>{
    live.current = true;
    const created = createTLStore({shapeUtils:defaultShapeUtils,bindingUtils:defaultBindingUtils});
    void loadCanvas(db,id).then(stored=>{
      if (!live.current) return;
      if (stored.document) loadSnapshot(created,{document:stored.document as never});
      sync.current = {revision:stored.revision,base:recordsOf(created.getStoreSnapshot('document') as unknown as CanvasDocument),saving:false,dirty:false};
      setStore(created);
      void markCanvasSeen(db,id).catch(()=>{});
    }).catch(error=>report.current('Could not open this canvas. '+(error?.message ?? '')));
    return ()=>{
      live.current = false;
      clearTimeout(timers.current.save);clearTimeout(timers.current.preview);
      // Keep the last strokes when the person switches documents.
      if (sync.current.dirty) void save(created);
    };
  },[db,id]);

  async function pull(target:TLStore) {
    const stored = await loadCanvas(db,id);
    if (stored.revision<=sync.current.revision || !stored.document) return;
    mergeRemote(target,sync.current,stored.document);
    sync.current.revision = stored.revision;
    schedulePreview();
  }

  async function save(target:TLStore) {
    const state = sync.current;
    if (state.saving) return;
    state.saving = true;
    saving.current(true);
    try {
      for (let attempt=0; state.dirty; attempt++) {
        state.dirty = false;
        const document = target.getStoreSnapshot('document') as unknown as CanvasDocument;
        try {
          state.revision = await saveCanvas(db,id,document,state.revision);
          state.base = recordsOf(document);
        } catch (error) {
          state.dirty = true;
          if (!(error instanceof CanvasConflict) || attempt>=3) throw error;
          await pull(target);
        }
      }
      schedulePreview();
    } catch (error) {
      if (live.current) report.current('Could not save this canvas. '+(error instanceof Error ? error.message : ''));
    } finally {
      state.saving = false;
      if (live.current) saving.current(false);
    }
  }

  // A picture of the canvas, so an assistant reading it can see the layout.
  function schedulePreview() {
    clearTimeout(timers.current.preview);
    timers.current.preview = window.setTimeout(()=>void preview(),1500);
  }
  async function preview() {
    const current = editor.current;
    if (!current || !live.current) return;
    const revision = sync.current.revision;
    const shapes = [...current.getCurrentPageShapeIds()];
    if (!shapes.length) return;
    for (const [format,scale] of [['png',1],['webp',1],['webp',0.5]] as const) {
      const image = await current.toImage(shapes,{format,scale,background:true,padding:32,darkMode:false}).catch(()=>null);
      if (!image) return;
      const url = await new Promise<string>(resolve=>{const reader = new FileReader();reader.onload = ()=>resolve(reader.result as string);reader.readAsDataURL(image.blob);});
      if (url.length>580000) continue;
      if (revision===sync.current.revision) await saveCanvasPreview(db,id,url,revision).catch(()=>{});
      return;
    }
  }

  // An assistant's edit, or this person's edit in another tab. Realtime reports the new revision;
  // a slow poll covers a dropped connection.
  useEffect(()=>{
    if (!store || revision<=sync.current.revision || sync.current.saving) return;
    void pull(store).catch(error=>report.current('Could not load the latest canvas. '+(error?.message ?? '')));
  },[revision,store]);
  useEffect(()=>{
    if (!store) return;
    const timer = window.setInterval(()=>{
      if (document.hidden || sync.current.saving || sync.current.dirty) return;
      void db.from('wc_canvases').select('revision').eq('id',id).single().then(({data})=>{
        if (data && (data as {revision:number}).revision>sync.current.revision && !sync.current.saving) void pull(store).catch(()=>{});
      });
    },5000);
    return ()=>clearInterval(timer);
  },[store,db,id]);

  useEffect(()=>{
    if (!store) return;
    return store.listen(()=>{
      sync.current.dirty = true;
      clearTimeout(timers.current.save);
      timers.current.save = window.setTimeout(()=>void save(store),700);
    },{source:'user',scope:'document'});
  },[store]);

  // The My Pages button holds the top left, so tldraw's menu panel (main menu, pages, quick actions) is hidden.
  const components = useMemo(()=>({MenuPanel:null}),[]);
  if (!store) return <div className="app-canvas" aria-busy="true"><p className="app-canvas-loading" role="status">Opening canvas…</p></div>;
  return <div className="app-canvas">
    <Tldraw store={store} licenseKey={licenseKey} assetUrls={assetUrls} components={components}
      acceptedImageMimeTypes={[]} acceptedVideoMimeTypes={[]}
      onMount={mounted=>{
        editor.current = mounted;
        if (mounted.getCurrentPageShapeIds().size) mounted.zoomToFit({animation:{duration:0}});
        schedulePreview();
        return ()=>{editor.current = null;};
      }}/>
  </div>;
}
export default CanvasView;
