import createDOMPurify from 'dompurify';
import { isArticleArchive, type ArticleArchive, type ReadArchiveVideo } from '../shared/article-archive';
import { mountVideos } from './archive-videos';

export function mountArchive(frame:HTMLIFrameElement,archive:ArticleArchive,readVideo?:ReadArchiveVideo) {
  const doc=frame.contentDocument;
  if (!isArticleArchive(archive) || !doc?.defaultView || !frame.hasAttribute('sandbox') || frame.sandbox.contains('allow-scripts') ||
      (doc.location.pathname!=='/archive-frame' && doc.URL!=='about:srcdoc')) {
    throw Error('The saved layout frame is unavailable.');
  }
  const purifier=createDOMPurify(doc.defaultView);
  // Publishers style their own elements, such as Distill's d-article or a bare <modal>.
  // Scripts never run in this frame, so an unknown element is inert markup.
  purifier.addHook('uponSanitizeElement',(node,event)=>{
    if (node.nodeType===1 && (node as Element).namespaceURI==='http://www.w3.org/1999/xhtml' && /^[a-z][a-z0-9]*(?:-[a-z0-9._-]+)*$/.test(event.tagName) &&
        node instanceof doc.defaultView!.HTMLUnknownElement) event.allowedTags[event.tagName]=true;
  });
  purifier.addHook('uponSanitizeAttribute',(node,event)=>{
    // DOMPurify drops ids that share a name with a document or form property, such as
    // "method" or "title", which breaks the publisher's anchors and #id styles. Only
    // names on forms, images and embedded objects can shadow document properties,
    // and the saved frame has none of the first and third.
    if (event.attrName==='id' && /^[\w:.-]{1,255}$/.test(event.attrValue) && !['img','form','object','embed','iframe'].includes(node.localName)) {
      event.forceKeepAttr=true;
      return;
    }
    if (event.attrName==='src') {
      event.keepAttr=node.localName==='img' && /^data:image\/(?:jpeg|png|gif|webp|avif|svg\+xml);base64,/i.test(event.attrValue);
    } else if (event.attrName==='poster') {
      event.keepAttr=node.localName==='video' && /^data:image\/(?:jpeg|png|gif|webp|avif|svg\+xml);base64,/i.test(event.attrValue);
    } else if (node.localName==='image' && (event.attrName==='href' || event.attrName==='xlink:href')) {
      event.keepAttr=/^data:image\/(?:jpeg|png|gif|webp|avif|svg\+xml);base64,/i.test(event.attrValue);
    } else if (node.localName==='use' && (event.attrName==='href' || event.attrName==='xlink:href')) {
      event.keepAttr=/^#[\w:.-]{1,255}$/.test(event.attrValue);
    } else if (event.attrName==='xlink:href') {
      event.keepAttr=event.attrValue.startsWith('#');
    } else if (event.attrName==='href') {
      event.keepAttr=event.attrValue.startsWith('#') || node.localName==='a' && /^https?:\/\//i.test(event.attrValue);
    }
  });
  purifier.addHook('afterSanitizeAttributes',node=>{
    if (node.localName==='a' && /^https?:\/\//i.test(node.getAttribute('href') ?? '')) {
      node.setAttribute('target','_blank');
      node.setAttribute('rel','noopener noreferrer');
    }
  });
  const html=purifier.sanitize(archive.html,{
    WHOLE_DOCUMENT:true,RETURN_DOM:true,
    ADD_TAGS:['use'],
    // DOMPurify only accepts data URIs in src and href. The hook above limits posters to data images.
    ADD_URI_SAFE_ATTR:['poster'],
    CUSTOM_ELEMENT_HANDLING:{tagNameCheck:/^[a-z][a-z0-9]*-[a-z0-9._-]*$/,attributeNameCheck:/^(?!on)[a-z][a-z0-9_.:-]*$/,allowCustomizedBuiltInElements:false},
    FORBID_TAGS:['script','noscript','iframe','frame','frameset','object','embed','base','meta','link',
      'form','input','textarea','select','audio','source','track','template','foreignobject',
      'animate','animatemotion','animatetransform','set'],
    FORBID_ATTR:['form','popovertarget','commandfor','srcdoc','srcset','background','ping','download','autofocus','autoplay','contenteditable','action','formaction'],
  });
  // Plot generators keep glyphs and markers in defs and draw them with local use elements.
  for (const svg of html.querySelectorAll('svg')) {
    const shapes=new Set(Array.from(svg.querySelectorAll('path[id],rect[id],circle[id],ellipse[id],line[id],polyline[id],polygon[id],g[id],symbol[id],image[id]'),
      shape=>shape.id));
    for (const use of svg.querySelectorAll('use')) {
      const ref=use.getAttribute('href') ?? use.getAttribute('xlink:href');
      if (!ref?.startsWith('#') || !shapes.has(ref.slice(1))) { use.remove();continue; }
      use.removeAttribute('xlink:href');
      use.setAttribute('href',ref);
    }
  }
  doc.replaceChild(doc.importNode(html,true),doc.documentElement);
  const style=doc.createElement('style');
  style.textContent='::highlight(web-comments) {background:#ffe18a;color:#222}';
  doc.head.append(style);
  if (doc.querySelector('video')) mountVideos(frame,archive.videos ?? [],readVideo);

  function visit(event:MouseEvent) {
    const link=(event.target as Element|null)?.closest?.('a');
    const href=link?.getAttribute('href');
    if (!href || href.startsWith('#')) return;
    event.preventDefault();
    if (event.isTrusted && (event.button===0 || event.button===1) && /^https?:\/\//i.test(href)) {
      window.open(href,'_blank','noopener,noreferrer');
    }
  }
  // Only the parent handles navigation. The frame cannot run scripts or open windows.
  doc.addEventListener('click',visit);
  doc.addEventListener('auxclick',visit);
  return doc.body;
}
