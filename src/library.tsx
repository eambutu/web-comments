import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { AccountForm } from './account-form';
import { ArticleView, PdfView, type ReadyPage } from './article-view';
import { errorText, loadConfig, saveCapture, type Config } from './client';
import { savedComments } from './comment-store';
import {
  cachedIcons, fetchIcons, fetchSnapshot, libraryActivity, listLibrary, loadSnapshot, removeLibraryEntry, renameLibraryEntry, saveLibrarySnapshot,
  type Activity, type Entry, type Snapshot,
} from './library-data';
import { RemoveSourceDialog } from './library-source';
import type { Capture } from './model';
import { PageComments } from './page-comments';
import { SummaryView } from './summary-view';
import {
  DocumentRow, ExternalIcon, HoverDrawer, InlineInput, LinkIcon, Menu, MenuDivider, MenuItem, OpenIcon, PencilIcon, PillButton,
  PillGroup, PillLink, PlusIcon, RefreshIcon, TrashIcon, CloseIcon, IconButton, MoreIcon, SparkleIcon, ViewTabs, type Status,
} from './ui';
import '@fontsource-variable/inter';
import './ui/tokens.css';
import './ui/ui.css';
import './content.css';
import './pdf-pages.css';
import './library.css';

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
  return <Workspace key={session.user.id} db={db} owner={session.user.id} origin={config.origin}/>;
}

type OpenDocument = {key:string;snapshot:Snapshot;entry?:Entry};
type Saving = {key:string;title:string;source:string;kind:Entry['kind'];id?:string};
type MenuState = {entry:Entry;top:number;left:number};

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
  if (activity?.waiting) return 'waiting';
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

function Workspace({db,owner,origin}:{db:SupabaseClient;owner:string;origin:string}) {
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
  const [copied,setCopied]=useState(false);
  const [pageMenu,setPageMenu]=useState(false);
  const [drawerOpen,setDrawerOpen]=useState(false);
  const phone=usePhone();
  const [icons,setIcons]=useState<Map<string,string|null>>(new Map());
  // The saved page, or the summary an assistant wrote for it.
  const [view,setView]=useState<'page'|'summary'>(()=>new URLSearchParams(location.search).get('view')==='summary'?'summary':'page');
  const operation=useRef(0);
  const comments=useMemo(()=>savedComments(db,owner),[db,owner]);
  const shareLink=(id:string)=>origin+'/p/'+id;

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

  async function openEntry(entry:Entry) {
    const current=++operation.current;
    setStatus('');
    try {
      const snapshot=await loadSnapshot(db,entry.id);
      if (current!==operation.current) return;
      setPage(null);
      setOpen({key:crypto.randomUUID(),snapshot,entry});
      address(entry.id);
    } catch (error) {
      if (current===operation.current) setStatus(errorText(error));
    }
  }
  useEffect(()=>{
    let live=true;
    void listLibrary(db,owner).then(items=>{
      if (!live) return;
      setEntries(items);
      const params=new URLSearchParams(location.search);
      const previous=params.get('document'),shared=sharedLink(params);
      const entry=items.find(item=>item.id===previous) ?? items[0];
      // A link shared to the installed app from another app's share sheet is imported right away.
      if (shared) {address();void startImport(shared);}
      else if (entry) void openEntry(entry);
      else if (previous) address();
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
      setPage(null);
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
      setEntries(items=>{
        const existing=items.find(entry=>entry.id===item.id);
        const next={...item,title:existing && existing.title!==existing.capturedTitle?existing.title:item.title};
        return [next,...items.filter(entry=>entry.id!==item.id)];
      });
      setOpen({...pending,entry:item,snapshot});
      setSaving(items=>items.filter(job=>job.key!==pending.key));
      address(item.id);
      refreshActivity();
    })().catch(error=>{
      if (!live) return;
      setSaving(items=>items.filter(job=>job.key!==pending.key));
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

  function showMenu(entry:Entry,anchor:HTMLElement) {
    if (menu?.entry.id===entry.id) {setMenu(null);return;}
    refreshActivity();
    const box=anchor.getBoundingClientRect();
    setMenu({entry,left:Math.min(box.right+8,innerWidth-256),top:Math.max(8,Math.min(box.top,innerHeight-340))});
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
  // The closed drawer's button points to work elsewhere: a new reply in another document, or a save in progress.
  const drawerStatus:Status=entries.some(entry=>entry.id!==current?.id && activity.get(entry.id)?.unseenReply) ? 'reply'
    : saving.length ? 'saving' : 'none';
  const importField=importing
    ? <InlineInput label="Link to import" type="url" placeholder="https://…" value={url} onChange={setUrl} autoFocus emphasis
      onSubmit={()=>{const link=url.trim();setUrl('');setImporting(false);void startImport(link);}}
      onCancel={()=>{setImporting(false);setUrl('');setImportError('');}}>
      <button type="submit" className="wc-input-submit">Import</button>
      <IconButton label="Cancel import" variant="quiet" size="sm" onClick={()=>{setImporting(false);setUrl('');setImportError('');}}>
        <CloseIcon size="sm"/>
      </IconButton>
    </InlineInput>
    : <button type="button" className="wc-drawer-import" onClick={()=>setImporting(true)}><PlusIcon/>Import a link</button>;

  return <div className="app">
    <main className="app-page" aria-label={current?.title ?? open?.snapshot.title ?? 'Saved page'}>
      {open
        ? open.snapshot.kind==='html'
          ? <ArticleView key={open.key} snapshot={open.snapshot} onReady={setPage}/>
          : <PdfView key={open.key} snapshot={open.snapshot} onReady={setPage} onFailure={message=>{
            setStatus(message);setSaving(items=>items.filter(job=>job.key!==open.key));
          }}/>
        : !loading && !entries.length && !saving.length && <section className="app-empty">
          <div className="wc-surface app-empty-card">
            <h1>Import a public article or PDF</h1>
            <p>Paste a link to save the page. Then select any passage to comment, and ask your AI assistant to reply.</p>
            {importing ? importField : <PillButton variant="filled" icon={<PlusIcon/>} onClick={()=>setImporting(true)}>Import a link</PillButton>}
            {importError && <p className="app-error" role="alert">{importError}</p>}
          </div>
        </section>}
    </main>
    {current && view==='summary' && <SummaryView key={current.id} db={db} owner={owner} page={current.id} title={current.title}
      source={open!.snapshot.source} shareLink={shareLink(current.id)} comments={comments} onCopy={text=>void copy(text)} onError={setStatus} topInset={topControls}/>}
    {current && <ViewTabs label="View" className="app-tabs" value={view} onChange={showView} options={[
      {value:'page',label:'Page'},{value:'summary',label:'Summary',icon:<SparkleIcon size="sm"/>},
    ]}/>}
    {store && page && current && view==='page' && <PageComments key={open!.key} adapter={adapter} prepare={prepare} store={store} source={open!.snapshot.source} alwaysShowPill topInset={topControls} covered={phone && drawerOpen}/>}
    {current && phone && <div className="app-topbar" aria-hidden="true"/>}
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
    {status && <p className="app-toast wc-surface" role="alert">{status}
      <IconButton label="Dismiss" variant="quiet" size="sm" onClick={()=>setStatus('')}><CloseIcon size="sm"/></IconButton></p>}
    <HoverDrawer label="My pages" button="My Pages" status={drawerStatus} onOpenChange={shown=>{setDrawerOpen(shown);if (shown) refreshActivity();}} keepOpen={!!menu || importing || !!renaming || !!removeTarget} footer={<>
      {importField}
      {importError && entries.length>0 && <p className="wc-drawer-error" role="alert">{importError}</p>}
      <button type="button" className="app-sign-out" onClick={()=>void db.auth.signOut()}>Sign out</button>
    </>}>
      {newRows.map(job=><DocumentRow key={job.key} title={job.title} kind={job.kind} host={host(job.source)} status="saving"
        onOpen={()=>{}} onMenu={()=>{}}/>)}
      {entries.map(entry=>renaming?.id===entry.id
        ? <div key={entry.id} className="app-rename"><InlineInput label="Document name" value={renaming.value} autoFocus emphasis
          onChange={value=>setRenaming({id:entry.id,value})} onSubmit={()=>void rename(entry.id,renaming.value)}
          onCancel={()=>{setRenaming(null);setRenamed(entry.id);}}/></div>
        : <DocumentRow key={entry.id} id={'library-source-'+entry.id} title={entry.title} kind={entry.kind} host={host(entry.source)}
          icon={icons.get(entry.source) ?? undefined}
          current={current?.id===entry.id} autoFocus={renamed===entry.id} menuOpen={menu?.entry.id===entry.id}
          status={statusOf(entry,activity.get(entry.id),savingIds.has(entry.id))}
          onOpen={()=>{if (current?.id!==entry.id) void openEntry(entry);}} onMenu={anchor=>showMenu(entry,anchor)}/>)}
      {!entries.length && !newRows.length && !loading && <p className="wc-drawer-empty">Imported documents appear here.</p>}
    </HoverDrawer>
    {menu && <Menu label={'Actions for '+menu.entry.title} className="app-menu" style={{left:menu.left,top:menu.top}} header={<>
      <p className="wc-menu-title">{menu.entry.title}</p>
      <p>{host(menu.entry.source)} · Saved {savedOn(menu.entry.importedAt)}</p>
      <p>{summary(activity.get(menu.entry.id))}</p>
    </>}>
      <MenuItem icon={<OpenIcon/>} onClick={()=>{open_(menu.entry.source);setMenu(null);}}>Open live page</MenuItem>
      <MenuItem icon={<LinkIcon/>} onClick={()=>{void copy(shareLink(menu.entry.id));setMenu(null);}}>Copy share link</MenuItem>
      <MenuItem icon={<PencilIcon/>} onClick={()=>{setRenaming({id:menu.entry.id,value:menu.entry.title});setMenu(null);}}>Rename</MenuItem>
      <MenuItem icon={<RefreshIcon/>} detail="Re-captures the page and keeps your threads"
        disabled={savingIds.has(menu.entry.id)}
        onClick={()=>{const entry=menu.entry;setMenu(null);void startImport(entry.source,entry);}}>Save a fresh copy</MenuItem>
      <MenuDivider/>
      <MenuItem icon={<TrashIcon/>} danger onClick={()=>{setRemoveTarget(menu.entry);setMenu(null);}}>Remove from library</MenuItem>
    </Menu>}
    {removeTarget && <RemoveSourceDialog entry={removeTarget} onCancel={()=>setRemoveTarget(null)}
      onRemove={()=>removeSource(removeTarget)}/>}
  </div>;
}

function open_(url:string) { window.open(url,'_blank','noopener,noreferrer'); }

createRoot(document.getElementById('app')!).render(<LibraryApp/>);
