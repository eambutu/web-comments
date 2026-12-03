import type { SupabaseClient } from '@supabase/supabase-js';
import { plainArticleHtml } from '../shared/article-text';
import { isArticleArchive } from '../shared/article-archive';
import { sanitizeArticle } from './article-sanitizer';
import { loadArchive, prepareArchive, storeArchive, type SavedArchive } from './archive-storage';
import { saveCapture } from './client';
import type { SavedPage } from './comment-store';
import { captureFingerprint, hash, type Capture } from './model';

export type Entry = {
  id:string;title:string;source:string;kind:'html'|'pdf';importedAt:string;
  // The captured title, shown when a person clears a rename.
  capturedTitle?:string;complete?:boolean;
  // The folder holding it, or null at the top level.
  folder?:string|null;
};
// A folder in the drawer. Folders hold documents and other folders; later file types get their own folder column.
export type Folder = {id:string;name:string;parent:string|null};
// Per-document comment state for the drawer, from wc_library_activity.
export type Activity = {open:number;pending:number;waiting:boolean;responding:boolean;unseenReply:boolean};
type SavedArticle={
  page:SavedPage;contentHash:string;fingerprint:string;text:()=>Promise<string>;
};
export type Snapshot = {
  title:string;source:string;
} & (
  {kind:'html';html:string;complete:boolean;note:string;
    archive?:SavedArchive;archiveError?:string;saved?:SavedArticle}
  | {kind:'pdf';bytes:Blob;path?:string}
);

type Version={
  title:string;kind:Entry['kind'];complete:boolean;extraction_note:string;pdf_path:string|null;
  fingerprint:string;content_hash:string;inline_text:string|null;text_path:string|null;
};
type JoinedEntry={
  page_id:string;folder_id?:string|null;version_id:string;imported_at:string;owner:string;title:string|null;
  wc_pages:{source_url:string};wc_versions:Version;snapshot_html:string|null;
};

export async function listLibrary(db:SupabaseClient, owner:string) {
  const items:Entry[]=[];
  for (let offset=0; ; offset+=500) {
    const {data,error}=await db.from('wc_library').select('page_id,imported_at,title,folder_id,wc_pages!inner(source_url),wc_versions!inner(title,kind,complete)').eq('owner',owner)
      .order('imported_at',{ascending:false}).order('page_id').range(offset,offset+499);
    if (error) throw error;
    for (const row of data as unknown as JoinedEntry[]) {
      items.push({id:row.page_id,source:row.wc_pages.source_url,title:row.title || row.wc_versions.title,
        capturedTitle:row.wc_versions.title,kind:row.wc_versions.kind,importedAt:row.imported_at,complete:row.wc_versions.complete,folder:row.folder_id ?? null});
    }
    if (data.length<500) return items;
  }
}

export async function removeLibraryEntry(db:SupabaseClient,owner:string,id:string) {
  const {error}=await db.from('wc_library').delete().eq('owner',owner).eq('page_id',id);
  if (error) throw error;
}

// An empty title restores the captured one.
export async function renameLibraryEntry(db:SupabaseClient,owner:string,id:string,title:string) {
  const value=title.trim().slice(0,300) || null;
  const {data,error}=await db.from('wc_library').update({title:value}).eq('owner',owner).eq('page_id',id).select('page_id');
  if (error) throw error;
  if (!data?.length) throw new Error('This document is unavailable in your library.');
}

export async function listFolders(db:SupabaseClient,owner:string) {
  const {data,error}=await db.from('wc_folders').select('id,name,parent_id').eq('owner',owner).order('name');
  if (error) throw error;
  return (data as {id:string;name:string;parent_id:string|null}[]).map(row=>({id:row.id,name:row.name,parent:row.parent_id}) as Folder);
}
const folderName=(name:string)=>name.trim().slice(0,120) || 'Untitled folder';
export async function createFolder(db:SupabaseClient,owner:string,name:string,parent:string|null) {
  const {data,error}=await db.from('wc_folders').insert({owner,name:folderName(name),parent_id:parent}).select('id,name,parent_id').single();
  if (error) throw error;
  return {id:data.id,name:data.name,parent:data.parent_id} as Folder;
}
export async function updateFolder(db:SupabaseClient,owner:string,id:string,change:{name?:string;parent?:string|null}) {
  const values:{name?:string;parent_id?:string|null}={};
  if (change.name!==undefined) values.name=folderName(change.name);
  if (change.parent!==undefined) values.parent_id=change.parent;
  const {data,error}=await db.from('wc_folders').update(values).eq('owner',owner).eq('id',id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('This folder is unavailable.');
}
// Removing a folder moves what it held up one level.
export async function removeFolder(db:SupabaseClient,id:string) {
  const {error}=await db.rpc('wc_remove_folder',{folder:id});
  if (error) throw error;
}
export async function moveLibraryEntry(db:SupabaseClient,owner:string,id:string,folder:string|null) {
  const {data,error}=await db.from('wc_library').update({folder_id:folder}).eq('owner',owner).eq('page_id',id).select('page_id');
  if (error) throw error;
  if (!data?.length) throw new Error('This document is unavailable in your library.');
}

export async function libraryActivity(db:SupabaseClient) {
  const {data,error}=await db.rpc('wc_library_activity');
  if (error) throw error;
  const result=new Map<string,Activity>();
  for (const row of (data ?? []) as {page_id:string;open_threads:number;pending_threads:number;waiting:boolean;responding:boolean;unseen_reply:boolean}[]) {
    result.set(row.page_id,{open:row.open_threads,pending:row.pending_threads,waiting:row.waiting,
      responding:row.responding,unseenReply:row.unseen_reply});
  }
  return result;
}

// Selection offsets belong to the pinned version. Large text objects are fetched
// only when a capture needs them, so a view can still open while Storage is offline.
function versionText(db:SupabaseClient,owner:string,version:Version) {
  let pending:Promise<string>|undefined;
  async function read() {
    let text=version.inline_text;
    if (text==null) {
      if (version.text_path!==owner+'/'+version.content_hash+'.txt') throw Error('The saved article text is unavailable.');
      const {data,error}=await db.storage.from('web-comments').download(version.text_path);
      if (error) throw error;
      text=await data.text();
    }
    if (await hash(text)!==version.content_hash) throw Error('The saved text did not match this document version.');
    return text;
  }
  return ()=>pending ??= read().catch(error=>{pending=undefined;throw error;});
}

export async function loadSnapshot(db:SupabaseClient,id:string):Promise<Snapshot> {
  const {data,error}=await db.from('wc_library').select('owner,version_id,snapshot_html,wc_pages!inner(source_url),'+
    'wc_versions!inner(title,kind,complete,extraction_note,pdf_path,fingerprint,content_hash,inline_text,text_path)').eq('page_id',id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('This document is unavailable in your library.');
  const row=data as unknown as JoinedEntry;
  const version=row.wc_versions;
  const source=row.wc_pages.source_url;
  if (version.kind==='pdf') {
    if (!version.pdf_path) throw new Error('There is no saved PDF for this document.');
    const {data:bytes,error:downloadError}=await db.storage.from('web-comments').download(version.pdf_path);
    if (downloadError) throw downloadError;
    return {kind:'pdf',source,title:version.title,bytes,path:version.pdf_path};
  }
  const markup=row.snapshot_html ?? '';
  const saved={page:{page_id:id,version_id:row.version_id},contentHash:version.content_hash,
    fingerprint:version.fingerprint,text:versionText(db,row.owner,version)};
  // The stored markup is a text fallback, or Reader markup for versions saved before
  // the Reader was retired. It is shown only when the saved layout cannot be opened.
  const snapshot:Snapshot={kind:'html',source,title:version.title,html:sanitizeArticle(markup),
    complete:version.complete,note:version.extraction_note,saved};
  const fingerprint=(digest?:string)=>captureFingerprint(saved.contentHash,snapshot,markup,digest);
  if (await fingerprint()===saved.fingerprint) return snapshot;
  try {
    const archive=await loadArchive(db,row.owner,saved.fingerprint);
    if (await fingerprint(archive.digest)===saved.fingerprint) snapshot.archive=archive;
    else snapshot.archiveError='The saved layout did not match this document version.';
  } catch { snapshot.archiveError='The saved layout could not be loaded. Reopen this document to retry.'; }
  return snapshot;
}

export async function fetchSnapshot(db:SupabaseClient,url:string):Promise<Snapshot> {
  const {data:{session}}=await db.auth.getSession();
  if (!session) throw new Error('Sign in to import a document.');
  const response=await fetch('/api/import',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
    body:JSON.stringify({url}),
  });
  if (!response.ok) {
    const problem=await response.json().catch(()=>null);
    throw new Error(problem?.error ?? 'Could not import this document.');
  }
  if (response.headers.get('content-type')?.includes('application/pdf')) {
    const source=response.headers.get('x-web-comments-source');
    if (!source) throw new Error('The import did not return a source URL.');
    return {kind:'pdf',source,title:'PDF document',bytes:await response.blob()};
  }
  const {url:source,title,html,complete,note,archive,archiveDigest}=await response.json();
  return {kind:'html',source,title,html:sanitizeArticle(html),complete,note,
    archive:isArticleArchive(archive)?await prepareArchive(archive,db,session.user.id,
      typeof archiveDigest==='string'?archiveDigest:undefined):undefined};
}

export async function saveLibrarySnapshot(db:SupabaseClient,owner:string,capture:Capture,snapshot:Snapshot) {
  if (snapshot.kind==='pdf') return {page:await saveCapture(db,owner,capture,{snapshotHtml:null}),snapshot};
  const contentHash=await hash(capture.text);
  const markup=plainArticleHtml(capture.text);
  const fingerprint=await captureFingerprint(contentHash,capture,markup,snapshot.archive?.digest);
  if (snapshot.archive) await storeArchive(db,owner,fingerprint,snapshot.archive);
  const page=await saveCapture(db,owner,capture,{snapshotHtml:markup,identity:{contentHash,fingerprint}});
  const saved:SavedArticle={page,contentHash,fingerprint,text:async()=>capture.text};
  return {page,snapshot:{...snapshot,saved,complete:capture.complete,note:capture.note}};
}

// Favicons for the drawer, keyed by page URL. Each browser keeps them for a week, so the
// server is asked only about new documents. A missing icon (null) is asked again after a day.
const iconKey='web-comments-icons';
type StoredIcon={icon:string|null;at:number};
function storedIcons():Record<string,StoredIcon> {
  try { return JSON.parse(localStorage.getItem(iconKey) ?? '{}') ?? {}; } catch { return {}; }
}
export function cachedIcons(urls:string[]) {
  const stored=storedIcons(),now=Date.now(),found=new Map<string,string|null>(),missing:string[]=[];
  for (const url of new Set(urls)) {
    const entry=stored[url];
    if (entry && now-entry.at<(entry.icon?7:1)*86400000) found.set(url,entry.icon);
    else missing.push(url);
  }
  return {found,missing};
}
export async function fetchIcons(db:SupabaseClient,urls:string[]) {
  const {data:{session}}=await db.auth.getSession();
  if (!session || !urls.length) return new Map<string,string|null>();
  const response=await fetch('/api/icons',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},body:JSON.stringify({urls})});
  if (!response.ok) return new Map<string,string|null>();
  const {icons}=await response.json() as {icons:Record<string,string|null>};
  const result=new Map<string,string|null>();
  const stored=storedIcons(),now=Date.now();
  for (const url of urls) {
    const icon=typeof icons[url]==='string' && icons[url]!.startsWith('data:image/') ? icons[url] : null;
    result.set(url,icon);
    stored[url]={icon,at:now};
  }
  try { localStorage.setItem(iconKey,JSON.stringify(stored)); } catch {}
  return result;
}
