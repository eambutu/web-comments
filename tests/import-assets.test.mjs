import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseHTML } from 'linkedom';
import { articleSnapshots, assetSizeLimit, budgetAssets, ImportAudit, ImportError, loadPublicAssets } from '../dist/import-document.js';

const sites=JSON.parse(await readFile(new URL('./import-asset-sites.json',import.meta.url),'utf8'));
const page=new URL(sites[0].url);
const article=body=>'<html><head><link rel="stylesheet" href="/theme.css"></head><body><article>'+
  '<h1>Import asset fixture</h1><p>This passage provides readable article text.</p>'+body+'</article>'+
  '<nav><img src="/logo.png" alt="Navigation logo"></nav></body></html>';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4v5QBghjgLABofgnZwwDl1wAAAABJRU5ErkJggg==','base64');
const mp4=await readFile(new URL('./fixtures/motion.mp4',import.meta.url));
const digest=createHash('sha256').update(mp4).digest('hex');
const withBytes=(url,body,contentType)=>({url,body,contentType});
const observed=(audit,layout,code)=>audit.assets.filter(a=>a.layout===layout && a.code===code);

test('the saved layout explains images, video posters, canvas, publisher CSS and failed asset requests',async()=>{
  // Reduced cases from the reward-hacking page, plus controlled network failures.
  const source=article('<figure id="fig-2"><img src="figures/rh/fig_toy_example.png" alt="Example"></figure>'+
    '<figure id="vid-explainer"><video src="explainer.mp4" poster="cover.jpg"></video></figure>'+
    '<figure id="anim-rollouts"><canvas></canvas></figure>'+
    '<img src="/missing.png"><img src="/not-image.png"><img src="/corrupt.png">'+
    '<svg width="10" height="10"><use href="/sprite.svg#icon"></use></svg>');
  const requests=[];
  const fetch=async (url,kind)=>{
    requests.push(url.href);
    if (kind==='video') return withBytes(url,mp4,'video/mp4');
    if (url.pathname==='/missing.png') throw new ImportError('The source did not provide a public document (HTTP 404).',422,'http-status');
    if (url.pathname==='/not-image.png') assetSizeLimit(kind,'text/html');
    if (url.pathname==='/corrupt.png') return withBytes(url,Buffer.from('unrecognized image'),'image/png');
    if (kind==='style') return withBytes(new URL('https://cdn.example.org/layout/theme.css'),
      Buffer.from('@font-face {font-family:test;src:url("face.woff2")} body {font-family:test;background-image:url("paper.png")}'),'text/css');
    if (kind==='font') throw Object.assign(new Error('Font host could not be resolved.'),{code:'ENOTFOUND'});
    return withBytes(url,png,'image/png');
  };
  const audit=new ImportAudit();
  const run=trace=>articleSnapshots(source,page,budgetAssets(fetch,new AbortController().signal,trace),trace);
  const snapshot=await run(audit);
  assert.deepEqual(audit.errors,{});
  assert.equal(requests.filter(u=>u.endsWith('/missing.png')).length,1);
  assert.equal(observed(audit,'archive','http-status')[0].source,page.origin+'/missing.png');
  assert.match(observed(audit,'archive','http-status')[0].detail,/404/);
  assert.match(observed(audit,'archive','unsupported-content-type')[0].detail,/text\/html/);
  assert.deepEqual(observed(audit,'archive','interactive-media').map(x=>x.context),['#anim-rollouts']);
  assert.equal(observed(audit,'archive','svg-reference')[0].outcome,'omitted');
  assert.ok(audit.assets.some(x=>x.outcome==='saved' && x.source.endsWith('fig_toy_example.png') && x.context.includes('#fig-2')));
  assert.equal(observed(audit,'archive','unsupported-bytes').length,1);
  assert.equal(observed(audit,'archive','dns')[0].source,'https://cdn.example.org/layout/face.woff2');
  assert.ok(audit.assets.some(a=>a.layout==='archive' && a.source==='https://cdn.example.org/layout/paper.png' && a.outcome==='saved'));
  assert.ok(observed(audit,'archive','embedded').some(x=>x.source.endsWith('/cover.jpg')));
  assert.equal(observed(audit,'archive','mp4-attachment')[0].context,'#vid-explainer');
  const player=parseHTML(snapshot.archive.html).document.querySelector('video');
  assert.equal(player.getAttribute('data-wc-video'),digest);
  assert.match(player.getAttribute('poster'),/^data:image\/png;base64,/);
  assert.equal(requests.filter(u=>u.endsWith('.mp4')).length,1);
  assert.ok(!requests.some(u=>u.includes('sprite.svg')));
  assert.deepEqual(snapshot,await run(undefined),'enabling diagnostics leaves the saved documents identical');
});

test('script-drawn SVG figures replay with the helper scripts they call and share one stylesheet',async()=>{
  // Reduced from Plato's Key: figures fill an empty SVG through a shared helper declared in an earlier script.
  const figure=id=>'<figure class="anim" id="'+id+'"><div class="anim-stage"><svg role="img"></svg></div>'+
    '<div class="anim-cap"><p><strong>Step.</strong> One</p></div><figcaption>Figure '+id+'.</figcaption></figure>';
  const source='<html><head><style>.anim-stage svg{width:100%;height:240px} .unused-rule{color:red}</style></head><body><article>'+
    '<h1>Script figures</h1><p>Readable text.</p>'+
    '<script>\nvar PK = (function () { return {run: function (o) { document.getElementById(o.id).querySelector("svg").innerHTML="<circle r=\'4\'/>"; }}; })();\n</script>'+
    '<script>\nfunction unrelated() {}\n</script>'+
    figure('mx')+'<script>(function () { PK.run({id: "mx"}); })();</script>'+
    figure('cx')+'<script>(function () { PK.run({id: "cx"}); })();</script>'+
    '<figure id="orphan"><svg></svg><figcaption>No script draws this.</figcaption></figure>'+
    '<figure id="wired"><svg class="wires" aria-hidden="true"></svg><ul><li>Input</li></ul></figure>'+
    '<svg class="icon" width="10" height="10"></svg></article></body></html>';
  const audit=new ImportAudit();
  const {archive}=await articleSnapshots(source,page,async()=>null,audit);
  assert.equal(archive.figures.length,2);
  const [first,second]=archive.figures;
  assert.match(first.script,/var PK =/);
  assert.match(first.script,/PK\.run\(\{id: "mx"\}\)/);
  assert.doesNotMatch(first.script,/unrelated|"cx"/);
  assert.ok(first.script.indexOf('var PK')<first.script.indexOf('PK.run'),'the helper runs before the figure');
  assert.match(first.markup,/<svg role="img"( \/>|><\/svg>)/);
  assert.match(first.markup,/anim-cap/);
  assert.match(first.css,/\.anim-stage svg/);
  assert.doesNotMatch(first.css,/unused-rule/);
  assert.equal(second.css,'');
  assert.equal(second.cssFrom,0);
  assert.deepEqual(observed(audit,'archive','script-figure').map(x=>x.context),['#mx','#cx']);
  const {document}=parseHTML(archive.html);
  assert.equal(document.querySelectorAll('[data-wc-figure-slot]').length,2);
  // Figures never leave a blank box: the slot and the unscripted figure show a link to the original.
  assert.equal(document.querySelectorAll('[data-wc-placeholder]').length,3);
  assert.equal(document.querySelector('#orphan [data-wc-placeholder] a').getAttribute('href'),page.href.replace(/#.*$/,'')+'#orphan');
  assert.equal(document.querySelector('#mx figcaption').textContent,'Figure mx.');
  assert.ok(document.querySelector('svg.icon'),'an empty SVG outside a figure is left alone');
  assert.ok(document.querySelector('#wired svg.wires'),'a decorative empty SVG is left alone');
});

test('MP4 import tries alternate sources, deduplicates bytes and preserves a link and poster on failure',async()=>{
  const markup='<figure id="working"><video autoplay onplay="x()" src="/truncated" poster="cover.png">'+
    '<source type="video/webm" src="/skip"><source type="video/mp4; codecs=avc1" src="/movie"></video></figure>'+
    '<video src="/movie#t=1"></video><video src="/same-bytes"></video>'+
    '<figure id="lost"><video src="/missing" poster="cover.png"></video></figure>'+
    '<figure id="invalid"><video><source src="file:///tmp/movie.mp4"></video></figure>';
  const audit=new ImportAudit(),requests=[];
  const snapshot=await articleSnapshots(article(markup),page,async (url,kind)=>{
    if (kind==='image') return withBytes(url,png,'image/png');
    if (kind!=='video') return null;
    requests.push(url.pathname);
    if (url.pathname==='/missing') throw new ImportError('HTTP 404',422,'http-status');
    return withBytes(url,url.pathname==='/truncated'?mp4.subarray(0,-4):mp4,'application/octet-stream');
  },audit);
  const {document}=parseHTML(snapshot.archive.html);
  assert.deepEqual(requests,['/truncated','/movie','/same-bytes','/missing']);
  assert.deepEqual(snapshot.archive.videos,[{digest,bytes:mp4.length}]);
  assert.deepEqual(snapshot.videoFiles,[{video:snapshot.archive.videos[0],body:mp4}]);
  assert.equal(document.querySelectorAll('video[data-wc-video="'+digest+'"][controls][playsinline]').length,3);
  assert.equal(document.querySelector('video[src],video[autoplay],video[onplay],source'),null);
  assert.equal(document.querySelector('#lost a').getAttribute('href'),page.href+'#lost');
  assert.match(document.querySelector('#lost img').getAttribute('src'),/^data:image\/png/);
  assert.equal(document.querySelector('#invalid a').textContent,'Open video on original page');
  assert.equal(observed(audit,'archive','unsupported-video').length,1);
  assert.equal(observed(audit,'archive','http-status').length,1);
  assert.equal(observed(audit,'archive','no-mp4-source').length,1);
});

test('MP4 limits apply separately from page assets to file size, total bytes and attempted URLs',async()=>{
  const limit=assetSizeLimit('video','video/mp4');
  assert.equal(limit,16*1024*1024);
  assert.throws(()=>assetSizeLimit('video','text/html'),/Unsupported MP4/);
  // Pad the tiny fixture with a legal top-level free-space box.
  const large=Buffer.alloc(limit);
  mp4.copy(large);
  large.writeUInt32BE(limit-mp4.length,mp4.length);
  large.write('free',mp4.length+4);
  const other=Buffer.from(large);
  other[other.length-1]=1;
  const bodies=[Buffer.alloc(limit+1),large,other,mp4];
  const audit=new ImportAudit();
  const load=async (url,kind)=>kind==='video'?withBytes(url,bodies[Number(url.pathname.slice(1))],'video/mp4'):null;
  const snapshot=await articleSnapshots(article(bodies.map((_,i)=>'<video src="/'+i+'"></video>').join('')),page,load,audit);
  assert.deepEqual(snapshot.archive.videos.map(v=>v.bytes),[limit,limit]);
  assert.equal(observed(audit,'archive','file-size-limit').length,1);
  assert.equal(observed(audit,'archive','download-byte-limit').length,1);
  let requests=0;
  const countAudit=new ImportAudit();
  const count=await articleSnapshots(article(Array.from({length:9},(_,i)=>'<video src="/clip'+i+'"></video>').join('')),page,
    async (url,kind)=>{ if (kind!=='video') return null;requests++;return withBytes(url,mp4,'video/mp4'); },countAudit);
  assert.equal(requests,8);
  assert.equal(count.archive.videos.length,1);
  assert.equal(observed(countAudit,'archive','resource-limit').length,1);
});

test('reports distinguish the image count, shared request budget, byte budget and deadline',async()=>{
  const audit=new ImportAudit();
  const signal=new AbortController();
  const fetch=async url=>withBytes(url,png,'image/png');
  const imageList=Array.from({length:242},(_,i)=>'<img src="/'+i+'.png">').join('');
  await articleSnapshots(article(imageList),page,budgetAssets(fetch,signal.signal,audit),audit);
  assert.ok(observed(audit,'archive','resource-limit').some(x=>x.source.endsWith('/240.png')));

  const bytes=Buffer.alloc(5*1024*1024);
  const load=budgetAssets(async url=>withBytes(url,bytes,'image/png'),signal.signal,audit);
  for (let i=0;i<3;i++) await load(new URL('/large-'+i,page),'image');
  const over=new URL('/large-3',page);
  assert.equal(await load(over,'image'),null);
  const stopped=new URL('/late.png',page);
  signal.abort();
  assert.equal(await load(stopped,'image'),null);
  for (const url of [over,stopped]) audit.record('archive','image',url.href,'img','missing','unavailable','');
  assert.equal(observed(audit,'archive','download-byte-limit').length,1);
  assert.equal(observed(audit,'archive','timeout').length,1);
});

test('stylesheet fonts download in parallel within the deadline and fallback formats are not counted as missing',async()=>{
  // Reduced from the reward-hacking page: KaTeX declares 20 font faces, each with woff2, woff and ttf sources.
  const woff2=Buffer.from('wOF2fixture'),woff=Buffer.from('wOFFfixture');
  const faces=Array.from({length:20},(_,i)=>'@font-face {font-family:KaTeX_'+i+';src:url(fonts/f'+i+'.woff2) format("woff2"),'+
    'url(fonts/f'+i+'.woff) format("woff"),url(fonts/f'+i+'.ttf) format("truetype")}').join('')+
    'article {font-family:'+Array.from({length:20},(_,i)=>'KaTeX_'+i).join(',')+'}';
  const requests=[];
  let active=0,peak=0;
  const read=async (url,_signal,_accept,maxSize)=>{
    requests.push(url.pathname);
    active++;peak=Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,25));
    active--;
    if (url.pathname==='/theme.css') return {url,body:Buffer.from(faces),contentType:'text/css',charset:undefined};
    // The first face only loads from its second source.
    if (url.pathname==='/fonts/f0.woff2') throw new ImportError('HTTP 404',422,'http-status');
    const body=url.pathname==='/fonts/f0.woff'?woff:url.pathname.endsWith('.woff2')?woff2:png;
    maxSize(url.pathname.startsWith('/fonts/')?'font/woff2':'image/png');
    return {url,body,contentType:url.pathname.startsWith('/fonts/')?'font/woff2':'image/png',charset:undefined};
  };
  const audit=new ImportAudit();
  // Serial requests would need 22 x 25 ms. The deadline only fits parallel downloads.
  const signal=AbortSignal.timeout(400);
  const snapshot=await articleSnapshots(article(''),page,loadPublicAssets(signal,audit,read),audit);
  assert.ok(peak>1 && peak<=8,'peak concurrency '+peak);
  assert.equal(snapshot.archive.missingAssets,0);
  assert.deepEqual(audit.assets.filter(a=>a.kind==='font' && a.outcome==='missing'),[]);
  assert.equal(audit.assets.filter(a=>a.kind==='font' && a.outcome==='saved').length,20);
  assert.deepEqual(requests.filter(p=>/\.(?:woff|ttf)$/.test(p)),['/fonts/f0.woff'],'later formats load only after an earlier source fails');
  assert.match(parseHTML(snapshot.archive.html).document.querySelector('style').textContent,/data:font\/woff;base64/);
});

test('font faces that no saved element uses are omitted without a download',async()=>{
  // KaTeX's sheet declares its faces even when the page renders math with a script, which the saved layout removes.
  const css='@font-face {font-family:"KaTeX_Main";src:url(main.woff2)} .katex {font-family:KaTeX_Main}'+
    '@font-face {font-family:Body;src:url(body.woff2)} article p:hover::after {font:12px Body}'+
    '@font-face {font-family:Theme;src:url(theme.woff2)} :root {--heading:"Theme",serif} h1 {font-family:var(--heading)}'+
    '@font-face {font-family:Chart;src:url(chart.woff2)}';
  const requests=[];
  const load=async (url,kind)=>{
    requests.push(url.pathname);
    if (kind==='style') return withBytes(url,Buffer.from(css),'text/css');
    if (kind==='font') return withBytes(url,Buffer.from('wOF2fixture'),'font/woff2');
    return withBytes(url,png,'image/png');
  };
  const audit=new ImportAudit();
  const snapshot=await articleSnapshots(article('<svg><text font-family="Chart">1</text></svg>'),page,load,audit);
  assert.deepEqual(requests.filter(p=>p.endsWith('.woff2')).sort(),['/body.woff2','/chart.woff2','/theme.woff2']);
  assert.deepEqual(observed(audit,'archive','unused-font').map(a=>a.source),[page.origin+'/main.woff2']);
  assert.equal(snapshot.archive.missingAssets,0);
  const style=parseHTML(snapshot.archive.html).document.querySelector('style').textContent;
  assert.doesNotMatch(style,/KaTeX_Main"?;/);
  assert.equal(style.match(/@font-face/g).length,3);
});

test('the CLI writes a preview and an actionable offline report, and can fail on missing assets',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'web-comments-asset-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const source=join(directory,'capture.html');
  const readReport=async()=>JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
  const cli=(...args)=>spawnSync(process.execPath,['scripts/import-preview.mjs','--audit','--out',directory,...args],{encoding:'utf8'});
  await writeFile(source,article('<h1>An Alien Mind</h1><h2>Teaching machines to love</h2><figure id="one"><img src="lost.png" alt="Lost diagram"></figure>'));
  // The OpenAI URL is a base for this synthetic replay, never a dependency for CI.
  const args=['--source',source,'--assets',directory,sites[1].url];
  assert.equal(cli(...args).status,0);
  const [row]=await readReport();
  assert.equal(row.audit.mode,'replay');
  assert.equal(row.audit.counts.archive.missing,3,"the figure, the navigation logo and the stylesheet");
  assert.ok(observed(row.audit,'archive','not-in-capture').some(a=>a.source===new URL('lost.png',sites[1].url).href && a.context.includes('#one')));
  assert.equal(row.checks.length,2);
  assert.ok(row.checks.every(check=>check.passed));
  for (const file of [row.page,row.auditPage,'index.html']) assert.ok((await readFile(join(directory,file))).length>0);
  assert.match(await readFile(join(directory,row.auditPage),'utf8'),/No matching file in the offline capture/);
  assert.equal(cli('--fail-on-missing',...args).status,1);
  assert.deepEqual((await readReport())[0].audit,row.audit);

  await writeFile(source,'<article><h1>Please sign in</h1><p>A public shell with enough readable text to import.</p></article>');
  assert.equal(cli(...args).status,1);
  const [shell]=await readReport();
  assert.equal(shell.audit.counts.archive.missing,0);
  assert.ok(shell.checks.every(check=>!check.passed));

  const failed=cli('http://127.0.0.1/test','file:///wrong');
  assert.equal(failed.status,1);
  const failures=await readReport();
  assert.deepEqual(failures.map(x=>x.audit.errors.source.code),['non-public-address','invalid-url']);
  assert.ok(failures.every(x=>!x.page && !x.audit.assets.length));
  assert.match(await readFile(join(directory,failures[0].auditPage),'utf8'),/before the saved layout/);
});

test('HAR replay distinguishes redirects, CDN query variants, HTTP errors and absent response bodies',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'web-comments-har-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,'capture.har');
  const root='https://example.org/story';
  const final='https://example.org/edition/story';
  const cdn='https://cdn.example.org/figure?size=';
  const entry=(url,status,mimeType,text,encoding)=>({request:{method:'GET',url},
    response:{status,headers:[],content:{mimeType,text,encoding}}});
  const redirect=entry(root,302,'text/html','');
  redirect.response.redirectURL=final;
  const body='<article><h1>Figures at different resolutions</h1><p>These figures exercise archived CDN responses.</p>'+
    '<img src="'+cdn+'small" alt="Small"><div id="overlay" style="opacity:0"><img src="'+cdn+'large" alt="Large"></div>'+
    '<img src="denied.png"><img src="no-body.png"><img src="never-requested.png"><img src="invalid.png"></article>';
  const entries=[redirect,entry(final,200,'text/html',body),entry(cdn+'small',200,'image/png',png.toString('base64'),'base64'),
    entry(cdn+'large',200,'image/png',png.toString('base64'),'base64'),entry(cdn+'large',304,'image/png'),
    entry(new URL('denied.png',final).href,403,'text/html','Forbidden'),entry(new URL('no-body.png',final).href,200,'image/png'),
    entry(new URL('invalid.png',final).href,200,'image/png',png.subarray(0,8).toString('base64'),'base64')];
  await writeFile(path,JSON.stringify({log:{entries}}));
  const args=['scripts/import-preview.mjs','--audit','--har',path,'--out',directory,root];
  const run=(...extra)=>spawnSync(process.execPath,[...args,...extra],{encoding:'utf8'});
  const read=async()=>JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
  assert.equal(run().status,0);
  const [row]=await read();
  assert.equal(row.audit.mode,'har');
  assert.equal(row.source,final);
  const saved=row.audit.assets.filter(a=>a.outcome==='saved').map(a=>a.source);
  assert.ok(saved.includes(cdn+'small') && saved.includes(cdn+'large'));
  assert.match(observed(row.audit,'archive','http-status')[0].detail,/HTTP 403/);
  assert.equal(observed(row.audit,'archive','body-not-captured')[0].source,new URL('no-body.png',final).href);
  assert.equal(observed(row.audit,'archive','not-in-capture')[0].source,new URL('never-requested.png',final).href);
  if (process.env.CHROMIUM_PATH) {
    assert.equal(run('--screenshot').status,1);
    const [render]=await read();
    assert.ok(render.renderIssues.some(i=>i.layout==='archive' && i.code==='browser-decode' && i.source.endsWith('/invalid.png')));
    assert.ok(render.hiddenImages.some(i=>i.layout==='archive' && i.source===cdn+'large' && i.detail.includes('opacity: 0')));
    assert.equal(render.screenshots.length,1);
  }
});

test('both research cases check saved article content independently when a preceding publisher is blocked',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'web-comments-research-cases-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const goodfire=sites.find(site=>new URL(site.url).hostname==='www.goodfire.com');
  // The reduced pages carry two headings and one figure or link each. Script-rendered
  // structure is covered by the Distill fixture.
  const live=sites.find(site=>new URL(site.url).hostname==='transformer-circuits.pub');
  const circuits={url:live.url,headings:live.headings.slice(0,2),links:live.links};
  const casesFile=join(directory,'cases.json');
  await writeFile(casesFile,JSON.stringify([goodfire,circuits]));
  const pasted=goodfire.url+'?utm_source=chatgpt.com';
  const blocked=sites[1].url;
  const image=new URL('/_astro/swiglu-neuron.fixture.webp',goodfire.url).href;
  const body=(headings,figure)=>'<article><h1>'+headings[0]+'</h1><p>This research article has a representative section and figure.</p>'+
    '<h2>'+headings[1]+'</h2><p>Additional text about the experiment.</p>'+figure+'</article>';
  const get=(url,status,mimeType,text,encoding)=>({request:{method:'GET',url},response:{status,headers:[],content:{mimeType,text,encoding}}});
  const entries=[get(blocked,403,'text/html','Access denied'),
    get(pasted,200,'text/html',body(goodfire.headings,'<figure><img alt="A single bias-free SwiGLU neuron. Diagram of the projections." src="'+image+'"></figure>')),
    get(image,200,'image/png',png.toString('base64'),'base64'),
    get(circuits.url,200,'text/html',body(circuits.headings,'<p>Read the <a href="biology.html">companion paper</a>.</p>'))];
  const har=join(directory,'research.har');
  const run=async()=>{
    await writeFile(har,JSON.stringify({log:{entries}}));
    const result=spawnSync(process.execPath,['scripts/import-preview.mjs','--audit','--sites',casesFile,'--har',har,'--out',directory,blocked,pasted,circuits.url],{encoding:'utf8'});
    assert.equal(result.status,1,'the blocked URL must still fail');
    return JSON.parse(await readFile(join(directory,'report.json'),'utf8'));
  };
  const [failure,...rows]=await run();
  assert.equal(failure.audit.errors.source.code,'http-status');
  for (const row of rows) {
    assert.ok(row.page && row.auditPage);
    assert.equal(row.checks.length,3);
    assert.ok(row.checks.every(check=>check.passed),JSON.stringify(row.checks));
  }
  assert.equal(rows[0].source,pasted);
  entries[1].response.content.text=entries[1].response.content.text.replace('A single bias-free SwiGLU neuron.','Navigation logo.');
  entries[3].response.content.text=entries[3].response.content.text.replace('biology.html','wrong.html');
  const [,lostFigure,lostLink]=await run();
  for (const [row,kind] of [[lostFigure,'image alt'],[lostLink,'link']]) {
    assert.deepEqual(row.checks.filter(check=>!check.passed).map(({layout,kind})=>[layout,kind]),[['archive',kind]]);
  }
});

test('Distill articles keep the template layout, math, numbered citations, footnotes and script-loaded figures',async()=>{
  const { distillUrl,distillSource,distillLoader }=await import('./fixtures/distill.mjs');
  const requests=[];
  const audit=new ImportAudit();
  const snapshot=await articleSnapshots(distillSource,distillUrl,budgetAssets(distillLoader(readFile,requests),new AbortController().signal,audit),audit);
  assert.deepEqual(audit.errors,{});
  assert.equal(snapshot.archive.missingAssets,0,JSON.stringify(audit.assets.filter(a=>a.outcome==='missing')));
  const {document}=parseHTML(snapshot.archive.html);
  // The template's CSS precedes the publisher's sheets, so the publisher still wins ties.
  const styles=Array.from(document.querySelectorAll('style'),style=>style.textContent);
  const template=styles.findIndex(css=>css.includes('grid-template-columns'));
  assert.ok(template>=0 && template<styles.findIndex(css=>css.includes('rgb(20, 30, 40)')));
  assert.ok(!styles[template].includes('IE 10+'));
  assert.ok(styles.some(css=>css.includes('KaTeX_Main') && css.includes('data:font/woff2')));
  assert.equal(document.querySelector('script'),null);
  assert.ok(document.querySelectorAll('d-math .katex').length===2 && document.querySelector('d-math[block] .katex-display'));
  assert.deepEqual(Array.from(document.querySelectorAll('d-article p > d-cite .citation-number'),n=>n.textContent),['[1, 2]','[2]']);
  assert.match(document.querySelector('d-cite d-hover-box[hidden]').textContent,/Zoom In: An Introduction to Circuits.*C\. Olah, N\. Cammarata, L\. Schubert\./s);
  const footnote=document.querySelector('d-footnote#d-footnote-1');
  assert.equal(footnote.querySelector('sup').textContent.trim(),'1');
  assert.match(footnote.querySelector('d-hover-box .footnote-container').textContent,/Footnote text citing \[1\]/);
  assert.match(document.querySelector('d-footnote-list li#d-footnote-1-listing').textContent,/Footnote text/);
  const references=Array.from(document.querySelectorAll('d-citation-list li'));
  assert.deepEqual(references.map(li=>li.id),['olah2020zoom','elhage2022toy']);
  assert.match(references[1].textContent,/Toy Models of Superposition.*Elhage, N\., Hume, T\. and Kaiser, L\., 2022\. Transformer Circuits Thread\./s);
  // Site figures: SVGs inlined with numbered captions and embedded images.
  const overview=document.querySelector('d-title .sn-figma-div svg');
  assert.ok(overview?.querySelector('#overview-svg circle'));
  const metrics=document.querySelector('d-article .sn-figma-div svg');
  assert.equal(metrics.querySelector('tspan tspan').textContent,'Figure 1');
  assert.match(metrics.querySelector('image').getAttribute('href'),/^data:image\/png;base64,/);
  assert.equal(metrics.querySelector('image').hasAttribute('xlink:href'),false);
  assert.ok(audit.assets.some(a=>a.outcome==='saved' && a.source.endsWith('/png/metrics.png')));
  assert.equal(observed(audit,'archive','svg-reference').length,0);
  assert.match(document.querySelector('.cg-div [data-wc-placeholder] a').getAttribute('href'),/^https:\/\/circuits\.example\/2025\/graphs\/methods\.html/);
  // Section counters in headings, the contents and § cross-references.
  assert.deepEqual(Array.from(document.querySelectorAll('d-article h2, d-article h3'),h=>h.textContent.replace(/\s+/g,' ').trim()),
    ['§ 1 Introduction','§ 2 Method','§ 2.1 Detail']);
  assert.equal(document.querySelector('.toc a[href="#method"]').textContent.replace(/\s+/g,' '),'§ 2 Method');
  assert.equal(document.querySelector('d-article p a[href="#method"]').textContent.replace(/\s+/g,' '),'§ 2 Method');
  assert.equal(document.querySelector('d-appendix h3').textContent.replace(/\s+/g,' ').trim(),'§ A Acknowledgments');
  assert.ok(snapshot.html.includes('Olah, C.') && !snapshot.html.includes('C. Olah'),'hover boxes stay out of the text fallback');

  // Without the template file, the article still saves and reports what was missing.
  const partial=new ImportAudit();
  const without=distillLoader(readFile);
  const fallback=await articleSnapshots(distillSource,distillUrl,budgetAssets(async (url,kind)=>
    url.pathname.endsWith('.js')?null:without(url,kind),new AbortController().signal,partial),partial);
  assert.equal(fallback.archive.missingAssets,1);
  assert.equal(observed(partial,'archive','unavailable').find(a=>a.kind==='data').context,'Distill template');
  assert.ok(parseHTML(fallback.archive.html).document.querySelector('d-cite .citation-number'));
});

test('large framework stylesheets keep the rules this page uses, escaped utility classes and range media queries',async()=>{
  // Reduced from OpenAI's 640 KB Tailwind sheet and Goodfire's fluid root font size.
  const url=new URL('https://news.example/index/story/');
  const unused=Array.from({length:16000},(_,i)=>'.unused-'+i+'{color:red;padding:'+i+'px}').join('\n');
  const css=unused+'\n.nav-desktop\\:hidden{display:none}\n.\\[clip-path\\:inset\\(0_0_100\\%_0\\)\\]{clip-path:inset(0 0 100% 0)}'+
    '\n.md\\:flex:hover{display:flex}\n.never\\:used{color:blue}\n@media (width<=1440px){html{font-size:calc(.39866rem + .66815vw)}}'+
    '\n@media (400px<width){.wide{margin:0}}\n@media print{.unused-print{color:red}}\n.icon{background:url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 4 4%22%3E%3Ccircle r=%222%22 cx=%222%22 cy=%222%22/%3E%3C/svg%3E")}'+
    '\n.quote::before{content:"</style><b>"}';
  assert.ok(css.length>512000);
  const source='<html><head><link rel="stylesheet" href="/app.css"></head><body><main><h1 class="quote">Story</h1>'+
    '<nav id="drawer" class="nav-desktop:hidden [clip-path:inset(0_0_100%_0)] md:flex">Menu <button type="submit" form="x" class="icon">Open</button></nav><p class="wide">Text.</p></main></body></html>';
  const audit=new ImportAudit();
  const result=await articleSnapshots(source,url,async (asset,kind)=>kind==='style'?withBytes(asset,Buffer.from(css),'text/css'):null,audit);
  const {document}=parseHTML(result.archive.html);
  const saved=Array.from(document.querySelectorAll('style'),style=>style.textContent).join('\n');
  assert.ok(saved.length<5000,'unused rules are dropped');
  for (const kept of ['.nav-desktop\\:hidden{display:none}','.\\[clip-path\\:inset\\(0_0_100\\%_0\\)\\]','.md\\:flex:hover','(width<=1440px)','(400px< width)'])
    assert.ok(saved.includes(kept),kept);
  assert.ok(!saved.includes('never\\:used') && !saved.includes('unused-print'));
  assert.match(saved,/url\("data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+"\)/);
  assert.ok(saved.includes('content:"\\3c /style>\\3c b>"'));
  assert.equal(observed(audit,'archive','stylesheet-size-limit').length,0);
  // Buttons keep their labels and icons as inert buttons.
  const button=document.querySelector('#drawer button');
  assert.equal(button.getAttribute('type'),'button');
  assert.equal(button.hasAttribute('form'),false);
});

test('KaTeX auto-render math is typeset with the delimiters the page passes',async()=>{
  // Reduced from the reward-hacking article, which renders TeX with KaTeX in the browser.
  const source='<html><head><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">'+
    '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js" '+
    'onload="renderMathInElement(document.body, {delimiters: [{left: \'$$\', right: \'$$\', display: true}, {left: \'\\\\(\', right: \'\\\\)\', display: false}], ignoredTags: [\'code\']});"></script>'+
    '</head><body><article><h1>Math</h1><p>Sample \\(k\\) rollouts for each of \\(M\\) prompts, with $$g=\\frac{1}{M}\\sum_{m} A_{m}$$ and \\(\\{x\\}\\).</p>'+
    '<p><code>\\(raw\\)</code> and $5 or \\[not a delimiter here\\].</p><p id="plain">Today&rsquo;s LMs are known &amp; <em>learning</em> is hard.</p></article></body></html>';
  const result=await articleSnapshots(source,new URL('https://blog.example/post.html'),async ()=>null);
  const {document}=parseHTML(result.archive.html);
  assert.equal(document.querySelectorAll('p .katex').length,4);
  assert.equal(document.querySelectorAll('p .katex-display').length,1);
  assert.equal(document.querySelector('code').textContent,'\\(raw\\)');
  assert.match(document.body.textContent,/\$5 or \\\[not a delimiter here\\\]/);
  assert.ok(!/\\\(k\\\)|\$\$g/.test(document.body.textContent));
  // Text without math keeps every node, including those split at character references.
  assert.equal(document.querySelector('#plain').textContent,'Today’s LMs are known & learning is hard.');
});

test('a chart whose script reveals series from a button replays as a script figure, and muted autoplay loops keep playing',async()=>{
  // Reduced from the reward-hacking article's Figure 4 and its looping MP4 figures.
  const shapes=Array.from({length:900},(_,i)=>'<circle cx="'+(i%30)+'" cy="'+(i%29)+'" r=".2"/>').join('');
  const source='<html><body><article><h1>Figures</h1><figure id="fig-3"><div id="fig3-int"><svg viewBox="0 0 30 30">'+shapes+
    '<path id="curve-infl--a" d="M0 0L30 30"/></svg><div class="fig4-spoil"><button type="button" id="fig4-spoil-btn">Spoil our results</button></div></div>'+
    '<figcaption>Figure 4.</figcaption></figure><figure id="loop"><video src="loop.mp4" autoplay loop muted playsinline></video></figure>'+
    '<script>(function(){var box=document.getElementById(\'fig3-int\'),btn=document.getElementById(\'fig4-spoil-btn\');'+
    'box.querySelector(\'#curve-infl--a\').style.opacity=0;btn.onclick=function(){box.querySelector(\'#curve-infl--a\').style.opacity=1;};})();</script>'+
    '</article></body></html>';
  const result=await articleSnapshots(source,new URL('https://blog.example/post.html'),async (url,kind)=>kind==='video'?withBytes(url,mp4,'video/mp4'):null);
  assert.equal(result.archive.figures.length,1);
  assert.match(result.archive.figures[0].markup,/id="fig-3"/);
  assert.match(result.archive.figures[0].script,/fig4-spoil-btn/);
  const {document}=parseHTML(result.archive.html);
  assert.ok(document.querySelector('#fig-3 [data-wc-figure-slot], #fig-3[data-wc-figure-slot]') || document.querySelector('[data-wc-figure-slot]'));
  assert.equal(document.querySelectorAll('#fig-3 svg circle').length,900,'the static chart stays under the replay');
  const video=document.querySelector('video[data-wc-video]');
  assert.equal(video.getAttribute('data-wc-video'),digest);
  assert.ok(video.hasAttribute('data-wc-autoplay') && video.hasAttribute('loop') && video.hasAttribute('muted'));
});

test('script-placed margin notes float beside their markers, and narrow windows show the footnote list',async()=>{
  // Reduced from the reward-hacking article's sidenote script.
  const source='<html><head><style>.text { max-width: 704px; margin: 0 auto; } .footnotes { display: none; } '+
    '.sidenote { position: absolute; display: none; } .sidenotes-on .sidenote { display: block; }</style></head><body><div class="post"><div class="text">'+
    '<h1>Notes</h1><p>Claim<sup class="fnref" id="fnref-1"><a href="#fn-1">1</a></sup> and more text.</p></div>'+
    '<div class="text footnotes"><ol><li id="fn-1">The <a href="#sec-2">detail</a>. <a class="fnback" href="#fnref-1">&#8617;</a></li></ol></div></div>'+
    '<script>(function () { var refs = Array.prototype.slice.call(document.querySelectorAll(\'sup.fnref > a[href^="#fn-"]\'));'+
    ' var d = document.createElement(\'aside\'); d.className = \'sidenote\'; var GAP = 60, W = 250, MIN = 180; })();</script></body></html>';
  const result=await articleSnapshots(source,new URL('https://blog.example/post.html'),async ()=>null);
  const {document}=parseHTML(result.archive.html);
  const note=document.querySelector('p > sup.fnref + span.sidenote[data-wc-sidenote]');
  assert.equal(note.textContent.trim(),'1The detail.');
  assert.equal(note.querySelector('a[href="#sec-2"]').textContent,'detail');
  const css=Array.from(document.querySelectorAll('style'),style=>style.textContent).join('\n');
  assert.ok(css.includes('@media (min-width:1232px){[data-wc-sidenote].sidenote{display:block;position:relative;float:right;clear:right;'));
  assert.ok(css.includes('.footnotes{display:block !important}'));
});

test('arXiv HTML papers keep layered stylesheets and their <object> SVG figures, drawing large ones as PNG',async t=>{
  // Reduced from https://arxiv.org/html/2405.14860v3: its stylesheet imports ar5iv and the
  // theme into cascade layers, and LaTeXML embeds figures with <object type="image/svg+xml">.
  const url=new URL('https://arxiv.org/html/2405.14860v3');
  const dir=await mkdtemp(join(tmpdir(),'wc-svg-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const local=join(dir,'local.png');
  await writeFile(local,png);
  const dots=Array.from({length:12000},(_,i)=>'<path transform="matrix(1,0,0,-1,'+(i%396)+','+(i%144)+')" d="M-1.5-1.5H1.5V1.5H-1.5Z" fill="#1f77b4"/>').join('\n');
  const figure=extra=>'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="396pt" height="144pt" viewBox="0 0 396 144">'+
    extra+'<rect width="396" height="144" fill="#fff"/>'+dots+'</svg>';
  const large=figure('');
  assert.ok(large.length>480000);
  const small='<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/></svg>';
  const files={
    '/static/papers.css':'@import "/static/ar5iv.css" layer(ar5iv);\n@import "/static/theme.css" layer(arxiv-theme) supports(display:grid) screen;\n@layer ar5iv, arxiv-theme;',
    '/static/ar5iv.css':'@layer base{.ltx_page_main{max-width:52rem}}',
    '/static/theme.css':'.ltx_title{color:#222}',
    '/html/2405.14860v3/large.svg':large,
    '/html/2405.14860v3/probe.svg':figure('<image href="'+local+'" width="396" height="144"/><image xlink:href = \'file://'+local+'\' width="396" height="144"/>'),
    '/html/2405.14860v3/small.svg':small,
  };
  const source='<html><head><link rel="stylesheet" href="/static/papers.css"></head><body><article class="ltx_document">'+
    '<h1 class="ltx_title">Not All Language Model Features Are One-Dimensionally Linear</h1><p>Paper text.</p>'+
    '<figure id="S3.F2"><object type="image/svg+xml" data="2405.14860v3/large.svg" id="S3.F2.g1" class="ltx_graphics" style="width:39.748em;height:14.454em" width="528" height="192"></object></figure>'+
    '<figure id="S4.F3"><object type="image/svg+xml" data="2405.14860v3/probe.svg" id="S4.F3.g1" style="width:39.748em;height:14.454em" width="528" height="192"></object></figure>'+
    '<figure id="S5.F4"><object data="2405.14860v3/small.svg" id="S5.F4.g1"></object></figure>'+
    '<object type="application/x-shockwave-flash" data="2405.14860v3/movie.swf"></object></article></body></html>';
  const audit=new ImportAudit();
  const result=await articleSnapshots(source,url,async (asset,kind)=>{
    const body=files[asset.pathname];
    return body===undefined?null:withBytes(asset,Buffer.from(body),asset.pathname.endsWith('.svg')?'image/svg+xml':'text/css');
  },audit);
  const {document}=parseHTML(result.archive.html);
  const css=Array.from(document.querySelectorAll('style'),style=>style.textContent).join('\n').replace(/\s+/g,' ');
  assert.match(css,/@layer ar5iv ?\{ ?@layer base ?\{ ?\.ltx_page_main ?\{ ?max-width: ?52rem/);
  assert.match(css,/@layer arxiv-theme ?\{ ?@supports \(display:grid\) ?\{ ?@media screen ?\{ ?\.ltx_title/);
  assert.ok(!/@media layer|@import/.test(css));
  const image=id=>document.getElementById(id);
  assert.equal(image('S3.F2.g1').localName,'img');
  assert.equal(image('S3.F2.g1').getAttribute('style'),'width:39.748em;height:14.454em');
  const pngOf=id=>Buffer.from(image(id).getAttribute('src').replace(/^data:image\/png;base64,/,''),'base64');
  const drawn=pngOf('S3.F2.g1');
  assert.ok(drawn.subarray(0,8).equals(png.subarray(0,8)));
  // Twice the width the page lays the figure out at (39.748em).
  assert.equal(drawn.readUInt32BE(16),Math.floor(2*39.748*16));
  assert.ok(drawn.length<200000);
  // A local file path in an href never reaches the drawing.
  assert.ok(pngOf('S4.F3.g1').equals(drawn));
  assert.match(image('S5.F4.g1').getAttribute('src'),/^data:image\/svg\+xml;base64,/);
  assert.equal(document.querySelectorAll('object').length,0);
  assert.equal(observed(audit,'archive','interactive-media').length,1);
  assert.ok(audit.assets.some(a=>/large\.svg$/.test(a.source) && /Drew the \d+-byte SVG as a PNG/.test(a.detail)));
});
