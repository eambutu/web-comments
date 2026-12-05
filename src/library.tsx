import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { AccountForm } from './account-form';
import { ArticleView, PdfView, type ReadyPage } from './article-view';
import { errorText, loadConfig, saveCapture, type Config } from './client';
import { savedComments } from './comment-store';
import {
  cachedIcons, createFolder, fetchIcons, fetchSnapshot, libraryActivity, listFolders, listLibrary, loadSnapshot, moveLibraryEntry, removeFolder,
  removeLibraryEntry, renameLibraryEntry, saveLibrarySnapshot, updateFolder,
  type Activity, type Entry, type Folder, type Snapshot,
} from './library-data';
import { RemoveSourceDialog } from './library-source';
import { createCanvas, listCanvases, markCanvasSeen, removeCanvas, renameCanvas, watchCanvases, type CanvasEntry } from './canvas-data';
import type { Capture } from './model';
import { PageComments } from './page-comments';
import { SummaryView } from './summary-view';
import {
  CanvasIcon, CheckIcon, DocumentRow, ExternalIcon, PagePlaceholder, FolderIcon, FolderPlusIcon, FolderRow, HoverDrawer, MoveIcon, InlineInput, LinkIcon, Menu, MenuDivider, MenuItem, OpenIcon, PencilIcon, PillButton,
  PillGroup, PillLink, PlusIcon, RefreshIcon, TrashIcon, CloseIcon, IconButton, MoreIcon, SparkleIcon, ViewTabs, type Status,
} from './ui';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './ui/ui.css';
import './content.css';
import './pdf-pages.css';
import './library.css';

// The tldraw editor loads only when a canvas opens.
const CanvasView=lazy(()=>import('./canvas-view'));

function LibraryApp() {
  const [config,setConfig]=useState<Config|null>(null);
  const [session,setSession]=useState<Session|null|undefined>(undefined);
  const [status,setStatus]=useState('');
  const db=useMemo(()=>config ? createClient(config.supabaseUrl,config.publishableKey) : null,[config]);
  useEffect(()=>{
    void loadConfig(location.origin).then(setConfig).catch(error=>setStatus(errorText(error)));
  },[]);
  useEffect(()=>{
    const listener=db?.auth.onAuthStateChange((_event,current)=>setSession(current));
    return ()=>listener?.data.subscription.unsubscribe();
  },[db]);

  if (status) return <main className="app-welcome"><p className="app-error" role="alert">{status}</p></main>;
  if (!db || !config || session===undefined) return <main className="app-welcome"><p role="status">Loading your library…</p></main>;
  if (!session) return <main className="app-welcome">
    <div className="wc-surface app-welcome-card">
      <a className="app-brand" href="/">Web Comments</a>
      <h1>Save a page to read and comment on later.</h1>
      <p>Import a public article or PDF. Your saved documents and comments live in your private library.</p>
      <AccountForm db={db}/>
    </div>
  </main>;
  return <Workspace key={session.user.id} db={db} owner={session.user.id} origin={config.origin} tldrawLicenseKey={config.tldrawLicenseKey}/>;
}

type OpenDocument = {key:string;snapshot:Snapshot;entry?:Entry};
// An import in progress. snapshot arrives once the server has fetched the page; the browser then saves what it shows.
type Saving = {key:string;title:string;source:string;kind:Entry['kind'];id?:string;snapshot?:Snapshot};
// What the main area shows while there is no document on screen: an import or a saved page on its way, or an import that failed.
type Waiting = {job:string;entry?:undefined;failed?:undefined}|{entry:Entry;job?:undefined;failed?:undefined}
  |{failed:{source:string;message:string;existing?:Entry};job?:undefined;entry?:undefined};
// The ⋯ menu of a document or a folder. move shows the list of places to move it to.
type MenuState = {top:number;left:number;move?:boolean} & ({entry:Entry;folder?:undefined;canvas?:undefined}
  |{folder:Folder;entry?:undefined;canvas?:undefined}|{canvas:CanvasEntry;entry?:undefined;folder?:undefined});
// Something dragged, or moved from its menu.
type Movable = {type:'page'|'folder';id:string};
// A new folder's name field, at the top of its parent. move files that item into it once made.
type Creating = {parent:string|null;value:string;move?:Movable;busy?:boolean};

const indent=(depth:number)=>({'--wc-depth':depth} as React.CSSProperties);
// A closed folder shows the most urgent status inside it, in statusOf's order.
const urgency:Status[]=['none','responding','reply','incomplete','saving'];
const openFoldersKey='wc-open-folders';
function storedOpenFolders() {
  try {return new Set<string>(JSON.parse(localStorage.getItem(openFoldersKey) ?? '[]'));} catch {return new Set<string>();}
}

const host=(url:string)=>{try {return new URL(url).hostname.replace(/^www\./,'');} catch {return url;}};
const savedOn=(value:string)=>new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric'});

// The drawer's one indicator per document. Highest priority wins.
// The card stays below the top controls: the Share bar, the Page/Summary tabs and the My Pages button.
function topControls() {
  return Math.max(0,...[...document.querySelectorAll('.app-topbar,.app-actions,.app-tabs,.wc-drawer-tab')].map(node=>node.getBoundingClientRect().bottom));
}
// Android's share sheet opens /library?url=…&text=…&title=… (see manifest.webmanifest). Many apps put
// the link in the text, sometimes after a title.
function sharedLink(params:URLSearchParams) {
  for (const value of [params.get('url'),params.get('text'),params.get('title')]) {
    const match=value?.match(/https?:\/\/\S+/);
    if (match) return match[0];
  }
  return null;
}
// Phones get one slim bar across the top instead of three floating groups. Keep in step with library.css.
const phoneQuery='(max-width:640px), (max-height:500px)';
function usePhone() {
  const [phone,setPhone]=useState(()=>matchMedia(phoneQuery).matches);
  useEffect(()=>{
    const query=matchMedia(phoneQuery),change=()=>setPhone(query.matches);
    query.addEventListener('change',change);
    return ()=>query.removeEventListener('change',change);
  },[]);
  return phone;
}

// Two prototypes for the top controls, to compare before picking one. Open /library?topbar=bar or ?topbar=autohide;
// the choice is remembered on this browser.
//   bar: one full-width bar holds My Pages, the tabs and the page actions, and the page starts below it.
//   autohide: the controls float over the page but slide away while reading. They come back when the
//   pointer nears the top, when the page scrolls up (the touch fallback), and while a menu or the drawer is open.
type TopbarMode='bar'|'autohide';
const topbarKey='wc-topbar-mode';
function topbarMode():TopbarMode {
  const asked=new URLSearchParams(location.search).get('topbar');
  if (asked==='bar' || asked==='autohide') {try {localStorage.setItem(topbarKey,asked);} catch {} return asked;}
  try {return localStorage.getItem(topbarKey)==='autohide'?'autohide':'bar';} catch {return 'bar';}
}
// How close to the top the pointer has to come, in pixels, and how far a scroll has to go before the controls react.
const controlsSelector='.app-tabs,.app-actions,.wc-drawer-tab';
const revealZone=72,scrollSlack=6;
function useAutoHide(enabled:boolean,pinned:boolean,watch:unknown) {
  const [hidden,setHidden]=useState(false);
  const pin=useRef(pinned);
  pin.current=pinned;
  useEffect(()=>{if (pinned) setHidden(false);},[pinned]);
  useEffect(()=>{
    if (!enabled) {setHidden(false);return;}
    let timer=0,near=false;
    const offsets=new WeakMap<object,number>();
    const show=()=>{clearTimeout(timer);timer=0;setHidden(false);};
    const hideSoon=(ms:number)=>{
      clearTimeout(timer);
      timer=window.setTimeout(()=>{if (!pin.current && !near && !document.activeElement?.closest(controlsSelector)) setHidden(true);},ms);
    };
    // Shown at first, so people learn where the controls live, then out of the way.
    show();hideSoon(1600);
    const moved=(event:MouseEvent)=>{
      const top=(event.view && event.view!==window ? event.view.frameElement?.getBoundingClientRect().top : 0) ?? 0;
      const wasNear=near;
      near=event.clientY+top<revealZone;
      if (near) show();
      else if (wasNear) hideSoon(500);
    };
    const scrolled=(event:Event)=>{
      // The frame's document belongs to another window, so `instanceof Document` misses it.
      const target=event.target as Node;
      const node=target.nodeType===Node.DOCUMENT_NODE ? (target as Document).scrollingElement : target as Element;
      if (!node || node.closest?.('.wc-drawer,.app-menu,.wc-card-surface')) return;
      const y=node.scrollTop,last=offsets.get(node);
      if (last===undefined) {offsets.set(node,y);return;}
      if (Math.abs(y-last)<scrollSlack) return;
      offsets.set(node,y);
      if (y<last) {show();hideSoon(2500);}
      else if (!near && !pin.current) {clearTimeout(timer);setHidden(true);}
    };
    const focused=(event:FocusEvent)=>{if ((event.target as Element|null)?.closest?.(controlsSelector)) show();};
    const blurred=()=>hideSoon(800);
    // The saved page is a same-origin frame, so its pointer and scroll events are read there too.
    const docs:Document[]=[document];
    for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe.article-archive')) {
      if (frame.contentDocument) docs.push(frame.contentDocument);
    }
    for (const doc of docs) {
      doc.addEventListener('mousemove',moved,{passive:true});
      doc.addEventListener('scroll',scrolled,{capture:true,passive:true});
    }
    document.addEventListener('focusin',focused);
    document.addEventListener('focusout',blurred);
    return ()=>{
      clearTimeout(timer);
      for (const doc of docs) {
        doc.removeEventListener('mousemove',moved);
        doc.removeEventListener('scroll',scrolled,{capture:true});
      }
      document.removeEventListener('focusin',focused);
      document.removeEventListener('focusout',blurred);
    };
  },[enabled,watch]);
  return enabled && hidden && !pinned;
}
function statusOf(entry:Entry,activity:Activity|undefined,saving:boolean):Status {
  if (saving) return 'saving';
  if (entry.complete===false) return 'incomplete';
  if (activity?.unseenReply) return 'reply';
  if (activity?.responding) return 'responding';
  return 'none';
}
function summary(activity:Activity|undefined) {
  const open=activity?.open ?? 0;
  const parts=[open ? `${open} open ${open===1?'thread':'threads'}` : 'No open threads'];
  if (activity?.responding) parts.push('AI is responding');
  else if (activity?.pending) parts.push(`${activity.pending} ${activity.pending===1?'needs':'need'} sending to AI`);
  if (activity?.unseenReply) parts.push('New AI reply');
  return parts.join(' · ');
}

function Workspace({db,owner,origin,tldrawLicenseKey}:{db:SupabaseClient;owner:string;origin:string;tldrawLicenseKey?:string}) {
  const [entries,setEntries]=useState<Entry[]>([]);
  const [activity,setActivity]=useState<Map<string,Activity>>(new Map());
  const [saving,setSaving]=useState<Saving[]>([]);
  const [open,setOpen]=useState<OpenDocument|null>(null);
  const [page,setPage]=useState<ReadyPage|null>(null);
  const [waiting,setWaiting]=useState<Waiting|null>(null);
  const [loading,setLoading]=useState(true);
  const [status,setStatus]=useState('');
  const [menu,setMenu]=useState<MenuState|null>(null);
  const [renaming,setRenaming]=useState<{id:string;value:string}|null>(null);
  const [renamed,setRenamed]=useState('');
  const [importing,setImporting]=useState(false);
  const [url,setUrl]=useState('');
  const [importError,setImportError]=useState('');
  const [removeTarget,setRemoveTarget]=useState<Entry|null>(null);
  const [canvases,setCanvases]=useState<CanvasEntry[]>([]);
  // The open canvas, when the main area shows one instead of a saved page.
  const [canvasId,setCanvasId]=useState<string|null>(null);
  const [canvasSaving,setCanvasSaving]=useState(false);
  const [removeCanvasTarget,setRemoveCanvasTarget]=useState<CanvasEntry|null>(null);
  const [copied,setCopied]=useState(false);
  const [pageMenu,setPageMenu]=useState(false);
  const [drawerOpen,setDrawerOpen]=useState(false);
  const phone=usePhone();
  const [topbar]=useState(topbarMode);
  const [icons,setIcons]=useState<Map<string,string|null>>(new Map());
  const [folders,setFolders]=useState<Folder[]>([]);
  const [openFolders,setOpenFolders]=useState<Set<string>>(storedOpenFolders);
  const [renamingFolder,setRenamingFolder]=useState<{id:string;value:string}|null>(null);
  const [creating,setCreating]=useState<Creating|null>(null);
  const [focusRow,setFocusRow]=useState('');
  const [drag,setDrag]=useState<Movable|null>(null);
  // The folder id a drop would move into, '' for the top level.
  const [dropOn,setDropOn]=useState<string|null>(null);
  // The saved page, or the summary an assistant wrote for it.
  const [view,setView]=useState<'page'|'summary'>(()=>new URLSearchParams(location.search).get('view')==='summary'?'summary':'page');
  const operation=useRef(0);
  const comments=useMemo(()=>savedComments(db,owner),[db,owner]);
  const shareLink=(id:string)=>origin+'/p/'+id;
  const canvasLink=(id:string)=>origin+'/c/'+id;

  function address(id?:string,tab=view) {
    history.replaceState(null,'',id?'/library?document='+encodeURIComponent(id)+(tab==='summary'?'&view=summary':''):'/library');
  }
  function showView(tab:'page'|'summary') {
    setView(tab);
    if (open?.entry) address(open.entry.id,tab);
  }
  const refreshActivity=useCallback(()=>{
    void libraryActivity(db).then(setActivity).catch(()=>{});
  },[db]);
  useEffect(()=>{
    refreshActivity();
    let timer=0;
    const stop=comments.subscribe?.(()=>{
      if (!timer) timer=window.setTimeout(()=>{timer=0;refreshActivity();},800);
    });
    return ()=>{stop?.();clearTimeout(timer);};
  },[comments,refreshActivity]);

  function openCanvas(id:string) {
    operation.current++;
    setStatus('');
    setOpen(null);setPage(null);setWaiting(null);setCanvasId(id);
    setCanvases(items=>items.map(item=>item.id===id?{...item,aiEdit:null}:item));
    history.replaceState(null,'','/library?canvas='+encodeURIComponent(id));
  }
  async function newCanvas() {
    try {
      const canvas=await createCanvas(db);
      setCanvases(items=>[canvas,...items.filter(item=>item.id!==canvas.id)]);
      openCanvas(canvas.id);
      setRenaming({id:canvas.id,value:canvas.title});
    } catch (error) {
      setStatus('Could not create a canvas. '+errorText(error));
    }
  }
  useEffect(()=>watchCanvases(db,owner,row=>{
    if ('removed' in row) {setCanvases(items=>items.filter(item=>item.id!==row.id));return;}
    // The open canvas has no unseen edits: the person is looking at it.
    if (row.aiEdit && row.id===canvasOpen.current) {void markCanvasSeen(db,row.id).catch(()=>{});row={...row,aiEdit:null};}
    setCanvases(items=>[row as CanvasEntry,...items.filter(item=>item.id!==row.id)]);
  }),[db,owner]);
  const canvasOpen=useRef<string|null>(null);
  canvasOpen.current=canvasId;

  useEffect(()=>{
    try {localStorage.setItem(openFoldersKey,JSON.stringify([...openFolders]));} catch {}
  },[openFolders]);
  const folderIds=useMemo(()=>new Set(folders.map(folder=>folder.id)),[folders]);
  // A document whose folder is gone sits at the top level.
  const placeOf=(entry:Entry)=>entry.folder && folderIds.has(entry.folder) ? entry.folder : null;
  function ancestors(id:string|null|undefined) {
    const chain:string[]=[];
    for (let at=id; at && !chain.includes(at); at=folders.find(folder=>folder.id===at)?.parent) chain.push(at);
    return chain;
  }
  function reveal(id:string|null|undefined,list=folders) {
    const chain:string[]=[];
    for (let at=id; at && !chain.includes(at); at=list.find(folder=>folder.id===at)?.parent) chain.push(at);
    if (chain.some(folder=>!openFolders.has(folder))) setOpenFolders(known=>new Set([...known,...chain]));
  }
  function toggleFolder(id:string) {
    setOpenFolders(known=>{const next=new Set(known);if (!next.delete(id)) next.add(id);return next;});
  }

  // The main area switches at once: a placeholder shows until the saved page has loaded.
  async function openEntry(entry:Entry,list?:Folder[]) {
    reveal(entry.folder,list);
    const job=saving.find(item=>item.id===entry.id);
    if (job) {showJob(job);return;}
    const current=++operation.current;
    setStatus('');
    setOpen(null);setPage(null);setCanvasId(null);setWaiting({entry});
    address(entry.id);
    try {
      const snapshot=await loadSnapshot(db,entry.id);
      if (current!==operation.current) return;
      setWaiting(null);
      setOpen({key:crypto.randomUUID(),snapshot,entry});
    } catch (error) {
      if (current===operation.current) {setWaiting(null);setStatus(errorText(error));}
    }
  }
  // Shows an import: its page once the server has fetched it, a placeholder until then.
  function showJob(job:Saving) {
    operation.current++;
    setStatus('');
    setPage(null);setCanvasId(null);
    if (job.snapshot) {setWaiting(null);setOpen({key:job.key,snapshot:job.snapshot});}
    else {setOpen(null);setWaiting({job:job.key});}
    address(job.id);
  }
  useEffect(()=>{
    let live=true;
    void Promise.all([listLibrary(db,owner),listFolders(db,owner).catch(()=>[] as Folder[]),listCanvases(db,owner).catch(()=>[] as CanvasEntry[])])
      .then(([items,saved,drawings])=>{
      if (!live) return;
      setEntries(items);
      setFolders(saved);
      setCanvases(drawings);
      const query=new URLSearchParams(location.search);
      // A link shared to the installed app from another app's share sheet is imported right away.
      const shared=sharedLink(query);
      if (shared) {address();void startImport(shared);return;}
      const canvas=drawings.find(item=>item.id===query.get('canvas'));
      if (canvas) {openCanvas(canvas.id);return;}
      const previous=query.get('document');
      const entry=items.find(item=>item.id===previous) ?? items[0];
      if (entry) void openEntry(entry,saved);
      else if (drawings[0]) openCanvas(drawings[0].id);
      else if (previous || query.get('canvas')) address();
    }).catch(error=>{if (live) setStatus(errorText(error));})
      .finally(()=>{if (live) setLoading(false);});
    return ()=>{live=false;operation.current++;};
  },[db,owner]);

  // Importing switches to the new page at once: a Saving row and a placeholder show while the server
  // fetches it, then the page opens and the browser saves what it shows. If another page is open by
  // then, the import is saved in the background (see BackgroundImport) and its row stays in the drawer.
  async function startImport(link:string,existing?:Entry) {
    const job:Saving={key:crypto.randomUUID(),title:existing?.title ?? host(link),source:link,kind:existing?.kind ?? 'html',id:existing?.id};
    setSaving(items=>[job,...items]);
    setImportError('');
    showJob(job);
    try {
      const snapshot=await fetchSnapshot(db,link);
      setSaving(items=>items.map(item=>item.key===job.key?{...item,snapshot}:item));
      if (shownJob.current===job.key) {
        setWaiting(null);
        setOpen({key:job.key,snapshot});
      }
    } catch (error) {
      setSaving(items=>items.filter(item=>item.key!==job.key));
      const message=errorText(error);
      setImportError(message);
      if (shownJob.current===job.key) setWaiting({failed:{source:link,message,existing}});
      if (!existing) {setImporting(true);setUrl(link);}
    }
  }
  const pending=open && !open.entry ? open : null;
  // The import the main area shows, if any, for imports that finish while another page is open.
  const shownJob=useRef<string|null>(null);
  shownJob.current=pending?.key ?? waiting?.job ?? null;
  // Adds a saved import to the library. The page stays on screen if it is the one shown.
  function imported(key:string,capture:Capture,saved:{page_id:string},snapshot:Snapshot) {
    const item:Entry={id:saved.page_id,source:capture.url,title:capture.title,capturedTitle:capture.title,kind:capture.kind,
      importedAt:new Date().toISOString(),complete:capture.complete};
    setEntries(items=>{
      const existing=items.find(entry=>entry.id===item.id);
      const next={...item,title:existing && existing.title!==existing.capturedTitle?existing.title:item.title,folder:existing?.folder ?? null};
      return [next,...items.filter(entry=>entry.id!==item.id)];
    });
    setSaving(items=>items.filter(job=>job.key!==key));
    if (shownJob.current===key) {
      setOpen(shown=>shown?.key===key?{...shown,entry:item,snapshot}:shown);
      address(item.id);
    }
    refreshActivity();
  }
  function importFailed(key:string,error:unknown) {
    const job=saving.find(item=>item.key===key);
    setSaving(items=>items.filter(item=>item.key!==key));
    setImportError(errorText(error));
    if (shownJob.current!==key) setStatus('Could not save '+(job?.title ?? 'the import')+'. '+errorText(error));
  }
  useEffect(()=>{
    if (!page || !pending) return;
    let live=true;
    void (async()=>{
      const capture=await page.capture();
      const {page:saved,snapshot}=await saveLibrarySnapshot(db,owner,capture,pending.snapshot);
      if (live) imported(pending.key,capture,saved,snapshot);
    })().catch(error=>{if (live) importFailed(pending.key,error);});
    return ()=>{live=false;};
  },[page,pending,db,owner,refreshActivity]);

  async function removeSource(entry:Entry) {
    await removeLibraryEntry(db,owner,entry.id);
    const index=entries.findIndex(item=>item.id===entry.id);
    const rest=entries.filter(item=>item.id!==entry.id);
    setEntries(rest);
    setRemoveTarget(null);
    if (open?.entry?.id===entry.id) {
      operation.current++;
      setOpen(null);setPage(null);setWaiting(null);address();
      const next=rest[index] ?? rest[index-1];
      if (next) void openEntry(next);
    }
  }
  async function rename(id:string,value:string) {
    const canvas=canvases.find(item=>item.id===id);
    if (canvas) {
      setRenaming(null);setRenamed(id);
      if (value.trim()===canvas.title) return;
      setCanvases(items=>items.map(item=>item.id===id?{...item,title:value.trim() || 'Untitled canvas'}:item));
      try {await renameCanvas(db,owner,id,value);}
      catch (error) {
        setCanvases(items=>items.map(item=>item.id===id?{...item,title:canvas.title}:item));
        setStatus('Could not rename this canvas. '+errorText(error));
      }
      return;
    }
    const entry=entries.find(item=>item.id===id);
    setRenaming(null);setRenamed(id);
    if (!entry || value.trim()===entry.title) return;
    const title=value.trim() || entry.capturedTitle || entry.title;
    setEntries(items=>items.map(item=>item.id===id?{...item,title}:item));
    try {await renameLibraryEntry(db,owner,id,value.trim()===entry.capturedTitle?'':value);}
    catch (error) {
      setEntries(items=>items.map(item=>item.id===id?{...item,title:entry.title}:item));
      setStatus('Could not rename this document. '+errorText(error));
    }
  }
  // Folders: create, rename, move and remove. Each change shows at once and is undone if the save fails.
  async function addFolder(value:string) {
    const draft=creating;
    if (!draft || draft.busy) return;
    // The name field stays until the folder exists, so the drawer stays open and focus moves to the new row.
    setCreating({...draft,busy:true});
    try {
      const folder=await createFolder(db,owner,value,draft.parent);
      setFolders(items=>[...items,folder]);
      setOpenFolders(known=>new Set([...known,...ancestors(draft.parent),folder.id]));
      setCreating(null);setFocusRow('folder-'+folder.id);
      if (draft.move) await moveTo(draft.move,folder.id);
    } catch (error) {
      setCreating(null);
      setStatus('Could not create the folder. '+errorText(error));
    }
  }
  async function renameFolder(id:string,value:string) {
    const folder=folders.find(item=>item.id===id);
    setRenamingFolder(null);setFocusRow('folder-'+id);
    if (!folder || !value.trim() || value.trim()===folder.name) return;
    setFolders(items=>items.map(item=>item.id===id?{...item,name:value.trim()}:item));
    try {await updateFolder(db,owner,id,{name:value});}
    catch (error) {
      setFolders(items=>items.map(item=>item.id===id?folder:item));
      setStatus('Could not rename this folder. '+errorText(error));
    }
  }
  // Whether item can go into folder: never a folder into itself or a folder inside it.
  function canMove(item:Movable,folder:string|null) {
    if (item.type==='page') return true;
    return !folder || !ancestors(folder).includes(item.id);
  }
  async function moveTo(item:Movable,folder:string|null) {
    if (!canMove(item,folder)) return;
    if (folder) setOpenFolders(known=>new Set([...known,...ancestors(folder)]));
    if (item.type==='page') {
      const entry=entries.find(each=>each.id===item.id);
      if (!entry || placeOf(entry)===folder) return;
      setEntries(items=>items.map(each=>each.id===item.id?{...each,folder}:each));
      try {await moveLibraryEntry(db,owner,item.id,folder);}
      catch (error) {
        setEntries(items=>items.map(each=>each.id===item.id?{...each,folder:entry.folder}:each));
        setStatus('Could not move this document. '+errorText(error));
      }
    } else {
      const moved=folders.find(each=>each.id===item.id);
      if (!moved || moved.parent===folder) return;
      setFolders(items=>items.map(each=>each.id===item.id?{...each,parent:folder}:each));
      try {await updateFolder(db,owner,item.id,{parent:folder});}
      catch (error) {
        setFolders(items=>items.map(each=>each.id===item.id?moved:each));
        setStatus('Could not move this folder. '+errorText(error));
      }
    }
  }
  async function deleteFolder(folder:Folder) {
    const before={entries,folders};
    setEntries(items=>items.map(each=>each.folder===folder.id?{...each,folder:folder.parent}:each));
    setFolders(items=>items.filter(each=>each.id!==folder.id).map(each=>each.parent===folder.id?{...each,parent:folder.parent}:each));
    try {await removeFolder(db,folder.id);}
    catch (error) {
      setEntries(before.entries);setFolders(before.folders);
      setStatus('Could not remove this folder. '+errorText(error));
    }
  }

  async function copy(text:string) {
    try {await navigator.clipboard.writeText(text);setCopied(true);setTimeout(()=>setCopied(false),1600);}
    catch {setStatus('Copy this link: '+text);}
  }

  const store=useMemo(()=>{
    if (!open?.entry) return null;
    const snapshot=open.snapshot;
    return {...comments,save:(capture:Capture)=>{
      if (capture.kind==='pdf' && capture.binaryHash && !capture.pdfPath) {
        capture={...capture,pdfBlob:undefined,pdfPath:owner+'/'+capture.binaryHash+'.pdf'};
      }
      if (snapshot.kind==='html' && snapshot.saved) {
        if (snapshot.archiveError) return Promise.resolve(snapshot.saved.page);
        // A comment updates the review version without re-importing a removed source.
        return saveCapture(db,owner,capture,{identity:snapshot.saved});
      }
      return comments.save(capture);
    }};
  },[comments,open,db,owner]);
  const adapter=useCallback(()=>page!.adapter(),[page]);
  const prepare=useCallback((capture:Capture)=>page!.prepare(capture),[page]);

  useEffect(()=>{
    if (!menu) return;
    const close=(event:Event)=>{
      if (event instanceof KeyboardEvent) {
        if (event.key!=='Escape') return;
        // Esc closes only the menu, not the drawer behind it.
        event.stopPropagation();
      }
      if (event instanceof PointerEvent && (event.target as Element|null)?.closest?.('.app-menu')) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown',close,true);
    document.addEventListener('keydown',close,true);
    return ()=>{document.removeEventListener('pointerdown',close,true);document.removeEventListener('keydown',close,true);};
  },[menu]);
  useEffect(()=>{
    if (!pageMenu) return;
    const close=(event:Event)=>{
      if (event instanceof KeyboardEvent && event.key!=='Escape') return;
      if (event instanceof PointerEvent && (event.target as Element|null)?.closest?.('.app-page-menu,.app-actions')) return;
      setPageMenu(false);
    };
    document.addEventListener('pointerdown',close,true);
    document.addEventListener('keydown',close,true);
    return ()=>{document.removeEventListener('pointerdown',close,true);document.removeEventListener('keydown',close,true);};
  },[pageMenu]);
  useEffect(()=>{if (!phone) setPageMenu(false);},[phone]);

  const menuId=(menu?.entry ?? menu?.folder ?? menu?.canvas)?.id ?? null;
  function showMenu(target:{entry:Entry}|{folder:Folder},anchor:HTMLElement) {
    const id='entry' in target ? target.entry.id : target.folder.id;
    if (menuId===id) {setMenu(null);return;}
    refreshActivity();
    const box=anchor.getBoundingClientRect();
    setMenu({...target,left:Math.min(box.right+8,innerWidth-256),top:Math.max(8,Math.min(box.top,innerHeight-340))});
  }
  function showCanvasMenu(canvas:CanvasEntry,anchor:HTMLElement) {
    if (menuId===canvas.id) {setMenu(null);return;}
    const box=anchor.getBoundingClientRect();
    setMenu({canvas,left:Math.min(box.right+8,innerWidth-256),top:Math.max(8,Math.min(box.top,innerHeight-260))});
  }
  async function deleteCanvas(canvas:CanvasEntry) {
    await removeCanvas(db,owner,canvas.id);
    const rest=canvases.filter(item=>item.id!==canvas.id);
    setCanvases(rest);
    setRemoveCanvasTarget(null);
    if (canvasId===canvas.id) {
      setCanvasId(null);address();
      if (entries[0]) void openEntry(entries[0]);
      else if (rest[0]) openCanvas(rest[0].id);
    }
  }

  const sources=entries.filter(entry=>entry.kind==='html').map(entry=>entry.source).join('\n');
  useEffect(()=>{
    if (!sources) return;
    const {found,missing}=cachedIcons(sources.split('\n'));
    setIcons(known=>new Map([...known,...found]));
    let live=true;
    void fetchIcons(db,missing.filter(url=>!icons.has(url))).then(fetched=>{
      if (live && fetched.size) setIcons(known=>new Map([...known,...fetched]));
    }).catch(()=>{});
    return ()=>{live=false;};
  },[sources]);

  const savingIds=new Set(saving.flatMap(job=>job.id ?? []));
  const newRows=saving.filter(job=>!job.id || !entries.some(entry=>entry.id===job.id));
  const current=open?.entry;
  // The document the main area is on, including one still loading or importing.
  const showing=current?.id ?? waiting?.entry?.id ?? saving.find(job=>job.key===shownJob.current)?.id;
  // The closed drawer's button points to work elsewhere: a new reply in another document, or a save in progress.
  const drawerStatus:Status=entries.some(entry=>entry.id!==current?.id && activity.get(entry.id)?.unseenReply)
    || canvases.some(canvas=>canvas.id!==canvasId && canvas.aiEdit) ? 'reply'
    : saving.length || canvasSaving ? 'saving' : 'none';
  const openCanvasEntry=canvases.find(item=>item.id===canvasId);
  const importField=importing
    ? <InlineInput label="Link to import" type="url" placeholder="https://…" value={url} onChange={setUrl} autoFocus emphasis
      onSubmit={()=>{const link=url.trim();setUrl('');setImporting(false);void startImport(link);}}
      onCancel={()=>{setImporting(false);setUrl('');setImportError('');}}>
      <button type="submit" className="wc-input-submit">Import</button>
      <IconButton label="Cancel import" variant="quiet" size="sm" onClick={()=>{setImporting(false);setUrl('');setImportError('');}}>
        <CloseIcon size="sm"/>
      </IconButton>
    </InlineInput>
    : <div className="wc-drawer-actions">
      <button type="button" className="wc-drawer-import" onClick={()=>setImporting(true)}><PlusIcon/>Import a link</button>
      <button type="button" className="wc-drawer-import wc-drawer-folder" aria-label="New folder" title="New folder"
        onClick={()=>setCreating({parent:null,value:''})}><FolderPlusIcon/></button>
    </div>;
  const canvasButton=!importing && <button type="button" className="wc-drawer-import" onClick={()=>void newCanvas()}><CanvasIcon/>New canvas</button>;

  // The drawer's tree: at each level, folders by name, then documents newest first.
  const statusFor=(entry:Entry)=>statusOf(entry,activity.get(entry.id),savingIds.has(entry.id));
  function folderStatus(id:string):Status {
    let best=0;
    const inside=new Set([id]);
    for (let grew=true; grew;) {
      grew=false;
      for (const folder of folders) if (folder.parent && inside.has(folder.parent) && !inside.has(folder.id)) {inside.add(folder.id);grew=true;}
    }
    for (const entry of entries) {
      const place=placeOf(entry);
      if (place && inside.has(place)) best=Math.max(best,urgency.indexOf(statusFor(entry)));
    }
    return urgency[best];
  }
  const nameField=(depth:number,key:string,label:string,value:string,onChange:(value:string)=>void,onSubmit:()=>void,onCancel:()=>void,busy=false)=>
    <div key={key} className="app-rename wc-tree-input" style={indent(depth)}><InlineInput label={label} value={value} placeholder="Folder name"
      autoFocus emphasis busy={busy} onChange={onChange} onSubmit={onSubmit} onCancel={onCancel}/></div>;
  function level(parent:string|null,depth:number):React.ReactNode[] {
    const rows:React.ReactNode[]=[];
    if (creating && creating.parent===parent) rows.push(nameField(depth,'new-folder','New folder name',creating.value,
      value=>setCreating({...creating,value}),()=>void addFolder(creating.value),()=>setCreating(null),creating.busy));
    for (const folder of folders.filter(each=>each.parent===parent).sort((a,b)=>a.name.localeCompare(b.name))) {
      const shown=openFolders.has(folder.id);
      rows.push(renamingFolder?.id===folder.id
        ? nameField(depth,folder.id,'Folder name',renamingFolder.value,value=>setRenamingFolder({id:folder.id,value}),
          ()=>void renameFolder(folder.id,renamingFolder.value),()=>{setRenamingFolder(null);setFocusRow('folder-'+folder.id);})
        : <FolderRow key={folder.id} id={'library-folder-'+folder.id} name={folder.name} open={shown} depth={depth}
          status={shown?'none':folderStatus(folder.id)} menuOpen={menu?.folder?.id===folder.id} dropTarget={dropOn===folder.id}
          dropFolder={folder.id} autoFocus={focusRow==='folder-'+folder.id}
          onToggle={()=>toggleFolder(folder.id)} onMenu={anchor=>showMenu({folder},anchor)}
          onDragStart={event=>startDrag(event,{type:'folder',id:folder.id})} onDragEnd={endDrag}/>);
      if (!shown) continue;
      const inside=level(folder.id,depth+1);
      rows.push(...inside);
      if (!inside.length) rows.push(<p key={folder.id+'-empty'} className="wc-tree-empty" style={indent(depth+1)} data-drop-folder={folder.id}>
        No pages yet. Drag pages here.</p>);
    }
    // Pages and canvases, newest first. Canvases sit at the top level for now.
    const files=[
      ...entries.filter(each=>placeOf(each)===parent).map(entry=>({entry,canvas:undefined,at:entry.importedAt})),
      ...(parent===null ? canvases.map(canvas=>({canvas,entry:undefined,at:canvas.createdAt})) : []),
    ].sort((a,b)=>a.at<b.at?1:a.at>b.at?-1:0);
    for (const {entry,canvas} of files) {
      const id=(entry ?? canvas)!.id;
      if (renaming?.id===id) {
        rows.push(<div key={id} className="app-rename wc-tree-input" style={indent(depth)}><InlineInput label={entry?'Document name':'Canvas name'}
          value={renaming.value} autoFocus emphasis onChange={value=>setRenaming({id,value})} onSubmit={()=>void rename(id,renaming.value)}
          onCancel={()=>{setRenaming(null);setRenamed(id);}}/></div>);
      } else if (canvas) {
        rows.push(<DocumentRow key={id} id={'library-canvas-'+id} title={canvas.title} kind="canvas" depth={depth} dropFolder={parent ?? ''}
          current={canvasId===id} autoFocus={renamed===id} menuOpen={menuId===id}
          status={canvasId===id && canvasSaving ? 'saving' : canvas.aiEdit ? 'reply' : 'none'}
          onOpen={()=>{if (canvasId!==id) openCanvas(id);}} onMenu={anchor=>showCanvasMenu(canvas,anchor)}/>);
      } else if (entry) rows.push(<DocumentRow key={entry.id} id={'library-source-'+entry.id} title={entry.title} kind={entry.kind} host={host(entry.source)}
        icon={icons.get(entry.source) ?? undefined} depth={depth} dropFolder={parent ?? ''}
        current={showing===entry.id && !canvasId} autoFocus={renamed===entry.id} menuOpen={menuId===entry.id}
        status={statusFor(entry)}
        onOpen={()=>{if (showing!==entry.id || canvasId) void openEntry(entry);}} onMenu={anchor=>showMenu({entry},anchor)}
        onDragStart={event=>startDrag(event,{type:'page',id:entry.id})} onDragEnd={endDrag}/>);
    }
    return rows;
  }
  function startDrag(event:React.DragEvent,item:Movable) {
    event.dataTransfer.effectAllowed='move';
    event.dataTransfer.setData('text/plain',item.type==='page'?entries.find(each=>each.id===item.id)?.source ?? '':folders.find(each=>each.id===item.id)?.name ?? '');
    setMenu(null);
    setDrag(item);
  }
  // Both dragenter and dragover must accept the drop, or Chrome never treats the row as a drop target.
  function hoverDrop(event:React.DragEvent) {
    const place=dropTarget(event);
    if (place===null) {setDropOn(null);return;}
    event.preventDefault();event.dataTransfer.dropEffect='move';
    setDropOn(place);
  }
  function endDrag() {setDrag(null);setDropOn(null);}
  function dropTarget(event:React.DragEvent) {
    const place=(event.target as Element).closest?.('[data-drop-folder]')?.getAttribute('data-drop-folder') ?? '';
    return drag && canMove(drag,place || null) && !(drag.type==='folder' && drag.id===place) ? place : null;
  }
  // Every place a document or folder can go, for the Move to menu.
  function places(parent:string|null=null,depth=0):{folder:Folder;depth:number}[] {
    return folders.filter(each=>each.parent===parent).sort((a,b)=>a.name.localeCompare(b.name))
      .flatMap(folder=>[{folder,depth},...places(folder.id,depth+1)]);
  }

  const fullBar=!!current && (phone || topbar==='bar');
  const controlsHidden=useAutoHide(topbar==='autohide' && !!current,drawerOpen || pageMenu || copied || !!menu,page);
  return <div className="app" data-topbar={topbar} data-bar={fullBar || undefined} data-controls={controlsHidden?'hidden':undefined}>
    <main className="app-page" aria-label={current?.title ?? open?.snapshot.title ?? 'Saved page'}>
      {canvasId
        ? <Suspense fallback={<div className="app-canvas"><p className="app-canvas-loading" role="status">Opening canvas…</p></div>}>
          <CanvasView key={canvasId} db={db} id={canvasId} licenseKey={tldrawLicenseKey} revision={openCanvasEntry?.revision ?? 0}
            onError={setStatus} onSaving={setCanvasSaving}/>
        </Suspense>
        : open
        ? open.snapshot.kind==='html'
          ? <ArticleView key={open.key} snapshot={open.snapshot} onReady={setPage}/>
          : <PdfView key={open.key} snapshot={open.snapshot} onReady={setPage} onFailure={message=>{
            setStatus(message);setSaving(items=>items.filter(job=>job.key!==open.key));
          }}/>
        : waiting
        ? <section className="app-loading">{waiting.failed
          ? <PagePlaceholder state="failed" title={waiting.failed.existing?.title ?? host(waiting.failed.source)} host={host(waiting.failed.source)}
            message={waiting.failed.message} action={<PillButton variant="filled" icon={<RefreshIcon/>} onClick={()=>{
              const {source,existing}=waiting.failed!;setImporting(false);setUrl('');void startImport(source,existing);
            }}>Try again</PillButton>}/>
          : waiting.entry
          ? <PagePlaceholder state="opening" title={waiting.entry.title} host={waiting.entry.kind==='pdf'?'PDF':host(waiting.entry.source)}/>
          : (job=>job && <PagePlaceholder state="importing" title={job.title} host={host(job.source)}/>)(saving.find(item=>item.key===waiting.job))}
        </section>
        : !loading && !entries.length && !saving.length && !canvases.length && <section className="app-empty">
          <div className="wc-surface app-empty-card">
            <h1>Import a public article or PDF</h1>
            <p>Paste a link to save the page. Then select any passage to comment, and ask your AI assistant to reply.</p>
            {importing ? importField : <div className="app-empty-actions">
              <PillButton variant="filled" icon={<PlusIcon/>} onClick={()=>setImporting(true)}>Import a link</PillButton>
              <PillButton icon={<CanvasIcon/>} onClick={()=>void newCanvas()}>New canvas</PillButton>
            </div>}
            {importError && <p className="app-error" role="alert">{importError}</p>}
          </div>
        </section>}
    </main>
    {saving.filter(job=>job.snapshot && job.key!==shownJob.current).map(job=><BackgroundImport key={job.key} job={job} db={db} owner={owner}
      onSaved={(capture,saved,snapshot)=>imported(job.key,capture,saved,snapshot)} onFailed={error=>importFailed(job.key,error)}/>)}
    {current && view==='summary' && <SummaryView key={current.id} db={db} owner={owner} page={current.id} title={current.title}
      source={open!.snapshot.source} shareLink={shareLink(current.id)} comments={comments} onCopy={text=>void copy(text)} onError={setStatus} topInset={topControls}/>}
    {current && <ViewTabs label="View" className="app-tabs" value={view} onChange={showView} options={[
      {value:'page',label:'Page'},{value:'summary',label:'Summary',icon:<SparkleIcon size="sm"/>},
    ]}/>}
    {store && page && current && view==='page' && <PageComments key={open!.key} adapter={adapter} prepare={prepare} store={store} source={open!.snapshot.source} alwaysShowPill topInset={topControls} covered={phone && drawerOpen}/>}
    {fullBar && <div className="app-topbar" aria-hidden="true"/>}
    {current && (phone
      ? <div className="app-actions app-actions-compact">
        <IconButton label="Page actions" aria-haspopup="menu" aria-expanded={pageMenu} onClick={()=>setPageMenu(shown=>!shown)}>
          <MoreIcon size="lg"/></IconButton>
        {copied && <span className="app-copied wc-surface" role="status">Link copied</span>}
      </div>
      : <PillGroup label="Page actions" className="app-actions">
        <PillLink href={current.source} icon={<ExternalIcon size="sm"/>}>Live page</PillLink>
        <PillButton variant="filled" onClick={()=>void copy(shareLink(current.id))}>{copied?'Copied':'Share'}</PillButton>
      </PillGroup>)}
    {current && pageMenu && <Menu label="Page actions" className="app-menu app-page-menu">
      <MenuItem icon={<LinkIcon/>} onClick={()=>{setPageMenu(false);void copy(shareLink(current.id));}}>Copy share link</MenuItem>
      <MenuItem icon={<OpenIcon/>} onClick={()=>{setPageMenu(false);open_(current.source);}}>Open live page</MenuItem>
    </Menu>}
    {openCanvasEntry && <PillGroup label="Canvas actions" className="app-canvas-actions">
      <span className="app-canvas-title" title={openCanvasEntry.title}>{openCanvasEntry.title}</span>
      <PillButton variant="filled" icon={<SparkleIcon size="sm"/>} onClick={()=>void copy(canvasLink(openCanvasEntry.id))}
        title="Copy this canvas's link, then paste it to Claude, ChatGPT or Gemini and ask for changes">{copied?'Copied':'Copy link for AI'}</PillButton>
    </PillGroup>}
    {status && <p className="app-toast wc-surface" role="alert">{status}
      <IconButton label="Dismiss" variant="quiet" size="sm" onClick={()=>setStatus('')}><CloseIcon size="sm"/></IconButton></p>}
    <HoverDrawer label="My pages" button="My Pages" status={drawerStatus} onOpenChange={shown=>{setDrawerOpen(shown);if (shown) refreshActivity();}}
      keepOpen={!!menu || importing || !!renaming || !!removeTarget || !!renamingFolder || !!creating || !!drag || !!removeCanvasTarget} footer={<>
      {importField}
      {canvasButton}
      {importError && entries.length>0 && <p className="wc-drawer-error" role="alert">{importError}</p>}
      <button type="button" className="app-sign-out" onClick={()=>void db.auth.signOut()}>Sign out</button>
    </>}>
      <div className="wc-tree" data-drop={dropOn==='' || undefined}
        onDragEnter={hoverDrop} onDragOver={hoverDrop}
        onDragLeave={event=>{if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropOn(null);}}
        onDrop={event=>{
          const place=dropTarget(event);
          event.preventDefault();
          if (drag && place!==null) void moveTo(drag,place || null);
          endDrag();
        }}>
        {newRows.map(job=><DocumentRow key={job.key} id={'library-import-'+job.key} title={job.title} kind={job.kind} host={host(job.source)}
          status="saving" current={shownJob.current===job.key && !canvasId}
          onOpen={()=>{if (shownJob.current!==job.key || canvasId) showJob(job);}} onMenu={()=>{}}/>)}
        {level(null,0)}
        {!entries.length && !canvases.length && !newRows.length && !folders.length && !creating && !loading
          && <p className="wc-drawer-empty">Imported documents and canvases appear here.</p>}
      </div>
    </HoverDrawer>
    {menu?.move && (()=>{
      const item:Movable=menu.entry ? {type:'page',id:menu.entry.id} : {type:'folder',id:menu.folder!.id};
      const here=menu.entry ? placeOf(menu.entry) : menu.folder!.parent;
      const name=menu.entry?.title ?? menu.folder!.name;
      const choice=(folder:string|null)=>{setMenu(null);void moveTo(item,folder);};
      return <Menu label={'Move '+name} className="app-menu app-move-menu" style={{left:menu.left,top:menu.top,maxHeight:innerHeight-menu.top-8}} header={<>
        <p className="wc-menu-title">Move to</p>
        <p>{name}</p>
      </>}>
        <MenuItem disabled={here===null} onClick={()=>choice(null)}>
          Top level{here===null && <CheckIcon size="sm" className="wc-menu-check"/>}</MenuItem>
        {places().filter(({folder})=>item.type==='page' || canMove(item,folder.id) && item.id!==folder.id).map(({folder,depth})=><MenuItem key={folder.id} icon={<FolderIcon/>} className="wc-menu-folder" style={indent(depth)}
          disabled={here===folder.id}
          onClick={()=>choice(folder.id)}>{folder.name}{here===folder.id && <CheckIcon size="sm" className="wc-menu-check"/>}</MenuItem>)}
        <MenuDivider/>
        <MenuItem icon={<FolderPlusIcon/>} onClick={()=>{setMenu(null);setCreating({parent:null,value:'',move:item});}}>New folder</MenuItem>
      </Menu>;
    })()}
    {menu?.folder && !menu.move && <Menu label={'Actions for folder '+menu.folder.name} className="app-menu" style={{left:menu.left,top:menu.top}} header={
      <p className="wc-menu-title">{menu.folder.name}</p>}>
      <MenuItem icon={<FolderPlusIcon/>} onClick={()=>{const folder=menu.folder!;setMenu(null);
        setOpenFolders(known=>new Set([...known,folder.id]));setCreating({parent:folder.id,value:''});}}>New folder inside</MenuItem>
      <MenuItem icon={<PencilIcon/>} onClick={()=>{setRenamingFolder({id:menu.folder!.id,value:menu.folder!.name});setMenu(null);}}>Rename</MenuItem>
      <MenuItem icon={<MoveIcon/>} onClick={()=>setMenu({...menu,move:true})}>Move to…</MenuItem>
      <MenuDivider/>
      <MenuItem icon={<TrashIcon/>} danger detail="What it holds moves up a level" onClick={()=>{const folder=menu.folder!;setMenu(null);void deleteFolder(folder);}}>
        Remove folder</MenuItem>
    </Menu>}
    {menu?.canvas && <Menu label={'Actions for '+menu.canvas.title} className="app-menu" style={{left:menu.left,top:menu.top}} header={<>
      <p className="wc-menu-title">{menu.canvas.title}</p>
      <p>Canvas · Created {savedOn(menu.canvas.createdAt)}</p>
      {menu.canvas.aiEdit && <p>Edited by {menu.canvas.aiEdit.agent}</p>}
    </>}>
      <MenuItem icon={<LinkIcon/>} detail="Paste it to your AI assistant and ask for changes"
        onClick={()=>{void copy(canvasLink(menu.canvas!.id));setMenu(null);}}>Copy link for AI</MenuItem>
      <MenuItem icon={<PencilIcon/>} onClick={()=>{setRenaming({id:menu.canvas!.id,value:menu.canvas!.title});setMenu(null);}}>Rename</MenuItem>
      <MenuDivider/>
      <MenuItem icon={<TrashIcon/>} danger onClick={()=>{setRemoveCanvasTarget(menu.canvas!);setMenu(null);}}>Delete canvas</MenuItem>
    </Menu>}
    {menu?.entry && !menu.move && <Menu label={'Actions for '+menu.entry.title} className="app-menu" style={{left:menu.left,top:menu.top}} header={<>
      <p className="wc-menu-title">{menu.entry.title}</p>
      <p>{host(menu.entry.source)} · Saved {savedOn(menu.entry.importedAt)}</p>
      <p>{summary(activity.get(menu.entry.id))}</p>
    </>}>
      <MenuItem icon={<OpenIcon/>} onClick={()=>{open_(menu.entry.source);setMenu(null);}}>Open live page</MenuItem>
      <MenuItem icon={<LinkIcon/>} onClick={()=>{void copy(shareLink(menu.entry.id));setMenu(null);}}>Copy share link</MenuItem>
      <MenuItem icon={<PencilIcon/>} onClick={()=>{setRenaming({id:menu.entry!.id,value:menu.entry!.title});setMenu(null);}}>Rename</MenuItem>
      <MenuItem icon={<MoveIcon/>} onClick={()=>setMenu({...menu,move:true})}>Move to…</MenuItem>
      <MenuItem icon={<RefreshIcon/>} detail="Re-captures the page and keeps your threads"
        disabled={savingIds.has(menu.entry.id)}
        onClick={()=>{const entry=menu.entry;setMenu(null);void startImport(entry.source,entry);}}>Save a fresh copy</MenuItem>
      <MenuDivider/>
      <MenuItem icon={<TrashIcon/>} danger onClick={()=>{setRemoveTarget(menu.entry);setMenu(null);}}>Remove from library</MenuItem>
    </Menu>}
    {removeTarget && <RemoveSourceDialog entry={removeTarget} onCancel={()=>setRemoveTarget(null)}
      onRemove={()=>removeSource(removeTarget)}/>}
    {removeCanvasTarget && <RemoveSourceDialog entry={removeCanvasTarget} detail="The drawing is deleted for good."
      onCancel={()=>setRemoveCanvasTarget(null)} onRemove={()=>deleteCanvas(removeCanvasTarget)}/>}
  </div>;
}

// An import that finished while another page was open. Its page is laid out unseen, so the browser
// can save what it shows, and its row turns into a saved document.
function BackgroundImport({job,db,owner,onSaved,onFailed}:{job:Saving;db:SupabaseClient;owner:string;
  onSaved:(capture:Capture,saved:{page_id:string},snapshot:Snapshot)=>void;onFailed:(error:unknown)=>void;
}) {
  const [page,setPage]=useState<ReadyPage|null>(null);
  const done=useRef({onSaved,onFailed});
  done.current={onSaved,onFailed};
  const snapshot=job.snapshot!;
  useEffect(()=>{
    if (!page) return;
    let live=true;
    void (async()=>{
      const capture=await page.capture();
      const {page:saved,snapshot:stored}=await saveLibrarySnapshot(db,owner,capture,snapshot);
      if (live) done.current.onSaved(capture,saved,stored);
    })().catch(error=>{if (live) done.current.onFailed(error);});
    return ()=>{live=false;};
  },[page,snapshot,db,owner]);
  return <div className="app-page app-page-background" aria-hidden="true" inert>
    {snapshot.kind==='html'
      ? <ArticleView snapshot={snapshot} onReady={setPage}/>
      : <PdfView snapshot={snapshot} onReady={setPage} onFailure={message=>done.current.onFailed(Error(message))}/>}
  </div>;
}

function open_(url:string) { window.open(url,'_blank','noopener,noreferrer'); }

createRoot(document.getElementById('app')!).render(<LibraryApp/>);
