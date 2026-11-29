import type { SupabaseClient } from '@supabase/supabase-js';

// Snapshot paths are immutable and content-addressed. Concurrent saves may find
// that another request already uploaded the same object.
export async function upload(db:SupabaseClient,path:string,content:Blob|Uint8Array,contentType?:string) {
  const bucket=db.storage.from('web-comments');
  const {error}=await bucket.upload(path,content,contentType?{upsert:false,contentType}:{upsert:false});
  if (error && !(await bucket.exists(path)).data) throw error;
}
