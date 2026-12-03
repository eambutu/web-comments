// Ranges can span lines and can live inside clipped, independently scrolling panes.
// Rectangles are in the viewport of the range's own window, which can be a same-origin frame.
export function visibleLine(range:Range,last=false):DOMRect|null {
  if (!range.startContainer.isConnected) return null;
  const doc=range.startContainer.ownerDocument!,view=doc.defaultView!;
  let left=0,top=0,right=doc.documentElement.clientWidth,bottom=view.innerHeight;
  for (let node=range.commonAncestorContainer.nodeType===Node.ELEMENT_NODE
    ? range.commonAncestorContainer as Element : range.commonAncestorContainer.parentElement;
    node && node!==doc.documentElement;node=node.parentElement) {
    const style=view.getComputedStyle(node);
    if (style.overflowX==='visible' && style.overflowY==='visible') continue;
    const box=node.getBoundingClientRect();
    if (style.overflowX!=='visible') { left=Math.max(left,box.left);right=Math.min(right,box.right); }
    if (style.overflowY!=='visible') { top=Math.max(top,box.top);bottom=Math.min(bottom,box.bottom); }
  }
  const lines=Array.from(range.getClientRects());
  let row:DOMRect|null=null;
  for (const line of last?lines.reverse():lines) {
    const x=Math.max(left,line.left),y=Math.max(top,line.top);
    const width=Math.min(right,line.right)-x,height=Math.min(bottom,line.bottom)-y;
    if (width<=0 || height<=0) continue;
    // One rendered line can have separate rectangles for links, emphasis or spans.
    if (!row) row=new DOMRect(x,y,width,height);
    else if (Math.min(row.bottom,y+height)-Math.max(row.top,y)>Math.min(row.height,height)/2) {
      const rowLeft=Math.min(row.left,x),rowTop=Math.min(row.top,y);
      row=new DOMRect(rowLeft,rowTop,Math.max(row.right,x+width)-rowLeft,Math.max(row.bottom,y+height)-rowTop);
    } else break;
  }
  return row;
}

export function readingColumn(range:Range) {
  const node=range.startContainer.nodeType===Node.ELEMENT_NODE?range.startContainer as Element:range.startContainer.parentElement;
  return node?.closest('p,li,h1,h2,h3,h4,h5,h6,pre,blockquote,td,th,article,main')?.getBoundingClientRect();
}

// Where a same-origin frame's viewport sits in the top window, and the part of it that is visible.
export function frameOffset(view:Window):{x:number;y:number;clip:DOMRect} {
  const frame=view===view.parent?null:view.frameElement as HTMLElement|null;
  if (!frame) return {x:0,y:0,clip:new DOMRect(-1e6,-1e6,2e6,2e6)};
  const outer=frameOffset(frame.ownerDocument.defaultView!);
  const box=frame.getBoundingClientRect();
  const x=outer.x+box.left+frame.clientLeft,y=outer.y+box.top+frame.clientTop;
  const left=Math.max(outer.clip.left,x),top=Math.max(outer.clip.top,y);
  const right=Math.min(outer.clip.right,x+frame.clientWidth),bottom=Math.min(outer.clip.bottom,y+frame.clientHeight);
  return {x,y,clip:new DOMRect(left,top,Math.max(0,right-left),Math.max(0,bottom-top))};
}
export function translate(rect:DOMRect,view:Window):DOMRect|null {
  const {x,y,clip}=frameOffset(view);
  const moved=new DOMRect(rect.x+x,rect.y+y,rect.width,rect.height);
  if (view===view.top) return moved;
  const left=Math.max(moved.left,clip.left),top=Math.max(moved.top,clip.top);
  const right=Math.min(moved.right,clip.right),bottom=Math.min(moved.bottom,clip.bottom);
  return right>left && bottom>top ? new DOMRect(left,top,right-left,bottom-top) : null;
}

// The thread card sits beside the reading column when there is room, otherwise above or
// below the passage, and inside the band between the page's top and bottom controls.
// All boxes are in top-window coordinates.
export function cardPosition(target:{line:DOMRect;last:DOMRect;column:DOMRect}|null,height:number,preferred=348,
  band:{top:number;bottom:number}={top:8,bottom:window.innerHeight-8}) {
  const gap=8,viewport=document.documentElement.clientWidth;
  let width=Math.min(preferred,viewport-2*gap);
  const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(value,max));
  height=Math.min(height,Math.max(48,band.bottom-band.top));
  let left=viewport-width-gap-12,top=band.bottom-height;
  if (target) {
    const {line,last,column}=target;
    const rightSpace=viewport-column.right-3*gap,leftSpace=column.left-3*gap;
    if (rightSpace>=260) {
      width=Math.min(width,rightSpace);left=column.right+2*gap;top=line.top;
    } else if (leftSpace>=260) {
      width=Math.min(width,leftSpace);left=column.left-width-2*gap;top=line.top;
    } else {
      left=line.left;
      const above=line.top-gap-band.top,below=band.bottom-last.bottom-gap;
      const useBelow=below>=height || (above<height && below>=above);
      // Long threads scroll inside their card so the selected lines remain visible.
      height=Math.min(height,Math.max(96,useBelow?below:above));
      top=useBelow?last.bottom+gap:line.top-height-gap;
    }
  }
  return {left:clamp(left,gap,viewport-width-gap),top:clamp(top,band.top,band.bottom-height),width,height};
}
