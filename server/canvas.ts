import type { SupabaseClient } from '@supabase/supabase-js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { applyCanvasActions, canvasAction, emptyCanvas, migrateCanvas, readCanvas, type CanvasAction, type CanvasDocument } from '../shared/canvas-format';

export const canvasInstructions = [
  'Canvases are drawings (tldraw) in the same library. When someone shares a Web Comments /c/ link or asks you to draw on, sketch, diagram or edit a canvas, call get_canvas first (list_canvases finds one by title), then change it with edit_canvas in as few calls as you can.',
  'Use page coordinates: x grows right, y grows down. Lay shapes out on a grid with room between them, keep text short, connect shapes with arrows that name fromId and toId, and give every shape a short readable shapeId.',
  'Look at the image get_canvas returns, when there is one, to check the layout. After editing, tell the person in one line what you changed.',
].join(' ');

const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
export function canvasReference(reference:string,origin:string) {
  const value = reference.trim();
  if (new RegExp(`^${uuidPattern}$`,'i').test(value)) return value.toLowerCase();
  try {
    const link = new URL(value);
    const path = link.pathname.match(new RegExp(`^/c/(${uuidPattern})/?$`,'i'));
    const query = link.pathname==='/library' ? link.searchParams.get('canvas') : null;
    const id = path?.[1] ?? query;
    if (link.origin===origin && id && new RegExp(`^${uuidPattern}$`,'i').test(id)) return id.toLowerCase();
  } catch {}
  throw new Error('Use a Web Comments canvas link (/c/…) or canvas ID.');
}

type CanvasClient = Pick<SupabaseClient,'rpc'>;
async function rpc(db:CanvasClient,name:string,args:Record<string,unknown>) {
  const {data,error} = await db.rpc(name,args);
  if (error?.code==='P0001') throw new Error(error.message);
  if (error) {
    console.error('Canvas database error',name,error.code);
    throw new Error('The canvas database could not complete this operation.');
  }
  return data;
}
type Stored = {canvas_id:string;title:string;revision:number;document:CanvasDocument|null;preview:string|null;preview_revision:number|null};

export async function listCanvases(db:CanvasClient,origin:string) {
  const canvases = await rpc(db,'wc_review_list_canvases',{}) as {canvas_id:string}[];
  return {canvases:canvases.map(canvas=>({...canvas,link:origin+'/c/'+canvas.canvas_id})),instructions:canvasInstructions};
}

export async function getCanvas(db:CanvasClient,origin:string,id:string) {
  const stored = await rpc(db,'wc_review_read_canvas',{p_canvas:id}) as Stored;
  const shapes = readCanvas(migrateCanvas(stored.document));
  const image = stored.preview?.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
  const imageNote = !image ? 'No picture yet: the person has not opened this canvas since it was created.'
    : stored.preview_revision===stored.revision ? 'The image shows the current canvas.'
    : 'The image is from an earlier revision; the shapes list is current.';
  return {
    result:{canvas_id:stored.canvas_id,title:stored.title,revision:stored.revision,link:origin+'/c/'+stored.canvas_id,
      shapes,image:imageNote,instructions:canvasInstructions},
    image:image ? {mimeType:image[1],data:image[2]} : null,
  };
}

const conflict = /^Canvas changed/;
// Applies the actions to the latest snapshot, retrying when the person saves at the same moment.
export async function editCanvas(db:CanvasClient,origin:string,id:string,actions:CanvasAction[],agent:string) {
  for (let attempt=0; ; attempt++) {
    const stored = await rpc(db,'wc_review_read_canvas',{p_canvas:id}) as Stored;
    const {document,summary} = applyCanvasActions(stored.document ?? emptyCanvas(),actions);
    try {
      const revision = await rpc(db,'wc_review_write_canvas',{p_canvas:id,p_document:document,p_base_revision:stored.revision,p_agent:agent}) as number;
      return {canvas_id:id,revision,link:origin+'/c/'+id,...summary,shapes:readCanvas(document),instructions:canvasInstructions};
    } catch (error) {
      if (attempt<3 && error instanceof Error && conflict.test(error.message)) continue;
      throw error;
    }
  }
}

export async function createCanvas(db:CanvasClient,origin:string,title:string,actions:CanvasAction[],agent:string) {
  const id = await rpc(db,'wc_review_create_canvas',{p_title:title,p_agent:agent}) as string;
  return editCanvas(db,origin,id,actions,agent);
}

export function registerCanvasTools(server:McpServer,db:CanvasClient,origin:string) {
  async function run(fn:()=>Promise<unknown>) {
    try {
      return {content:[{type:'text' as const,text:JSON.stringify(await fn())}]};
    } catch (error) {
      return {isError:true,content:[{type:'text' as const,text:JSON.stringify({
        error:error instanceof Error ? error.message : 'The canvas could not complete this operation.',instructions:canvasInstructions,
      })}]};
    }
  }
  const reference = z.string().max(2048).describe('A Web Comments canvas link (/c/…) or canvas ID');
  const agent = z.string().trim().min(1).max(60).describe('Your product name, for example Claude, ChatGPT or Gemini');
  const actions = z.array(canvasAction).min(1).max(200)
    .describe('Applied in order. create adds a shape, update changes the listed fields of a shape, move puts a shape\'s top-left corner at x, y, delete removes a shape and its arrows\' attachments.');

  server.registerTool('list_canvases', {
    description:'List the person\'s canvases (drawings), most recently changed first, with their links.',
    inputSchema:{},annotations:{readOnlyHint:true,openWorldHint:false},
  }, () => run(() => listCanvases(db,origin)));

  server.registerTool('get_canvas', {
    description:'Read a canvas: every shape in a simple format (geo shapes, text, sticky notes, arrows, lines, frames) and, when the person has opened it, a picture of it. Call before edit_canvas.',
    inputSchema:{canvas:reference},annotations:{readOnlyHint:true,openWorldHint:false},
  }, async ({canvas}) => {
    try {
      const {result,image} = await getCanvas(db,origin,canvasReference(canvas,origin));
      return {content:[{type:'text' as const,text:JSON.stringify(result)},
        ...(image ? [{type:'image' as const,data:image.data,mimeType:image.mimeType}] : [])]};
    } catch (error) {
      return run(() => Promise.reject(error));
    }
  });

  server.registerTool('edit_canvas', {
    description:'Draw on a canvas: create, update, move or delete shapes. All actions apply together or not at all; an error names the action to fix. The person sees the change on their canvas at once.',
    inputSchema:{canvas:reference,actions,agent},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  }, ({canvas,actions,agent}) => run(() => editCanvas(db,origin,canvasReference(canvas,origin),actions as CanvasAction[],agent)));

  server.registerTool('create_canvas', {
    description:'Create a new canvas in the person\'s library and draw its first shapes. Use when they ask for a new drawing or diagram without sharing a canvas.',
    inputSchema:{title:z.string().trim().min(1).max(300),actions:actions.optional(),agent},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  }, ({title,actions,agent}) => run(async () => {
    if (actions?.length) return createCanvas(db,origin,title,actions as CanvasAction[],agent);
    const id = await rpc(db,'wc_review_create_canvas',{p_title:title,p_agent:agent}) as string;
    const revision = await rpc(db,'wc_review_write_canvas',{p_canvas:id,p_document:emptyCanvas(),p_base_revision:0,p_agent:agent});
    return {canvas_id:id,revision,link:origin+'/c/'+id,shapes:[],instructions:canvasInstructions};
  }));
}
