export const escape=value=>String(value).replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
}[char]));

export function summarizeAudit(audit,mode) {
  const counts={reader:{saved:0,missing:0,omitted:0},archive:{saved:0,missing:0,omitted:0}};
  for (const asset of audit.assets) counts[asset.layout][asset.outcome]++;
  return {mode,errors:audit.errors,counts,assets:audit.assets};
}

export function checkSite(site,layout,doc,assets) {
  const normalize=value=>value.trim().replace(/\s+/g,' ').toLowerCase();
  const headings=new Set(Array.from(doc.querySelectorAll('h1,h2,h3,h4,h5,h6'),el=>normalize(el.textContent)));
  const images=new Set(assets.filter(a=>a.layout===layout && a.kind==='image' && a.outcome==='saved').map(a=>a.source));
  return [
    ...(site.headings ?? []).map(heading=>({layout,kind:'heading',expected:heading,passed:headings.has(normalize(heading))})),
    ...(site.images ?? []).map(image=>{
      const expected=new URL(image,site.url).href;
      return {layout,kind:'image',expected,passed:images.has(expected)};
    }),
  ];
}

// Playwright serializes this function into the Reader document or the saved frame.
export async function inspectImages(node,selector) {
  const images=Array.from(node.querySelectorAll(selector));
  images.forEach(image=>image.loading='eager');
  await Promise.all(images.map(image=>image.decode().catch(()=>{})));
  const failedImages=[],hiddenImages=[];
  for (const [index,image] of images.entries()) {
    const ref={index,alt:image.alt};
    if (!image.naturalWidth) { failedImages.push(ref);continue; }
    let detail='';
    for (let el=image;el;el=el.parentElement) {
      const css=node.ownerDocument.defaultView.getComputedStyle(el);
      if (css.display==='none' || Number(css.opacity)===0 || el===image && css.visibility!=='visible') {
        const property=css.display==='none'?'display: none':Number(css.opacity)===0?'opacity: 0':'visibility: '+css.visibility;
        detail=(el.id?'#'+el.id:el.localName)+' has '+property;
        break;
      }
    }
    const box=image.getBoundingClientRect();
    if (!detail && (!box.width || !box.height)) detail='The image has zero rendered width or height.';
    if (detail) hiddenImages.push({...ref,detail});
  }
  return {images:images.length,loadedImages:images.length-failedImages.length,failedImages,hiddenImages};
}

export function auditBody(row) {
  const {mode,errors,assets,counts}=row.audit;
  const header='<h1>Import asset report</h1><p>'+escape(row.input)+'</p><p>'+
    (mode==='live'?'Live URL':mode==='har'?'Recorded HTTP responses (HAR)':'Offline HTML and assets')+
    ' · <a href="index.html">All previews</a> · <a href="report.json">JSON</a></p>';
  if (errors.source) return header+'<h2>Source unavailable</h2><p>'+escape(errors.source.detail)+
    ' <code>'+escape(errors.source.code)+'</code></p><p>The import stopped before either layout could inspect any assets.</p>';
  if (row.error && !assets.length && !Object.keys(errors).length) return header+'<p>'+escape(row.error)+'</p>';
  const browser=row.renderIssues?.length?'<h2>Browser verification</h2><ul>'+row.renderIssues.map(issue=>
    '<li>'+escape(issue.layout==='reader'?'Reader':'Saved layout')+' · '+escape(issue.detail)+' '+
    escape([issue.source,issue.context].filter(Boolean).join(' · '))+'</li>').join('')+'</ul>':'';
  const hidden=row.hiddenImages?.length?'<h2>Decoded images hidden at the preview width</h2><ul>'+row.hiddenImages.map(image=>
    '<li>'+escape(image.layout==='reader'?'Reader':'Saved layout')+' · '+escape(image.source || image.context)+' · '+escape(image.detail)+'</li>').join('')+'</ul>':'';
  const checks=row.checks?.length?'<h2>Expected article content</h2><ul>'+row.checks.map(check=>'<li>'+
    (check.passed?'Found':'Missing')+' · '+(check.layout==='reader'?'Reader':'Saved layout')+' · '+escape(check.kind)+' · '+escape(check.expected)+'</li>').join('')+'</ul>':'';
  return header+(row.error?'<p>'+escape(row.error)+'</p>':'')+checks+browser+hidden+'<p>Counts are uses of assets in the supplied HTML and its processed stylesheets. An image used twice can appear twice. '+
    'Content first created by publisher scripts is outside this inventory.</p>'+
    ['reader','archive'].map(layout=>{
      const name=layout==='reader'?'Reader':'Saved layout';
      const page=layout==='reader'?row.page:row.archive;
      return '<section><h2>'+name+'</h2>'+(errors[layout]?'<p>Layout unavailable. '+escape(errors[layout].detail)+
        ' Any rows below show work done before conversion stopped.</p>':page?'<p><a href="'+escape(page)+'">Open '+name+' preview</a></p>':'')+
        '<p>'+counts[layout].saved+' saved · '+counts[layout].missing+' missing · '+counts[layout].omitted+' intentionally omitted</p>'+
        ['missing','omitted','saved'].map(outcome=>{
          const rows=assets.filter(a=>a.layout===layout && a.outcome===outcome);
          if (!rows.length) return '';
          const reasons=new Map();
          for (const asset of rows) reasons.set(asset.code,(reasons.get(asset.code) ?? 0)+1);
          return '<details'+(outcome==='missing'?' open':'')+'><summary>'+rows.length+' '+outcome+'</summary><p>'+
            Array.from(reasons,([code,n])=>escape(code)+' ('+n+')').join(' · ')+'</p><table><thead><tr>'+
            '<th>Type</th><th>Source and location</th><th>Reason</th></tr></thead><tbody>'+
            rows.map(a=>'<tr><td>'+escape(a.kind)+'</td><td>'+escape(a.source)+'<br><small>'+escape(a.context)+
              '</small></td><td>'+escape(a.detail)+'<br><code>'+escape(a.code)+'</code></td></tr>').join('')+'</tbody></table></details>';
        }).join('')+'</section>';
    }).join('');
}
