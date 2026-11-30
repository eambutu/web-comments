import katex from 'katex';
import type { ArticleAsset, AssetKind } from './public-document';

// Distill-template articles (distill.pub drafts, transformer-circuits.pub) ship
// unrendered custom elements and build their look in the browser: the template script
// injects the layout CSS, renders d-math with KaTeX, numbers d-cite and d-footnote and
// appends the footnote and reference lists. The saved frame runs no scripts, so this
// reproduces that output before the scripts are removed. Hover boxes open with CSS.
type Load=(url:URL,kind:AssetKind)=>Promise<ArticleAsset|null>;
export type DistillResult={rendered:boolean;missing:{url:string;what:string}[]};

const sheetNames=['base','layout','title','byline','article','math','print'];
export const katexStylesheet='https://cdn.jsdelivr.net/npm/katex@'+katex.version+'/dist/katex.min.css';

// Shadow-DOM styles of the template's components, rewritten for light DOM. They are
// inserted before the publisher's stylesheets, so the publisher still overrides them.
const componentCss=`
d-math{display:inline-block;contain:style}
d-math[block]{display:block}
d-cite,d-footnote{position:static}
d-cite{display:inline-block}
d-cite .citation{display:inline;color:hsla(206,90%,20%,.7)}
d-cite .citation-number{cursor:default;white-space:nowrap;font-family:-apple-system,BlinkMacSystemFont,"Roboto",Helvetica,sans-serif;font-size:75%;color:hsla(206,90%,20%,.7);display:inline-block;line-height:1.1em;text-align:center;position:relative;top:-2px;margin:0 2px}
figcaption d-cite .citation-number{font-size:11px;font-weight:normal;top:-2px;line-height:1em}
d-footnote>sup{line-height:1em;font-size:.75em;position:relative;top:-.5em;vertical-align:baseline}
d-footnote>sup>span{color:hsla(206,90%,20%,.7);cursor:default}
d-hover-box{position:absolute;width:100%;left:0;z-index:10000;white-space:normal;text-align:left;font-weight:normal;font-style:normal}
d-hover-box[hidden]{display:none}
d-cite:hover>d-hover-box,d-footnote:hover>d-hover-box{display:block}
d-hover-box>.container{display:block;position:relative;width:704px;max-width:100vw;margin:0 auto}
d-hover-box .panel{display:block;position:absolute;font-size:1rem;line-height:1.5em;top:0;left:0;width:100%;color:rgba(0,0,0,.8);border:1px solid rgba(0,0,0,.1);background-color:rgba(250,250,250,.95);box-shadow:0 0 7px rgba(0,0,0,.1);border-radius:4px;box-sizing:border-box;backdrop-filter:blur(2px);-webkit-backdrop-filter:blur(2px)}
d-hover-box .list{display:block;margin:0;padding:0}
d-hover-box .item{display:block;padding:15px 10px;border-bottom:1px solid rgba(0,0,0,.1)}
d-hover-box .item:last-of-type{border-bottom:none}
d-hover-box .footnote-container{display:block;padding:10px}
d-appendix{contain:layout style;font-size:.8em;line-height:1.7em;margin-top:60px;margin-bottom:0;border-top:1px solid rgba(0,0,0,.1);color:rgba(0,0,0,.5);padding-top:60px;padding-bottom:48px}
d-appendix h3{grid-column:page-start/text-start;font-size:15px;font-weight:500;margin-top:1em;margin-bottom:0;color:rgba(0,0,0,.65)}
d-appendix h3+*{margin-top:1em}
d-appendix ol{padding:0 0 0 15px}
@media (min-width:768px){d-appendix ol{padding:0 0 0 30px;margin-left:-30px}}
d-appendix li{margin-bottom:1em}
d-appendix a{color:rgba(0,0,0,.6)}
d-appendix>*{grid-column:text}
d-appendix>d-footnote-list,d-appendix>d-citation-list,d-appendix>distill-appendix{grid-column:screen}
d-footnote-list{contain:layout style}
d-footnote-list>*{grid-column:text}
d-footnote-list a.footnote-backlink{color:rgba(0,0,0,.3);padding-left:.5em}
d-citation-list{contain:style}
d-citation-list .references{grid-column:text}
d-citation-list .references .title{font-weight:500}
d-front-matter,d-bibliography,d-byline:empty{display:none}
`;

const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>'&#'+char.charCodeAt(0)+';');

// Reads the template's CSS strings, which it concatenates into one style element.
export function templateStyles(script:string) {
  const parts:string[]=[];
  for (const name of sheetNames) {
    const match=script.match(new RegExp('\\b(?:var|let|const) '+name+' = ("(?:[^"\\\\\\n]|\\\\.)*");'));
    if (!match) return null;
    try { parts.push(JSON.parse(match[1])); } catch { return null; }
  }
  // The template has `// comments`, which browsers drop with the declaration they end
  // up in. Removing them keeps the sheet parseable with the same result.
  return parts.join('').replace(/(^|[\s;{}])\/\/[^\n]*/g,'$1');
}

// A small BibTeX reader for the fields the template shows.
export function parseBibtex(source:string) {
  const entries=new Map<string,Record<string,string>>();
  let index=0;
  while ((index=source.indexOf('@',index))!==-1) {
    const head=/^@\s*([a-zA-Z]+)\s*[{(]\s*([^,\s]+)\s*,/.exec(source.slice(index,index+400));
    if (!head) { index++;continue; }
    const type=head[1].toLowerCase();
    let at=index+head[0].length;
    const fields:Record<string,string>={type};
    for (;;) {
      const name=/^\s*([a-zA-Z][\w:-]*)\s*=\s*/.exec(source.slice(at,at+200));
      if (!name) break;
      at+=name[0].length;
      let value='';
      const parts:string[]=[];
      for (;;) {
        const char=source[at];
        if (char==='{') {
          let depth=0,end=at;
          for (;end<source.length;end++) {
            if (source[end]==='\\') { end++;continue; }
            if (source[end]==='{') depth++;
            else if (source[end]==='}' && --depth===0) break;
          }
          parts.push(source.slice(at+1,end));at=end+1;
        } else if (char==='"') {
          let end=at+1,depth=0;
          for (;end<source.length;end++) {
            if (source[end]==='\\') { end++;continue; }
            if (source[end]==='{') depth++;
            else if (source[end]==='}') depth--;
            else if (source[end]==='"' && depth===0) break;
          }
          parts.push(source.slice(at+1,end));at=end+1;
        } else {
          const bare=/^[\w.:-]+/.exec(source.slice(at,at+100));
          if (!bare) break;
          parts.push(bare[0]);at+=bare[0].length;
        }
        const join=/^\s*#\s*/.exec(source.slice(at,at+20));
        if (!join) break;
        at+=join[0].length;
      }
      value=parts.join('');
      fields[name[1].toLowerCase()]=value.replace(/[\t\n ]+/g,' ')
        .replace(/{\\["^`.'acu~Hvs]( )?([a-zA-Z])}/g,(_full,_space,char)=>char)
        .replace(/{\\([a-zA-Z])}/g,(_full,char)=>char)
        .replace(/\\["^`.'acu~Hvs]{?([a-zA-Z])}?/g,'$1')
        .replace(/[{}]/g,'').trim();
      const comma=/^\s*,/.exec(source.slice(at,at+20));
      if (!comma) break;
      at+=comma[0].length;
    }
    if (!entries.has(head[2])) entries.set(head[2],fields);
    index=at;
  }
  return entries;
}

// The template's citation formats, with every value escaped.
type Entry=Record<string,string>;
function authorString(entry:Entry,template:string,separator:string,finalSeparator?:string) {
  if (!entry.author) return '';
  const names=entry.author.split(' and ').map(name=>{
    name=name.trim();
    let last:string,firsts:string|undefined;
    if (name.includes(',')) { last=name.split(',')[0].trim();firsts=name.split(',')[1]; }
    else if (name.includes(' ')) { last=name.split(' ').slice(-1)[0].trim();firsts=name.split(' ').slice(0,-1).join(' '); }
    else last=name;
    const initials=firsts===undefined?'':firsts.trim().split(' ').map(part=>part.trim()[0]).join('.')+'.';
    return template.replace('${F}',firsts ?? '').replace('${L}',last).replace('${I}',initials).trim().replace(/,$/,'');
  });
  return escapeHtml(names.length>1?names.slice(0,-1).join(separator)+(finalSeparator ?? separator)+names.at(-1):names[0]);
}
const texify=(value:string)=>escapeHtml(value).replace(/---/g,'—').replace(/--/g,'–');
function venueString(entry:Entry) {
  let cite=entry.journal || entry.booktitle || '';
  if ('volume' in entry) {
    const issue=entry.issue || entry.number;
    cite+=(cite?', ':'')+'Vol '+entry.volume+(issue!==undefined?'('+issue+')':'');
  }
  if ('pages' in entry) cite+=(cite?', ':'')+'pp. '+entry.pages;
  if (cite) cite+='. ';
  if ('publisher' in entry) {
    cite+=entry.publisher;
    if (!cite.endsWith('.')) cite+='.';
  }
  return texify(cite);
}
function linkString(entry:Entry) {
  if (!entry.url) return '';
  let url=entry.url;
  const arxiv=/arxiv\.org\/abs\/([0-9.]*)/.exec(url);
  if (arxiv) url='http://arxiv.org/pdf/'+arxiv[1]+'.pdf';
  const label=url.endsWith('.pdf')?'PDF':url.endsWith('.html')?'HTML':'link';
  return ' &ensp;<a href="'+escapeHtml(url)+'">['+label+']</a>';
}
function doiString(entry:Entry,newLine=false) {
  if (!entry.doi) return '';
  return (newLine?'<br>':'')+' <a href="https://doi.org/'+escapeHtml(entry.doi)+'" style="text-decoration:inherit;">DOI: '+escapeHtml(entry.doi)+'</a>';
}
export function bibliographyCite(entry:Entry|undefined) {
  if (!entry) return '?';
  let cite='<span class="title">'+texify(entry.title ?? '')+'</span> '+linkString(entry)+'<br>';
  const year=entry.year || entry.date;
  if (entry.author) cite+=authorString(entry,'${L}, ${I}',', ',' and ')+(year?', ':'');
  cite+=year?escapeHtml(year)+'. ':'. ';
  return cite+venueString(entry)+doiString(entry);
}
export function hoverCite(entry:Entry|undefined) {
  if (!entry) return '?';
  const title=entry.title ?? '';
  let cite='<strong>'+texify(title)+'</strong>'+linkString(entry)+'<br>';
  const authors=authorString(entry,'${I} ${L}',', ')+'.';
  const venue=venueString(entry).trim()+' '+escapeHtml(entry.year ?? 'undefined')+'. '+doiString(entry,true);
  cite+=(authors+venue).length<Math.min(40,title.length)?authors+' '+venue:authors+'<br>'+venue;
  return cite;
}

function hoverBox(document:Document,content:string|Node[],footnote=false) {
  const box=document.createElement('d-hover-box');
  box.setAttribute('hidden','');
  box.innerHTML='<span class="container"><span class="panel"></span></span>';
  const panel=box.querySelector('.panel')!;
  if (footnote) {
    const wrapper=document.createElement('span');
    wrapper.setAttribute('class','footnote-container');
    wrapper.append(...content as Node[]);
    panel.append(wrapper);
  } else panel.innerHTML=content as string;
  return box;
}

export function isDistill(document:Document) {
  return !!document.querySelector('d-article,d-title,d-math,d-cite,d-footnote') &&
    Array.from(document.querySelectorAll('script[src]')).some(script=>/template\.v2[^/]*\.js(?:$|[?#])/i.test(script.getAttribute('src')!));
}

export async function renderDistill(document:Document,base:URL,load:Load):Promise<DistillResult> {
  const missing:DistillResult['missing']=[];
  const script=Array.from(document.querySelectorAll('script[src]'))
    .find(node=>/template\.v2[^/]*\.js(?:$|[?#])/i.test(node.getAttribute('src')!));
  if (!script) return {rendered:false,missing};
  const fetchText=async (raw:string,what:string)=>{
    let url:URL;
    try { url=new URL(raw,base); } catch { return null; }
    const asset=await load(url,'data');
    if (!asset) missing.push({url:url.href,what});
    return asset?.body.toString('utf8') ?? null;
  };
  const bibNode=document.querySelector('d-bibliography');
  const bibSource=bibNode?.getAttribute('src');
  const [template,bibFile]=await Promise.all([
    fetchText(script.getAttribute('src')!,'Distill template'),
    bibSource?fetchText(bibSource,'bibliography'):Promise.resolve(null),
  ]);

  // Template CSS goes where the template script inserts it: before the first script.
  const styles=template?templateStyles(template):null;
  if (template && !styles) missing.push({url:new URL(script.getAttribute('src')!,base).href,what:'Distill template styles'});
  const firstScript=document.head?.querySelector('script') ?? script;
  const style=document.createElement('style');
  style.setAttribute('id','distill-prerendered-styles');
  style.textContent=(styles ?? '')+componentCss;
  firstScript.parentNode!.insertBefore(style,firstScript);
  if (document.querySelector('d-math')) {
    // The page's own KaTeX build may be older than the renderer here, so the
    // stylesheet matches the renderer's version.
    const link=document.createElement('link');
    link.setAttribute('rel','stylesheet');
    link.setAttribute('href',katexStylesheet);
    style.after(link);
  }

  for (const math of document.querySelectorAll('d-math')) {
    const tex=math.textContent ?? '';
    try {
      math.innerHTML=katex.renderToString(tex,{displayMode:math.hasAttribute('block'),throwOnError:false,output:'html'});
    } catch {}
  }

  const bibliography=parseBibtex([bibFile ?? '',...Array.from(document.querySelectorAll('d-bibliography script'),node=>node.textContent ?? '')].join('\n'));
  const order:string[]=[];
  const cites=Array.from(document.querySelectorAll('d-cite'));
  const keysOf=(cite:Element)=>(cite.getAttribute('key') || cite.getAttribute('bibtex-key') || '').split(',').map(key=>key.trim()).filter(Boolean);
  for (const cite of cites) for (const key of keysOf(cite)) if (!order.includes(key)) order.push(key);
  for (const cite of cites) {
    const keys=keysOf(cite);
    const numbers=keys.map(key=>bibliography.has(key)?String(order.indexOf(key)+1):'?');
    cite.innerHTML='';
    const label=document.createElement('span');
    label.setAttribute('class','citation');
    label.innerHTML='<span class="citation-number">['+numbers.join(', ')+']</span>';
    // The box follows the label so that, shown as a block, it opens below the line.
    // Only phrasing content: a list would end the surrounding paragraph when the
    // saved page is parsed again.
    cite.append(label,hoverBox(document,'<span class="list">'+keys.map(key=>'<span class="item">'+hoverCite(bibliography.get(key))+'</span>').join('')+'</span>'));
  }

  const footnotes=Array.from(document.querySelectorAll('d-footnote'));
  const listed:{id:string;html:string}[]=[];
  footnotes.forEach((footnote,index)=>{
    const id=String(index+1);
    footnote.setAttribute('id','d-footnote-'+id);
    listed.push({id,html:footnote.innerHTML});
    const content=Array.from(footnote.childNodes);
    const box=hoverBox(document,content,true);
    const sup=document.createElement('sup');
    sup.innerHTML=' <span id="fn-'+id+'">'+id+'</span> ';
    footnote.append(sup,box);
  });

  let appendix=document.querySelector('d-appendix');
  if (!appendix && (listed.length || order.length)) {
    appendix=document.createElement('d-appendix');
    document.body.append(appendix);
  }
  if (appendix && listed.length && !document.querySelector('d-footnote-list')) {
    const list=document.createElement('d-footnote-list');
    list.innerHTML='<h3>Footnotes</h3><ol>'+listed.map(({id,html})=>'<li id="d-footnote-'+id+'-listing">'+html+
      '<a class="footnote-backlink" href="#d-footnote-'+id+'">[↩]</a></li>').join('')+'</ol>';
    appendix.append(list);
  }
  const cited=order.filter(key=>bibliography.has(key));
  if (appendix && cited.length && !document.querySelector('d-citation-list')) {
    const list=document.createElement('d-citation-list');
    list.innerHTML='<h3 id="references">References</h3><ol id="references-list" class="references">'+
      cited.map(key=>'<li id="'+escapeHtml(key)+'">'+bibliographyCite(bibliography.get(key))+'</li>').join('')+'</ol>';
    appendix.append(list);
  }
  return {rendered:true,missing};
}
