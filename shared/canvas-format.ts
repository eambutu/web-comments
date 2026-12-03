// The simple shape format an assistant uses to read and edit a canvas over MCP.
// It follows the "focused shape" format of tldraw's agent starter kit (MIT,
// https://github.com/tldraw/tldraw/tree/main/templates/agent), adapted to run
// on stored snapshots without a live editor: coordinates are page coordinates,
// text is plain text, and arrows bind to the shapes named in fromId and toId.
import {
  createTLSchema, toRichText, type TLRecord, type TLShape, type TLShapeId, type TLBinding, type TLPageId,
} from '@tldraw/tlschema';
import { getIndexAbove, getIndexBelow, type IndexKey } from '@tldraw/utils';
import { z } from 'zod';

export const canvasColors = ['black','grey','light-violet','violet','blue','light-blue','yellow','orange','green','light-green','light-red','red','white'] as const;
export const canvasFills = ['none','tint','background','solid','pattern'] as const;
export const canvasSizes = ['s','m','l','xl'] as const;
const geoTypes = {
  rectangle:'rectangle',ellipse:'ellipse',triangle:'triangle',diamond:'diamond',hexagon:'hexagon',pill:'oval',cloud:'cloud',
  'x-box':'x-box','check-box':'check-box',heart:'heart',pentagon:'pentagon',octagon:'octagon',star:'star',
  'parallelogram-right':'rhombus','parallelogram-left':'rhombus-2',trapezoid:'trapezoid',
  'fat-arrow-right':'arrow-right','fat-arrow-left':'arrow-left','fat-arrow-up':'arrow-up','fat-arrow-down':'arrow-down',
} as const;
type GeoType = keyof typeof geoTypes;
const geoNames = Object.keys(geoTypes) as [GeoType,...GeoType[]];
const fillToTldraw = {none:'none',solid:'lined-fill',background:'semi',tint:'solid',pattern:'pattern'} as const;
const fillFromTldraw: Record<string,typeof canvasFills[number]> = {none:'none',fill:'solid','lined-fill':'solid',semi:'background',solid:'tint',pattern:'pattern'};

const coordinate = z.number().finite().min(-1e6).max(1e6);
const length = z.number().finite().min(1).max(1e5);
const shapeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe('Your own short ID for the shape, such as "box1". Reuse it to update or connect the shape.');
const color = z.enum(canvasColors);
const text = z.string().max(5000);
const note = z.string().max(500).describe('Optional private note about the shape for later edits; not shown on the canvas.');

const geoShape = z.object({
  _type:z.enum(geoNames),shapeId,x:coordinate,y:coordinate,w:length,h:length,
  color:color.optional(),fill:z.enum(canvasFills).optional(),text:text.optional(),
  textAlign:z.enum(['start','middle','end']).optional(),size:z.enum(canvasSizes).optional(),note:note.optional(),
});
const textShape = z.object({
  _type:z.literal('text'),shapeId,x:coordinate.describe('Left edge'),y:coordinate.describe('Top edge'),text,
  color:color.optional(),size:z.enum(canvasSizes).optional(),textAlign:z.enum(['start','middle','end']).optional(),
  maxWidth:length.nullable().optional().describe('Wrap text at this width. Leave out or null to size the text to fit.'),note:note.optional(),
});
const noteShape = z.object({
  _type:z.literal('note'),shapeId,x:coordinate,y:coordinate,text:text.optional(),color:color.optional(),
  size:z.enum(canvasSizes).optional(),note:note.optional(),
}).describe('A 200 × 200 sticky note.');
const arrowShape = z.object({
  _type:z.literal('arrow'),shapeId,x1:coordinate,y1:coordinate,x2:coordinate,y2:coordinate,
  fromId:z.string().nullable().optional().describe('shapeId the arrow starts from; it stays attached when that shape moves'),
  toId:z.string().nullable().optional().describe('shapeId the arrow points to'),
  text:text.optional(),color:color.optional(),bend:z.number().finite().min(-1e4).max(1e4).optional(),
  size:z.enum(canvasSizes).optional(),note:note.optional(),
});
const lineShape = z.object({
  _type:z.literal('line'),shapeId,x1:coordinate,y1:coordinate,x2:coordinate,y2:coordinate,color:color.optional(),
  size:z.enum(canvasSizes).optional(),note:note.optional(),
});
const frameShape = z.object({
  _type:z.literal('frame'),shapeId,x:coordinate,y:coordinate,w:length,h:length,name:z.string().max(300).optional(),note:note.optional(),
}).describe('A titled frame drawn behind other shapes, for grouping an area.');

export const creatableShape = z.discriminatedUnion('_type',[geoShape,textShape,noteShape,arrowShape,lineShape,frameShape]);
export type CreatableShape = z.infer<typeof creatableShape>;
export const canvasAction = z.discriminatedUnion('_type',[
  z.object({_type:z.literal('create'),shape:creatableShape}),
  z.object({_type:z.literal('update'),shape:z.object({shapeId:z.string(),_type:z.string().optional()}).catchall(z.unknown())
    .describe('shapeId plus only the fields to change, using the same fields as create. _type can change only between geo types, such as rectangle to ellipse.')}),
  z.object({_type:z.literal('move'),shapeId:z.string(),x:coordinate,y:coordinate}).describe('Move a shape so its top-left corner is at x, y'),
  z.object({_type:z.literal('delete'),shapeId:z.string()}),
]);
export type CanvasAction = z.infer<typeof canvasAction>;

export type ReadShape = Record<string,unknown> & {_type:string;shapeId:string};
export type CanvasDocument = {store:Record<string,TLRecord>;schema:unknown};

const schema = createTLSchema();
const pageId = 'page:page' as TLPageId;

export function emptyCanvas(): CanvasDocument {
  return {schema:schema.serialize(),store:{
    'document:document':{id:'document:document',typeName:'document',gridSize:10,name:'',meta:{}} as TLRecord,
    [pageId]:{id:pageId,typeName:'page',name:'Page 1',index:'a1',meta:{}} as TLRecord,
  }};
}

// Brings a stored snapshot to this server's tldraw schema version.
export function migrateCanvas(document:CanvasDocument|null): CanvasDocument {
  if (!document) return emptyCanvas();
  const result = schema.migrateStoreSnapshot(document as Parameters<typeof schema.migrateStoreSnapshot>[0]);
  if (result.type!=='success') throw new Error('This canvas was saved by a newer version of the editor. Ask the person to reload the canvas, then try again.');
  return {store:result.value as Record<string,TLRecord>,schema:schema.serialize()};
}

const simpleId = (id:string) => id.replace(/^shape:/,'');
const tlId = (id:string) => ('shape:'+id) as TLShapeId;
export function plainText(richText:unknown): string {
  const node = richText as {type?:string;text?:string;content?:unknown[]}|undefined;
  if (!node) return '';
  if (node.type==='text') return node.text ?? '';
  if (node.type==='hardBreak') return '\n';
  const parts = (node.content ?? []).map(plainText);
  return node.type==='doc' ? parts.join('\n') : parts.join('');
}

function firstPage(store:Record<string,TLRecord>) {
  const pages = Object.values(store).filter(record=>record.typeName==='page').sort((a,b)=>((a as {index:string}).index<(b as {index:string}).index?-1:1));
  return (pages[0]?.id ?? pageId) as TLPageId;
}
function shapesOf(store:Record<string,TLRecord>) {
  return Object.values(store).filter((record):record is TLShape=>record.typeName==='shape');
}
function bindingsOf(store:Record<string,TLRecord>) {
  return Object.values(store).filter((record):record is TLBinding=>record.typeName==='binding');
}
// Page position of a shape's origin, following frames and groups (rotation ignored).
function pageOrigin(store:Record<string,TLRecord>,shape:TLShape): {x:number;y:number} {
  const parent = store[shape.parentId] as TLShape|undefined;
  if (!parent || parent.typeName!=='shape') return {x:shape.x,y:shape.y};
  const origin = pageOrigin(store,parent);
  return {x:origin.x+shape.x,y:origin.y+shape.y};
}
function size(shape:TLShape): {w:number;h:number} {
  const props = shape.props as Record<string,unknown>;
  if (shape.type==='note') return {w:200*((props.scale as number) ?? 1),h:(200+((props.growY as number) ?? 0))*((props.scale as number) ?? 1)};
  if (typeof props.w==='number' && typeof props.h==='number') return {w:props.w,h:props.h+((props.growY as number) ?? 0)};
  if (shape.type==='text') return {w:(props.w as number) ?? 100,h:40};
  return {w:0,h:0};
}
function center(store:Record<string,TLRecord>,shape:TLShape) {
  const origin = pageOrigin(store,shape);
  const box = size(shape);
  return {x:Math.round(origin.x+box.w/2),y:Math.round(origin.y+box.h/2)};
}
const round = (value:number) => Math.round(value*10)/10;

// Every shape on the first page, in drawing order, in the simple format.
export function readCanvas(document:CanvasDocument): ReadShape[] {
  const store = document.store;
  const bindings = bindingsOf(store);
  const shapes = shapesOf(store).sort((a,b)=>a.index<b.index?-1:a.index>b.index?1:0);
  return shapes.map(shape=>{
    const props = shape.props as Record<string,any>;
    const {x,y} = pageOrigin(store,shape);
    const base = {shapeId:simpleId(shape.id),...(shape.meta?.note ? {note:shape.meta.note as string} : {})};
    switch (shape.type) {
      case 'geo': {
        const type = (Object.entries(geoTypes).find(([,geo])=>geo===props.geo)?.[0] ?? 'rectangle');
        return {_type:type,...base,x:round(x),y:round(y),w:round(props.w),h:round(props.h+(props.growY ?? 0)),color:props.color,
          fill:fillFromTldraw[props.fill] ?? 'none',text:plainText(props.richText),textAlign:props.align?.replace('-legacy',''),size:props.size};
      }
      case 'text':
        return {_type:'text',...base,x:round(x),y:round(y),text:plainText(props.richText),color:props.color,size:props.size,
          textAlign:props.textAlign,maxWidth:props.autoSize?null:round(props.w)};
      case 'note':
        return {_type:'note',...base,x:round(x),y:round(y),text:plainText(props.richText),color:props.color,size:props.size};
      case 'arrow': {
        const ends = {start:{x:x+props.start.x,y:y+props.start.y},end:{x:x+props.end.x,y:y+props.end.y}} as Record<string,{x:number;y:number}>;
        const attached: Record<string,string|null> = {start:null,end:null};
        for (const binding of bindings) {
          if (binding.fromId!==shape.id || binding.type!=='arrow') continue;
          const target = store[binding.toId] as TLShape|undefined;
          const terminal = (binding.props as {terminal:'start'|'end'}).terminal;
          if (!target) continue;
          attached[terminal] = simpleId(target.id);
          ends[terminal] = center(store,target);
        }
        return {_type:'arrow',...base,x1:round(ends.start.x),y1:round(ends.start.y),x2:round(ends.end.x),y2:round(ends.end.y),
          fromId:attached.start,toId:attached.end,text:plainText(props.richText),color:props.color,bend:props.bend ? -props.bend : 0,size:props.size};
      }
      case 'line': {
        const points = Object.values(props.points as Record<string,{index:string;x:number;y:number}>).sort((a,b)=>a.index<b.index?-1:1);
        const first = points[0] ?? {x:0,y:0}, last = points[points.length-1] ?? first;
        return {_type:'line',...base,x1:round(x+first.x),y1:round(y+first.y),x2:round(x+last.x),y2:round(y+last.y),color:props.color,size:props.size};
      }
      case 'frame':
        return {_type:'frame',...base,x:round(x),y:round(y),w:round(props.w),h:round(props.h),name:props.name};
      default: {
        const box = size(shape);
        return {_type:shape.type==='draw'||shape.type==='highlight'?shape.type:'unknown',...(shape.type==='draw'||shape.type==='highlight'?{}:{subType:shape.type}),
          ...base,x:round(x),y:round(y),...(box.w?{w:round(box.w),h:round(box.h)}:{}),
          ...(typeof props.color==='string'?{color:props.color}:{})};
      }
    }
  });
}

type Draft = {store:Record<string,TLRecord>;page:TLPageId};
function highestIndex(draft:Draft) {
  let top: IndexKey|null = null;
  for (const shape of shapesOf(draft.store)) if (shape.parentId===draft.page && (!top || shape.index>top)) top = shape.index;
  return top;
}
function lowestIndex(draft:Draft) {
  let bottom: IndexKey|null = null;
  for (const shape of shapesOf(draft.store)) if (shape.parentId===draft.page && (!bottom || shape.index<bottom)) bottom = shape.index;
  return bottom;
}
function existing(draft:Draft,id:string) {
  const shape = draft.store[tlId(id)];
  if (!shape || shape.typeName!=='shape') throw new Error(`No shape with shapeId "${id}" on this canvas. Read the canvas again for current IDs.`);
  return shape as TLShape;
}
const sizeOr = (value:string|undefined,fallback='m') => value ?? fallback;

function toRecord(draft:Draft,shape:CreatableShape,previous?:TLShape): {record:TLShape;bindings:TLBinding[]} {
  const id = tlId(shape.shapeId);
  const prevProps = (previous?.props ?? {}) as Record<string,any>;
  // A shape keeps its parent and position in drawing order when updated.
  const parentId = previous?.parentId ?? draft.page;
  const parentOrigin = previous ? (()=>{const origin = pageOrigin(draft.store,previous);return {x:origin.x-previous.x,y:origin.y-previous.y};})() : {x:0,y:0};
  const common = {id,typeName:'shape' as const,parentId,index:previous?.index ?? (shape._type==='frame' && lowestIndex(draft) ? getIndexBelow(lowestIndex(draft)) : getIndexAbove(highestIndex(draft))),rotation:previous?.rotation ?? 0,
    isLocked:previous?.isLocked ?? false,opacity:previous?.opacity ?? 1,meta:{...(previous?.meta ?? {}),...(shape.note!==undefined?{note:shape.note}:{})}};
  const at = (x:number,y:number) => ({x:x-parentOrigin.x,y:y-parentOrigin.y});
  const font = prevProps.font ?? 'draw';
  switch (shape._type) {
    case 'text':
      return {bindings:[],record:{...common,...at(shape.x,shape.y),type:'text',props:{
        color:shape.color ?? prevProps.color ?? 'black',size:sizeOr(shape.size,prevProps.size),font,
        textAlign:shape.textAlign ?? prevProps.textAlign ?? 'start',w:shape.maxWidth ?? prevProps.w ?? 200,
        richText:toRichText(shape.text),scale:prevProps.scale ?? 1,autoSize:shape.maxWidth==null,
      }} as TLShape};
    case 'note':
      return {bindings:[],record:{...common,...at(shape.x,shape.y),type:'note',props:{
        color:shape.color ?? prevProps.color ?? 'yellow',labelColor:prevProps.labelColor ?? 'black',size:sizeOr(shape.size,prevProps.size),font,
        fontSizeAdjustment:prevProps.fontSizeAdjustment ?? 1,align:prevProps.align ?? 'middle',verticalAlign:prevProps.verticalAlign ?? 'middle',
        growY:0,url:prevProps.url ?? '',richText:toRichText(shape.text ?? ''),scale:prevProps.scale ?? 1,textLastEditedBy:null,
      }} as TLShape};
    case 'frame':
      return {bindings:[],record:{...common,...at(shape.x,shape.y),type:'frame',props:{
        w:shape.w,h:shape.h,name:shape.name ?? prevProps.name ?? '',color:prevProps.color ?? 'black',
      }} as TLShape};
    case 'line': {
      const x = Math.min(shape.x1,shape.x2), y = Math.min(shape.y1,shape.y2);
      return {bindings:[],record:{...common,...at(x,y),type:'line',props:{
        color:shape.color ?? prevProps.color ?? 'black',dash:prevProps.dash ?? 'draw',size:sizeOr(shape.size,prevProps.size),
        spline:prevProps.spline ?? 'line',scale:prevProps.scale ?? 1,
        points:{a1:{id:'a1',index:'a1' as IndexKey,x:shape.x1-x,y:shape.y1-y},a2:{id:'a2',index:'a2' as IndexKey,x:shape.x2-x,y:shape.y2-y}},
      }} as TLShape};
    }
    case 'arrow': {
      const x = Math.min(shape.x1,shape.x2), y = Math.min(shape.y1,shape.y2);
      const record = {...common,...at(x,y),type:'arrow',props:{
        kind:prevProps.kind ?? 'arc',labelColor:prevProps.labelColor ?? 'black',color:shape.color ?? prevProps.color ?? 'black',
        fill:prevProps.fill ?? 'none',dash:prevProps.dash ?? 'draw',size:sizeOr(shape.size,prevProps.size),
        arrowheadStart:prevProps.arrowheadStart ?? 'none',arrowheadEnd:prevProps.arrowheadEnd ?? 'arrow',font,
        start:{x:shape.x1-x,y:shape.y1-y},end:{x:shape.x2-x,y:shape.y2-y},bend:-(shape.bend ?? 0),
        richText:toRichText(shape.text ?? ''),labelPosition:prevProps.labelPosition ?? 0.5,scale:prevProps.scale ?? 1,
        elbowMidPoint:prevProps.elbowMidPoint ?? 0.5,
      }} as TLShape;
      const bindings: TLBinding[] = [];
      for (const [terminal,target] of [['start',shape.fromId],['end',shape.toId]] as const) {
        if (!target) continue;
        const to = existing(draft,target);
        if (to.type==='arrow') throw new Error('An arrow can only attach to a shape that is not an arrow.');
        bindings.push({id:`binding:${shape.shapeId}-${terminal}` as TLBinding['id'],typeName:'binding',type:'arrow',fromId:id,toId:to.id,meta:{},
          props:{terminal,normalizedAnchor:{x:0.5,y:0.5},isExact:false,isPrecise:false,snap:'none'}} as TLBinding);
      }
      return {record,bindings};
    }
    default: {
      const geo = shape as z.infer<typeof geoShape>;
      return {bindings:[],record:{...common,...at(geo.x,geo.y),type:'geo',props:{
        geo:geoTypes[geo._type],dash:prevProps.dash ?? 'draw',url:prevProps.url ?? '',w:geo.w,h:geo.h,growY:0,scale:prevProps.scale ?? 1,
        flipX:prevProps.flipX ?? false,flipY:prevProps.flipY ?? false,labelColor:prevProps.labelColor ?? 'black',
        color:geo.color ?? prevProps.color ?? 'black',fill:geo.fill ? fillToTldraw[geo.fill] : prevProps.fill ?? 'none',
        size:sizeOr(geo.size,prevProps.size),font,align:geo.textAlign ?? prevProps.align ?? 'middle',
        verticalAlign:prevProps.verticalAlign ?? 'middle',richText:toRichText(geo.text ?? ''),
      }} as TLShape};
    }
  }
}

function validate(record:TLRecord) {
  try {
    schema.validateRecord(null as never,record,'createRecord',null);
  } catch (error) {
    const shape = record.typeName==='shape' ? ` for shape "${simpleId(record.id)}"` : '';
    throw new Error(`Invalid canvas change${shape}: ${error instanceof Error ? error.message : 'the record did not validate'}.`);
  }
}

function removeShape(draft:Draft,id:TLShapeId) {
  for (const shape of shapesOf(draft.store)) if (shape.parentId===id) removeShape(draft,shape.id);
  for (const binding of bindingsOf(draft.store)) if (binding.fromId===id || binding.toId===id) delete draft.store[binding.id];
  delete draft.store[id];
}

// Applies an assistant's actions to a snapshot. Throws on the first invalid action, leaving the input unchanged.
export function applyCanvasActions(input:CanvasDocument,actions:CanvasAction[]) {
  const document = migrateCanvas(structuredClone(input));
  const draft:Draft = {store:document.store,page:firstPage(document.store)};
  const summary = {created:0,updated:0,moved:0,deleted:0};
  actions.forEach((action,position)=>{
    try {
      if (action._type==='delete') {
        removeShape(draft,existing(draft,action.shapeId).id);
        summary.deleted++;
        return;
      }
      if (action._type==='move') {
        const shape = existing(draft,action.shapeId);
        const current = readCanvas({store:{...draft.store},schema:null}).find(item=>item.shapeId===action.shapeId)!;
        const left = typeof current.x==='number' ? current.x : Math.min(current.x1 as number,current.x2 as number);
        const top = typeof current.y==='number' ? current.y : Math.min(current.y1 as number,current.y2 as number);
        const moved = {...shape,x:shape.x+(action.x-left),y:shape.y+(action.y-top)} as TLShape;
        validate(moved);
        draft.store[shape.id] = moved;
        summary.moved++;
        return;
      }
      let shape: CreatableShape;
      let previous: TLShape|undefined;
      if (action._type==='update') {
        previous = existing(draft,action.shape.shapeId as string);
        const current = readCanvas({store:draft.store,schema:null}).find(item=>item.shapeId===action.shape.shapeId)!;
        const wanted = (action.shape._type as string|undefined) ?? current._type;
        const geo = (type:string) => type in geoTypes;
        if (wanted!==current._type && !(geo(wanted) && geo(current._type))) throw new Error(`Shape "${current.shapeId}" is a ${current._type}; delete it and create a ${wanted} instead.`);
        const merged = Object.fromEntries(Object.entries({...current,...action.shape,_type:wanted}).filter(([,value])=>value!==undefined));
        const parsed = creatableShape.safeParse(merged);
        if (!parsed.success) throw new Error(`Shape "${current.shapeId}" cannot be updated this way: ${parsed.error.issues.map(issue=>issue.path.join('.')+' '+issue.message).join('; ')}`);
        shape = parsed.data;
      } else {
        shape = action.shape;
        if (draft.store[tlId(shape.shapeId)]) throw new Error(`shapeId "${shape.shapeId}" is already used. Pick a new ID or use an update action.`);
      }
      const {record,bindings} = toRecord(draft,shape,previous);
      validate(record);
      for (const binding of bindings) validate(binding);
      if (shape._type==='arrow') for (const binding of bindingsOf(draft.store)) if (binding.fromId===record.id) delete draft.store[binding.id];
      draft.store[record.id] = record;
      for (const binding of bindings) draft.store[binding.id] = binding;
      summary[action._type==='update'?'updated':'created']++;
    } catch (error) {
      throw new Error(`Action ${position+1} (${action._type}): ${error instanceof Error ? error.message : 'failed'}`);
    }
  });
  return {document,summary};
}
