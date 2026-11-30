import { setTimeout as delay } from 'node:timers/promises';

export const escape=value=>String(value).replace(/[&<>"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
}[char]));

export function summarizeAudit(audit,mode) {
  const counts={archive:{saved:0,missing:0,omitted:0}};
  for (const asset of audit.assets) counts[asset.layout][asset.outcome]++;
  return {mode,errors:audit.errors,counts,assets:audit.assets};
}

// Match pasted tracking links to their test case without changing the import URL.
export function caseUrl(input) {
  if (!URL.canParse(input)) return input;
  const url=new URL(input);
  url.hash='';
  for (const name of [...url.searchParams.keys()]) if (name.startsWith('utm_')) url.searchParams.delete(name);
  return url.href;
}

export function checkSite(site,layout,doc,assets) {
  const normalize=value=>value.trim().replace(/\s+/g,' ').toLowerCase();
  const headings=new Set(Array.from(doc.querySelectorAll('h1,h2,h3,h4,h5,h6'),el=>normalize(el.textContent)));
  const images=new Set(assets.filter(a=>a.layout===layout && a.kind==='image' && a.outcome==='saved').map(a=>a.source));
  const videos=new Set(assets.filter(a=>a.layout===layout && a.kind==='video' && a.outcome==='saved').map(a=>a.source));
  return [
    ...(site.headings ?? []).map(heading=>({layout,kind:'heading',expected:heading,passed:headings.has(normalize(heading))})),
    ...(site.images ?? []).map(image=>{
      const expected=new URL(image,site.url).href;
      return {layout,kind:'image',expected,passed:images.has(expected)};
    }),
    ...(site.imageAltPrefixes ?? []).map(expected=>({
      layout,kind:'image alt',expected,passed:[...doc.querySelectorAll('img[src^="data:image/"][alt]')].some(image=>
        normalize(image.getAttribute('alt')).startsWith(normalize(expected))),
    })),
    ...(site.links ?? []).map(link=>{
      const expected=new URL(link,site.url).href;
      return {layout,kind:'link',expected,passed:[...doc.querySelectorAll('a[href]')].some(a=>a.getAttribute('href')===expected)};
    }),
    ...(layout==='archive'?site.scriptFigures ?? []:[]).map(id=>({layout,kind:'script figure',expected:'#'+id,
      passed:assets.some(a=>a.layout===layout && a.code==='script-figure' && a.context==='#'+id)})),
    // Script-rendered structure, such as numbered citations or inlined figure SVGs.
    ...(site.selectors ?? []).map(({selector,min})=>({
      layout,kind:'selector',expected:selector+' × '+min,passed:doc.querySelectorAll(selector).length>=min,
    })),
    ...(layout==='archive'?site.videos ?? []:[]).map(video=>{
      const expected=new URL(video,site.url).href;
      return {layout,kind:'video',expected,passed:videos.has(expected)};
    }),
  ];
}

// Poll from the test runner. The saved iframe disables publisher scripts and DOM timers.
export async function inspectVideos(body) {
  const top=await body.evaluate(el=>el.ownerDocument.defaultView.scrollY);
  const results=[];
  const players=await body.locator('video[data-wc-video]').elementHandles();
  for (const player of players) {
    const {digest,label,muted}=await player.evaluate(v=>({
      digest:v.dataset.wcVideo,label:v.getAttribute('aria-label') || v.closest('figure')?.id || 'Video',muted:v.muted,
    }));
    const row={digest,label};
    results.push(row);
    async function waitFor(condition,action) {
      const deadline=Date.now()+8000;
      while (Date.now()<deadline) {
        const state=await player.evaluate(v=>({connected:v.isConnected,error:v.error?.message,ready:v.readyState,
          time:v.currentTime,duration:v.duration,width:v.videoWidth,seeking:v.seeking}));
        if (!state.connected || state.error) throw Error(state.error || 'The saved video became unavailable.');
        if (condition(state)) return state;
        await delay(40);
      }
      throw Error('Timed out trying to '+action+' the saved MP4.');
    }
    try {
      await player.evaluate(v=>v.scrollIntoView({block:'center',behavior:'instant'}));
      const {duration,time}=await waitFor(s=>s.ready>=1 && s.width>0 && Number.isFinite(s.duration),'load');
      row.duration=duration;
      await player.evaluate(v=>{v.muted=true;void v.play().catch(()=>{});});
      await waitFor(s=>s.ready>=2 && s.time>time,'play');
      row.played=true;
      await player.evaluate(v=>{v.pause();v.currentTime=v.duration/2;});
      await waitFor(s=>!s.seeking && Math.abs(s.time-duration/2)<0.1 && s.ready>=2,'seek');
      row.seeked=true;
    } catch (error) { row.error=error.message; }
    finally {
      await player.evaluate((v,muted)=>{v.pause();if (v.readyState>=1) v.currentTime=0;v.muted=muted;},muted);
      await player.dispose();
    }
  }
  await body.evaluate((el,y)=>el.ownerDocument.defaultView.scrollTo({top:y,behavior:'instant'}),top);
  return results;
}

// Playwright serializes this function into the saved frame.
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
    ' <code>'+escape(errors.source.code)+'</code></p><p>The import stopped before the saved layout could inspect any assets.</p>';
  if (row.error && !assets.length && !Object.keys(errors).length) return header+'<p>'+escape(row.error)+'</p>';
  const browser=row.renderIssues?.length?'<h2>Browser verification</h2><ul>'+row.renderIssues.map(issue=>
    '<li>'+escape(issue.detail)+' '+
    escape([issue.source,issue.context].filter(Boolean).join(' · '))+'</li>').join('')+'</ul>':'';
  const hidden=row.hiddenImages?.length?'<h2>Decoded images hidden at the preview width</h2><ul>'+row.hiddenImages.map(image=>
    '<li>'+escape(image.source || image.context)+' · '+escape(image.detail)+'</li>').join('')+'</ul>':'';
  const videos=row.rendered?.videos;
  const playback=videos?.length?'<h2>Saved video playback</h2><table><thead><tr><th>Video</th><th>Duration</th><th>Playback and seek</th></tr></thead><tbody>'+
    videos.map(v=>'<tr><td>'+escape(assets.find(a=>a.digest===v.digest)?.source || v.label)+'</td><td>'+
      (Number.isFinite(v.duration)?v.duration.toFixed(2)+' s':'—')+'</td><td>'+escape(v.error || 'Played and sought to midpoint')+'</td></tr>').join('')+'</tbody></table>':'';
  const checks=row.checks?.length?'<h2>Expected article content</h2><ul>'+row.checks.map(check=>'<li>'+
    (check.passed?'Found':'Missing')+' · '+escape(check.kind)+' · '+escape(check.expected)+'</li>').join('')+'</ul>':'';
  return header+(row.error?'<p>'+escape(row.error)+'</p>':'')+checks+browser+playback+hidden+'<p>Counts are uses of assets in the supplied HTML and its processed stylesheets. An image used twice can appear twice. '+
    'Content first created by publisher scripts is outside this inventory.</p>'+
    (()=>{
      const layout='archive';
      return '<section><h2>Saved layout</h2>'+(errors.archive?'<p>Layout unavailable. '+escape(errors.archive.detail)+
        ' Any rows below show work done before conversion stopped.</p>':row.page?'<p><a href="'+escape(row.page)+'">Open the preview</a></p>':'')+
        '<p>'+counts.archive.saved+' saved · '+counts.archive.missing+' missing · '+counts.archive.omitted+' intentionally omitted</p>'+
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
    })();
}
