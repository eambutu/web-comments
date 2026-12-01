import type { SupabaseClient } from '@supabase/supabase-js';
import { archivePath, isArticleArchive, maxArchiveBytes, videoPath, type ArticleArchive, type ReadArchiveVideo } from '../shared/article-archive';
import { hash } from './model';
import { upload } from './client';

export type SavedArchive={
  bundle:ArticleArchive;
  digest:string;
  file:Blob;
  path?:string;
  // Set when the import server kept these exact bytes and can store them itself.
  held?:boolean;
  readVideo:ReadArchiveVideo;
};

export { archivePath };

function videoReader(db:SupabaseClient,owner:string):ReadArchiveVideo {
  return async video=>{
    const {data,error}=await db.storage.from('web-comments').download(videoPath(owner,video.digest));
    if (error) throw error;
    return data;
  };
}

export async function prepareArchive(bundle:ArticleArchive,db:SupabaseClient,owner:string,heldDigest?:string):Promise<SavedArchive> {
  const serialized=JSON.stringify(bundle);
  const digest=await hash(serialized);
  return {bundle,digest,file:new Blob([serialized],{type:'application/json'}),held:heldDigest===digest,readVideo:videoReader(db,owner)};
}

// Ask the import server to store the layout it kept, which saves uploading megabytes
// from the browser. Any failure falls back to the browser upload.
async function storeHeld(db:SupabaseClient,fingerprint:string,archive:SavedArchive) {
  if (!archive.held) return false;
  archive.held=false;
  try {
    const {data:{session}}=await db.auth.getSession();
    if (!session) return false;
    const response=await fetch('/api/import/archive',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
      body:JSON.stringify({digest:archive.digest,fingerprint}),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function storeArchive(db:SupabaseClient,owner:string,fingerprint:string,archive:SavedArchive) {
  const path=archivePath(owner,fingerprint);
  if (archive.path!==path) {
    if (!await storeHeld(db,fingerprint,archive)) await upload(db,path,archive.file);
    archive.path=path;
  }
}

export async function loadArchive(db:SupabaseClient,owner:string,fingerprint:string) {
  const path=archivePath(owner,fingerprint);
  const {data:file,error}=await db.storage.from('web-comments').download(path);
  if (error) throw error;
  if (file.size>2*maxArchiveBytes) throw new Error('The saved layout is too large to open.');
  const serialized=await file.text();
  const bundle:unknown=JSON.parse(serialized);
  if (!isArticleArchive(bundle)) throw new Error('The saved layout has an unsupported format.');
  return {bundle,file,digest:await hash(serialized),path,readVideo:videoReader(db,owner)};
}
