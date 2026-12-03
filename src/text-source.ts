// Text documents: Markdown a person writes or pastes, saved as a library page like an import.
// They need an address like every page. The reserved .invalid name never resolves, so nothing
// ever fetches it, and the drawer and menus can tell a text document from a web page.
export const textSourcePrefix='https://text.web-comments.invalid/';
export const isTextSource=(url:string|undefined)=>!!url?.startsWith(textSourcePrefix);
export const newTextSource=()=>textSourcePrefix+crypto.randomUUID();

// The first heading, or else the first line, names a new text document.
export function textTitle(markdown:string) {
  const heading=/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(markdown)?.[1];
  const line=heading ?? markdown.split('\n').find(each=>each.trim())?.trim() ?? '';
  const plain=line.replace(/[*_`~[\]]|\(https?:\/\/[^)]*\)/g,'').replace(/^[-+>#\d.\s]+/,'').trim();
  return plain.length>80 ? plain.slice(0,77).trimEnd()+'…' : plain || 'Untitled text';
}
