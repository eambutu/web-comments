import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

// A canvas row in the drawer. The document itself loads only when the canvas opens.
export type CanvasEntry = {
  id:string;title:string;updatedAt:string;createdAt:string;revision:number;
  // The assistant that edited the canvas since the person last opened it.
  aiEdit:{agent:string;at:string}|null;
  // The folder holding it, or null at the top level.
  folder:string|null;
};
export type CanvasDocument = {store:Record<string,unknown>;schema:unknown};
export type StoredCanvas = {id:string;title:string;revision:number;document:CanvasDocument|null};

type Row = {id:string;title:string;updated_at:string;created_at:string;revision:number;ai_edited_by:string|null;ai_edited_at:string|null;seen_at:string|null;folder_id?:string|null};
const columns = 'id,title,updated_at,created_at,revision,ai_edited_by,ai_edited_at,seen_at';
// Until the canvas folders migration runs, canvases list without a folder.
let folderColumn = ',folder_id';
function entry(row:Row):CanvasEntry {
  const unseen = row.ai_edited_by && row.ai_edited_at && (!row.seen_at || row.ai_edited_at>row.seen_at);
  return {id:row.id,title:row.title,updatedAt:row.updated_at,createdAt:row.created_at,revision:row.revision,
    aiEdit:unseen ? {agent:row.ai_edited_by!,at:row.ai_edited_at!} : null,folder:row.folder_id ?? null};
}

export async function listCanvases(db:SupabaseClient,owner:string) {
  const list = () => db.from('wc_canvases').select(columns+folderColumn).eq('owner',owner).order('updated_at',{ascending:false}).limit(500);
  let {data,error} = await list();
  if (error && folderColumn && /folder_id/.test(error.message)) {folderColumn='';({data,error}=await list());}
  if (error) throw error;
  return (data as unknown as Row[]).map(entry);
}
export async function moveCanvas(db:SupabaseClient,owner:string,id:string,folder:string|null) {
  const {data,error} = await db.from('wc_canvases').update({folder_id:folder}).eq('owner',owner).eq('id',id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('This canvas is unavailable in your library.');
}
export async function createCanvas(db:SupabaseClient,title?:string) {
  const {data,error} = await db.rpc('wc_create_canvas',{title:title ?? null});
  if (error) throw error;
  const {data:row,error:readError} = await db.from('wc_canvases').select(columns).eq('id',data as string).single();
  if (readError) throw readError;
  return entry(row as Row);
}
export async function renameCanvas(db:SupabaseClient,owner:string,id:string,title:string) {
  const value = title.trim().slice(0,300) || 'Untitled canvas';
  const {data,error} = await db.from('wc_canvases').update({title:value}).eq('owner',owner).eq('id',id).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('This canvas is unavailable in your library.');
  return value;
}
export async function removeCanvas(db:SupabaseClient,owner:string,id:string) {
  const {error} = await db.from('wc_canvases').delete().eq('owner',owner).eq('id',id);
  if (error) throw error;
}
export async function loadCanvas(db:SupabaseClient,id:string):Promise<StoredCanvas> {
  const {data,error} = await db.from('wc_canvases').select('id,title,revision,document').eq('id',id).single();
  if (error) throw error;
  return data as StoredCanvas;
}
export class CanvasConflict extends Error {}
export async function saveCanvas(db:SupabaseClient,id:string,document:CanvasDocument,base:number) {
  const {data,error} = await db.rpc('wc_save_canvas',{canvas:id,document,base_revision:base});
  if (error?.message?.startsWith('Canvas changed')) throw new CanvasConflict(error.message);
  if (error) throw error;
  return data as number;
}
export async function saveCanvasPreview(db:SupabaseClient,id:string,preview:string,revision:number) {
  const {error} = await db.rpc('wc_set_canvas_preview',{canvas:id,preview,preview_revision:revision});
  if (error) throw error;
}
export async function markCanvasSeen(db:SupabaseClient,id:string) {
  const {error} = await db.rpc('wc_mark_canvas_seen',{canvas:id});
  if (error) throw error;
}

// Calls back with each changed canvas row of this account, including the assistant's edits.
export function watchCanvases(db:SupabaseClient,owner:string,changed:(row:CanvasEntry|{id:string;removed:true})=>void) {
  const channel:RealtimeChannel = db.channel('wc-canvases-'+owner+'-'+crypto.randomUUID())
    .on('postgres_changes',{event:'*',schema:'public',table:'wc_canvases',filter:'owner=eq.'+owner},payload=>{
      if (payload.eventType==='DELETE') changed({id:(payload.old as {id:string}).id,removed:true});
      else changed(entry(payload.new as Row));
    }).subscribe();
  return () => { void db.removeChannel(channel); };
}
