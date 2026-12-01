import { commentLayer, htmlAdapter } from './comment-layer';
import type { PageToCard } from './inline-protocol';
import type { Capture } from './model';

// The extension's in-page comments on a publisher page. The thread card runs in an
// extension-origin frame so the page cannot read or change the conversation.
export function inlineComments(capture:(range:Range)=>Capture) {
  // getRandomValues also works on ordinary HTTP pages.
  const ticket=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
  const frame=document.createElement('iframe');
  frame.title='Web Comments conversation';
  frame.referrerPolicy='no-referrer';
  frame.src=chrome.runtime.getURL('inline.html')+'#'+ticket;
  let port:chrome.runtime.Port|undefined;
  const layer=commentLayer({
    adapter:htmlAdapter({root:document.body,capture,highlightName:'web-comments-inline'}),
    surface:frame,alwaysShowPill:true,
    post:message=>port?.postMessage(message),
    openPanel:()=>{void chrome.runtime.sendMessage({type:'wc-inline-open-panel'}).catch(()=>{});},
  });
  const fallback=window.setTimeout(()=>{if (!port) layer.setUnavailable(true);},6500);
  function connected(candidate:chrome.runtime.Port) {
    // Chrome can omit sender.url. The extension ID and private frame ticket must match.
    if (candidate.name!=='wc-inline:'+ticket || candidate.sender?.id!==chrome.runtime.id) return;
    if (candidate.sender.url && candidate.sender.url.split('#')[0]!==chrome.runtime.getURL('inline.html')) return;
    clearTimeout(fallback);layer.setUnavailable(false);
    port=candidate;
    candidate.onMessage.addListener(layer.receive);
    candidate.onDisconnect.addListener(()=>{if (port===candidate) port=undefined;});
    candidate.postMessage({type:'page',source:location.href} satisfies PageToCard);
    candidate.postMessage(layer.current());
  }
  chrome.runtime.onConnect.addListener(connected);
  return ()=>{
    clearTimeout(fallback);chrome.runtime.onConnect.removeListener(connected);
    port?.disconnect();layer.dispose();
  };
}
