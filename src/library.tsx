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
import { isTextSource, newTextSource } from './text-source';
import type { TextDraft } from './text-editor';
import { createCanvas, listCanvases, markCanvasSeen, removeCanvas, renameCanvas, watchCanvases, type CanvasEntry } from './canvas-data';
import type { Capture } from './model';
import { PageComments } from './page-comments';
import { SummaryView } from './summary-view';
import {
  CanvasIcon, CheckIcon, DocumentRow, ExternalIcon, FolderIcon, FolderPlusIcon, FolderRow, HoverDrawer, MoveIcon, InlineInput, LinkIcon, Menu, MenuDivider, MenuItem, OpenIcon, PencilIcon, PillButton,
  PillGroup, PillLink, PlusIcon, RefreshIcon, TextIcon, TrashIcon, CloseIcon, IconButton, MoreIcon, SparkleIcon, ViewTabs, type Status,
} from './ui';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './ui/ui.css';
import './content.css';
import './pdf-pages.css';
import './library.css';

// The tldraw editor loads only when a canvas opens.
const CanvasView=lazy(()=>import('./canvas-view'));
// So does the Markdown editor, when a person writes or edits a text document.
const TextEditor=lazy(()=>import('./text-editor'));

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
type Saving = {key:string;title:string;source:string;kind:Entry['kind'];id?:string};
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
  // The text document being written or edited, when the main area shows the editor.
  const [writing,setWriting]=useState<TextDraft|null>(null);
  const [textBusy,setTextBusy]=useState(false);
  const textDirty=useRef(false);
  const [copied,setCopied]=useState(false);
  const [pageMenu,setPageMenu]=useState(false);
  const [drawerOpen,setDrawerOpen]=useState(false);
  const phone=usePhone();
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

  // Opening something else leaves the editor. Unsaved text is kept only if the person says so.
  function leaveText() {
    if (!writing) return true;
    if (textDirty.current && !confirm('Discard the unsaved text?')) return false;
    textDirty.current=false;
    setWriting(null);
    return true;
  }
  function newText() {
    if (!leaveText()) return;
    operation.current++;
    // The open page unmounts behind the editor, and remounts with a fresh adapter afterwards.
    setStatus('');setCanvasId(null);setPage(null);
    setWriting({key:crypto.randomUUID(),source:newTextSource(),title:'',markdown:''});
    history.replaceState(null,'','/library');
  }
  async function editText(entry:Entry) {
    if (!leaveText()) return;
    const current=++operation.current;
    setStatus('');
    try {
      const shown=open?.entry?.id===entry.id ? open.snapshot : await loadSnapshot(db,entry.id);
      if (current!==operation.current) return;
      const markdown=shown.kind==='html' ? shown.archive?.bundle.markdown : undefined;
      if (markdown===undefined) throw Error('The text of this document could not be loaded.');
      setCanvasId(null);setPage(null);
      setWriting({key:crypto.randomUUID(),source:entry.source,title:entry.title,markdown,entryId:entry.id});
    } catch (error) {
      if (current===operation.current) setStatus(errorText(error));
    }
  }
  // Saving renders the Markdown into a saved layout and sends it down the import path,
  // which captures the text and keeps the threads of earlier versions.
  async function saveText(title:string,markdown:string) {
    const draft=writing!;
    const existing=entries.find(entry=>entry.id===draft.entryId);
    const job:Saving={key:crypto.randomUUID(),title,source:draft.source,kind:'html',id:existing?.id};
    const current=++operation.current;
    setTextBusy(true);
    try {
      const {textSnapshot}=await import('./text-editor');
      const snapshot=await textSnapshot(db,owner,{source:draft.source,title,markdown});
      if (current!==operation.current) return;
      setSaving(items=>[job,...items]);
      textDirty.current=false;
      setWriting(null);setPage(null);setCanvasId(null);
      setOpen({key:job.key,snapshot});
    } catch (error) {
      setStatus('Could not save this text. '+errorText(error));
    } finally {
      setTextBusy(false);
    }
  }
  function openCanvas(id:string) {
    if (!leaveText()) return;
    operation.current++;
    setStatus('');
    setOpen(null);setPage(null);setCanvasId(id);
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

  async function openEntry(entry:Entry,list?:Folder[]) {
    if (!leaveText()) return;
    reveal(entry.folder,list);
    const current=++operation.current;
    setStatus('');
    try {
      const snapshot=await loadSnapshot(db,entry.id);
      if (current!==operation.current) return;
      setPage(null);setCanvasId(null);
      setOpen({key:crypto.randomUUID(),snapshot,entry});
      address(entry.id);
    } catch (error) {
      if (current===operation.current) setStatus(errorText(error));
    }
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

  // Importing shows a Saving row at once, then opens the page and saves what it shows.
  async function startImport(link:string,existing?:Entry) {
    const job:Saving={key:crypto.randomUUID(),title:existing?.title ?? host(link),source:link,kind:existing?.kind ?? 'html',id:existing?.id};
    setSaving(items=>[job,...items]);
    setImportError('');
    const current=++operation.current;
    try {
      const snapshot=await fetchSnapshot(db,link);
      if (current!==operation.current) throw Error('Another document was opened first. Import the link again to save it.');
      setPage(null);setCanvasId(null);
      setOpen({key:job.key,snapshot});
    } catch (error) {
      setSaving(items=>items.filter(item=>item.key!==job.key));
      setImportError(errorText(error));
      if (!existing) {setImporting(true);setUrl(link);}
    }
  }
  const pending=open && !open.entry ? open : null;
  useEffect(()=>{
    if (!page || !pending) return;
    let live=true;
    void (async()=>{
      const capture=await page.capture();
      const {page:saved,snapshot}=await saveLibrarySnapshot(db,owner,capture,pending.snapshot);
      if (!live) return;
      const item:Entry={id:saved.page_id,source:capture.url,title:capture.title,capturedTitle:capture.title,kind:capture.kind,
        importedAt:new Date().toISOString(),complete:capture.complete};
      const text=isTextSource(item.source);
      setEntries(items=>{
        const existing=items.find(entry=>entry.id===item.id);
        // A text document takes the title from its editor, so a rename made in the drawer gives way.
        const renamed=existing && existing.title!==existing.capturedTitle;
        if (text && renamed) void renameLibraryEntry(db,owner,item.id,'').catch(()=>{});
        const next={...item,title:renamed && !text?existing.title:item.title,folder:existing?.folder ?? null};
        return [next,...items.filter(entry=>entry.id!==item.id)];
      });
      setOpen({...pending,entry:item,snapshot});
      setSaving(items=>items.filter(job=>job.key!==pending.key));
      address(item.id);
      refreshActivity();
    })().catch(error=>{
      if (!live) return;
      setSaving(items=>items.filter(job=>job.key!==pending.key));
      const snapshot=pending.snapshot;
      const markdown=snapshot.kind==='html' ? snapshot.archive?.bundle.markdown : undefined;
      if (isTextSource(snapshot.source) && markdown!==undefined) {
        // Nothing is lost: the editor comes back with the text.
        const entry=entries.find(each=>each.source===snapshot.source);
        setOpen(null);setPage(null);
        setWriting({key:crypto.randomUUID(),source:snapshot.source,title:snapshot.title,markdown,entryId:entry?.id});
        setStatus('Could not save this text. '+errorText(error));
        return;
      }
      setImportError(errorText(error));
    });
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
      setOpen(null);setPage(null);address();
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

  const sources=entries.filter(entry=>entry.kind==='html' && !isTextSource(entry.source)).map(entry=>entry.source).join('\n');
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
  // The open page's controls step aside while the editor is up.
  const shown=writing ? undefined : current;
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
  const canvasButton=!importing && <div className="wc-drawer-actions">
    <button type="button" className="wc-drawer-import" onClick={newText}><TextIcon/>New text</button>
    <button type="button" className="wc-drawer-import" onClick={()=>void newCanvas()}><CanvasIcon/>New canvas</button>
  </div>;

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
      } else if (entry) rows.push(<DocumentRow key={entry.id} id={'library-source-'+entry.id} title={entry.title}
        kind={isTextSource(entry.source)?'text':entry.kind} host={isTextSource(entry.source)?undefined:host(entry.source)}
        icon={icons.get(entry.source) ?? undefined} depth={depth} dropFolder={parent ?? ''}
        current={current?.id===entry.id && !canvasId && (!writing || writing.entryId===entry.id)} autoFocus={renamed===entry.id} menuOpen={menuId===entry.id}
        status={statusFor(entry)}
        onOpen={()=>{if (current?.id!==entry.id || canvasId || writing) void openEntry(entry);}} onMenu={anchor=>showMenu({entry},anchor)}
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

  return <div className="app">
    <main className="app-page" aria-label={current?.title ?? open?.snapshot.title ?? 'Saved page'}>
      {writing
        ? <Suspense fallback={<p className="app-canvas-loading" role="status">Opening editor…</p>}>
          <TextEditor key={writing.key} draft={writing} phone={phone} busy={textBusy} onDirty={dirty=>{textDirty.current=dirty;}}
            onSave={(title,markdown)=>void saveText(title,markdown)}
            onCancel={()=>{textDirty.current=false;setWriting(null);if (!open && entries[0]) void openEntry(entries[0]);}}/>
        </Suspense>
        : canvasId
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
        : !loading && !entries.length && !saving.length && !canvases.length && <section className="app-empty">
          <div className="wc-surface app-empty-card">
            <h1>Import a public article or PDF</h1>
            <p>Paste a link to save the page, or write or paste your own text. Then select any passage to comment, and ask your AI assistant to reply.</p>
            {importing ? importField : <div className="app-empty-actions">
              <PillButton variant="filled" icon={<PlusIcon/>} onClick={()=>setImporting(true)}>Import a link</PillButton>
              <PillButton icon={<TextIcon/>} onClick={newText}>Write or paste text</PillButton>
              <PillButton icon={<CanvasIcon/>} onClick={()=>void newCanvas()}>New canvas</PillButton>
            </div>}
            {importError && <p className="app-error" role="alert">{importError}</p>}
          </div>
        </section>}
    </main>
    {shown && view==='summary' && <SummaryView key={shown.id} db={db} owner={owner} page={shown.id} title={shown.title}
      source={open!.snapshot.source} shareLink={shareLink(shown.id)} comments={comments} onCopy={text=>void copy(text)} onError={setStatus} topInset={topControls}/>}
    {shown && <ViewTabs label="View" className="app-tabs" value={view} onChange={showView} options={[
      {value:'page',label:'Page'},{value:'summary',label:'Summary',icon:<SparkleIcon size="sm"/>},
    ]}/>}
    {store && page && shown && view==='page' && <PageComments key={open!.key} adapter={adapter} prepare={prepare} store={store} source={open!.snapshot.source} alwaysShowPill topInset={topControls} covered={phone && drawerOpen}/>}
    {shown && phone && <div className="app-topbar" aria-hidden="true"/>}
    {shown && (phone
      ? <div className="app-actions app-actions-compact">
        <IconButton label="Page actions" aria-haspopup="menu" aria-expanded={pageMenu} onClick={()=>setPageMenu(shown=>!shown)}>
          <MoreIcon size="lg"/></IconButton>
        {copied && <span className="app-copied wc-surface" role="status">Link copied</span>}
      </div>
      : <PillGroup label="Page actions" className="app-actions">
        {isTextSource(shown.source)
          ? <PillButton variant="ghost" icon={<PencilIcon size="sm"/>} onClick={()=>void editText(shown)}>Edit text</PillButton>
          : <PillLink href={shown.source} icon={<ExternalIcon size="sm"/>}>Live page</PillLink>}
        <PillButton variant="filled" onClick={()=>void copy(shareLink(shown.id))}>{copied?'Copied':'Share'}</PillButton>
      </PillGroup>)}
    {shown && pageMenu && <Menu label="Page actions" className="app-menu app-page-menu">
      <MenuItem icon={<LinkIcon/>} onClick={()=>{setPageMenu(false);void copy(shareLink(shown.id));}}>Copy share link</MenuItem>
      {isTextSource(shown.source)
        ? <MenuItem icon={<PencilIcon/>} onClick={()=>{setPageMenu(false);void editText(shown);}}>Edit text</MenuItem>
        : <MenuItem icon={<OpenIcon/>} onClick={()=>{setPageMenu(false);open_(shown.source);}}>Open live page</MenuItem>}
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
        {newRows.map(job=><DocumentRow key={job.key} title={job.title} kind={isTextSource(job.source)?'text':job.kind}
          host={isTextSource(job.source)?undefined:host(job.source)} status="saving"
          onOpen={()=>{}} onMenu={()=>{}}/>)}
        {level(null,0)}
        {!entries.length && !canvases.length && !newRows.length && !folders.length && !creating && !loading
          && <p className="wc-drawer-empty">Imported documents, texts and canvases appear here.</p>}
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
      <p>{isTextSource(menu.entry.source)?'Text':host(menu.entry.source)} · Saved {savedOn(menu.entry.importedAt)}</p>
      <p>{summary(activity.get(menu.entry.id))}</p>
    </>}>
      {isTextSource(menu.entry.source)
        ? <MenuItem icon={<PencilIcon/>} detail="Your threads stay on the text they quote"
          onClick={()=>{const entry=menu.entry!;setMenu(null);void editText(entry);}}>Edit text</MenuItem>
        : <MenuItem icon={<OpenIcon/>} onClick={()=>{open_(menu.entry.source);setMenu(null);}}>Open live page</MenuItem>}
      <MenuItem icon={<LinkIcon/>} onClick={()=>{void copy(shareLink(menu.entry.id));setMenu(null);}}>Copy share link</MenuItem>
      <MenuItem icon={<PencilIcon/>} onClick={()=>{setRenaming({id:menu.entry!.id,value:menu.entry!.title});setMenu(null);}}>Rename</MenuItem>
      <MenuItem icon={<MoveIcon/>} onClick={()=>setMenu({...menu,move:true})}>Move to…</MenuItem>
      {!isTextSource(menu.entry.source) && <MenuItem icon={<RefreshIcon/>} detail="Re-captures the page and keeps your threads"
        disabled={savingIds.has(menu.entry.id)}
        onClick={()=>{const entry=menu.entry;setMenu(null);void startImport(entry.source,entry);}}>Save a fresh copy</MenuItem>}
      <MenuDivider/>
      <MenuItem icon={<TrashIcon/>} danger onClick={()=>{setRemoveTarget(menu.entry);setMenu(null);}}>Remove from library</MenuItem>
    </Menu>}
    {removeTarget && <RemoveSourceDialog entry={removeTarget} onCancel={()=>setRemoveTarget(null)}
      onRemove={()=>removeSource(removeTarget)}/>}
    {removeCanvasTarget && <RemoveSourceDialog entry={removeCanvasTarget} detail="The drawing is deleted for good."
      onCancel={()=>setRemoveCanvasTarget(null)} onRemove={()=>deleteCanvas(removeCanvasTarget)}/>}
  </div>;
}

function open_(url:string) { window.open(url,'_blank','noopener,noreferrer'); }

createRoot(document.getElementById('app')!).render(<LibraryApp/>);
