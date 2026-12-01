// Margin notes drawn by a page script ("sidenotes", as on LessWrong or Tufte-style
// blogs). The script copies each footnote next to its marker in the right margin and
// the stylesheet hides the end-of-post list, so without scripts the notes vanish.
// This recreates them with CSS alone: each note floats into the margin from its
// marker's line, notes stack without overlapping, and windows too narrow for the
// margin show the footnote list instead.
const number=(script:string,name:string,fallback:number)=>Number(script.match(new RegExp('\\b'+name+'\\s*=\\s*(\\d+)'))?.[1] ?? fallback);

export function renderSidenotes(document:Document) {
  const script=Array.from(document.querySelectorAll('script:not([src])'),node=>node.textContent ?? '')
    .find(code=>code.includes('sidenote') && /sup\.fnref\s*>\s*a\[href\^=["']#fn-["']\]/.test(code));
  if (!script) return false;
  const refs=Array.from(document.querySelectorAll('sup.fnref > a[href^="#fn-"]'));
  const css=Array.from(document.querySelectorAll('style'),node=>node.textContent ?? '').join('\n');
  // The script measures the text column. Here it is the publisher's centered column width.
  const column=Number(css.match(/(?:^|[}\s])\.text\s*\{[^}]*max-width\s*:\s*(\d+)px/)?.[1]);
  const notes:Element[]=[];
  for (const ref of refs) {
    const item=document.getElementById(ref.getAttribute('href')!.slice(1));
    if (!item) continue;
    const content=item.cloneNode(true) as Element;
    content.querySelectorAll('.fnback').forEach(node=>node.remove());
    const note=document.createElement('span');
    note.setAttribute('class','sidenote');
    note.setAttribute('data-wc-sidenote','');
    const label=document.createElement('span');
    label.setAttribute('class','sn-num');
    label.textContent=ref.textContent ?? '';
    note.append(label,...Array.from(content.childNodes));
    ref.parentElement!.after(note);
    notes.push(note);
  }
  if (!notes.length) return false;
  const style=document.createElement('style');
  if (column>0) {
    const gap=number(script,'GAP',60),width=number(script,'W',250),min=number(script,'MIN',180);
    const room=`calc((100vw - ${column}px) / 2 - ${gap+24}px)`;
    // The script turns margin notes on when every note gets at least MIN pixels.
    const threshold=column+2*(gap+24+min);
    style.textContent=`@media (min-width:${threshold}px){[data-wc-sidenote].sidenote{display:block;position:relative;float:right;clear:right;`+
      `width:min(${width}px, ${room});margin:-3px calc(-1 * (${gap}px + min(${width}px, ${room}))) 14px 0}}`+
      `@media (max-width:${threshold-0.02}px){[data-wc-sidenote].sidenote{display:none}.footnotes{display:block !important}}`;
  } else {
    style.textContent='[data-wc-sidenote].sidenote{display:none}.footnotes{display:block !important}';
  }
  (document.head ?? document.body).append(style);
  return true;
}
