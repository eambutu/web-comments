import type { SupabaseClient } from '@supabase/supabase-js';
import type { CommentStore } from './comment-store';
import type { Message, Thread } from './model';

// The page summary an assistant wrote (wc_summaries), and the prompt it will use next time.
export type Summary = {
  id:string;page_id:string;version_id:string;body:string;prompt:string;
  agent:string|null;chat_url:string|null;created_at:string;
};
export type SummaryState = {
  current:Summary|null;
  // A new summary was asked for after the current one (or there is none yet).
  requested:boolean;
  // The account's own prompt, or null for the default.
  customPrompt:string|null;
};

export async function loadSummary(db:SupabaseClient,owner:string,page:string):Promise<SummaryState> {
  const [summary,pageRow,settings]=await Promise.all([
    db.from('wc_summaries').select('*').eq('page_id',page).order('created_at',{ascending:false}).order('id').limit(1).maybeSingle(),
    db.from('wc_pages').select('summary_requested_at').eq('id',page).maybeSingle(),
    db.from('wc_summary_settings').select('prompt').eq('owner',owner).maybeSingle(),
  ]);
  for (const result of [summary,pageRow,settings]) if (result.error) throw result.error;
  const current=summary.data as Summary|null;
  const asked=pageRow.data?.summary_requested_at as string|null|undefined;
  return {current,requested:!current || (!!asked && asked>current.created_at),customPrompt:settings.data?.prompt ?? null};
}

// An empty prompt restores the default.
export async function saveSummaryPrompt(db:SupabaseClient,prompt:string) {
  const {error}=await db.rpc('wc_set_summary_prompt',{prompt});
  if (error) throw error;
}
export async function requestSummary(db:SupabaseClient,page:string) {
  const {error}=await db.rpc('wc_request_summary',{page});
  if (error) throw error;
}

// Comments on the summary use the page's comment store, restricted to threads on any of its summaries.
// New threads quote the current summary.
export function summaryComments(db:SupabaseClient,base:CommentStore,summary:Summary):CommentStore {
  async function readAll<T>(table:'wc_threads'|'wc_messages'):Promise<T[]> {
    const rows:T[]=[];
    for (let offset=0; ; offset+=500) {
      let query=db.from(table).select('*').eq('page_id',summary.page_id);
      if (table==='wc_threads') query=query.not('summary_id','is',null);
      const {data,error}=await query.order('created_at').order('id').range(offset,offset+499);
      if (error) throw error;
      rows.push(...data as T[]);
      if (data.length<500) return rows;
    }
  }
  return {
    ...base,
    async read() {
      const [threads,messages]=await Promise.all([readAll<Thread>('wc_threads'),readAll<Message>('wc_messages')]);
      const ids=new Set(threads.map(thread=>thread.id));
      return {threads,messages:messages.filter(message=>ids.has(message.thread_id))};
    },
    save:async()=>({page_id:summary.page_id,version_id:summary.version_id}),
    async add(input) {
      if (input.thread) return base.add(input);
      const {error}=await db.rpc('wc_add_summary_comment',{page:summary.page_id,summary:summary.id,
        selection:input.anchor,message:input.body,message_id:input.id,ask_ai:input.askAi ?? true});
      if (error) throw error;
    },
  };
}
