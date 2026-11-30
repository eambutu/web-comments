import React from 'react';

// Shows the sanitized markup stored with a version: the plain text fallback, or the
// Reader markup of older saves. It is used only when the saved layout is unavailable.
export function StoredText({html,onRoot}:{html:string;onRoot:(root:HTMLElement|null)=>void}) {
  return <article className="reader-content" ref={onRoot} dangerouslySetInnerHTML={{__html:html}}/>;
}
