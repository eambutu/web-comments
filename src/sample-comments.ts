import type { CommentStore } from './comment-store';
import { aiRequest, type Message, type Thread } from './model';

// In-memory comments for the playground. "Preview replies" plays the assistant.
export function sampleComments():CommentStore {
  const threads:Thread[] = [];
  const messages:Message[] = [];
  const listeners = new Set<()=>void>();
  const page = {page_id:crypto.randomUUID(),version_id:crypto.randomUUID()};
  const now = () => new Date().toISOString();
  const notify = () => { for (const refresh of listeners) refresh(); };

  return {
    async read() { return {threads:threads.map(thread=>({...thread})),messages:messages.map(message=>({...message}))}; },
    async save() { return page; },
    subscribe(refresh) {
      listeners.add(refresh);
      return ()=>{listeners.delete(refresh);};
    },
    async add({thread,anchor,body,id,askAi=true}) {
      if (messages.some(message => message.id === id)) return;
      let target = threads.find(item => item.id === thread);
      if (!thread && anchor) {
        target = {id:crypto.randomUUID(),version_id:page.version_id,anchor,resolved:false,created_at:now(),seen_at:now()};
        threads.push(target);
      }
      if (!target) throw new Error('Select text in the sample article first.');
      setResolved(target.id,false);
      messages.push({id,thread_id:target.id,body,role:'user',question:askAi,reply_to:null,created_at:now()});
    },
    async resolve(thread,state) { setResolved(thread,state);notify(); },
    async setAiRequest(id,state) {
      const message = messages.find(item => item.id === id && item.role === 'user');
      if (!message) throw new Error('Comment not found.');
      message.question = state;
      notify();
    },
    async markSeen(id) {
      const thread = threads.find(item => item.id === id);
      if (thread) thread.seen_at = now();
    },
    async previewReplies() {
      for (const thread of threads) {
        const request = aiRequest(thread,messages);
        if (!request?.requested) continue;
        const body = /evaporat|shade|canop/i.test(thread.anchor.exact)
          ? 'In “How trees cool a street,” shade blocks direct sunlight and evaporation uses heat from the surrounding air. Both processes help keep the sidewalk cooler.'
          : 'The field notes suggest walking the same route at midday and in the late afternoon. Comparing where people wait tells you where shade would help most.';
        messages.push({id:crypto.randomUUID(),thread_id:thread.id,role:'assistant',body,question:false,reply_to:request.message.id,
          created_at:now(),agent:'Claude',chat_url:null});
      }
      notify();
    },
  };

  function setResolved(thread:string,state:boolean) {
    const index = threads.findIndex(item => item.id === thread);
    if (index < 0) throw new Error('Thread not found.');
    threads[index] = {...threads[index],resolved:state};
  }
}
