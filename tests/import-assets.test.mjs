import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { articleSnapshots, assetSizeLimit, budgetAssets, ImportAudit, ImportError } from '../dist/import-document.js';

const sites=JSON.parse(await readFile(new URL('./import-asset-sites.json',import.meta.url),'utf8'));
const page=new URL(sites[0].url);
const article=body=>'<html><head><link rel="stylesheet" href="/theme.css"></head><body><article>'+
  '<h1>Import asset fixture</h1><p>This passage provides readable article text.</p>'+body+'</article>'+
  '<nav><img src="/logo.png" alt="Navigation logo"></nav></body></html>';
const png=await sharp({create:{width:3,height:2,channels:3,background:'orange'}}).png().toBuffer();
const withBytes=(url,body,contentType)=>({url,body,contentType});
const observed=(audit,layout,code)=>audit.assets.filter(a=>a.layout===layout && a.code===code);

test('the two layouts explain images, video posters, canvas, publisher CSS and failed asset requests',async()=>{
  // Reduced cases from the reward-hacking page, plus controlled network failures.
  const source=article('<figure id="fig-2"><img src="figures/rh/fig_toy_example.png" alt="Example"></figure>'+
    '<figure id="vid-explainer"><video src="explainer.mp4" poster="cover.jpg"></video></figure>'+
    '<figure id="anim-rollouts"><canvas></canvas></figure>'+
    '<img src="/missing.png"><img src="/not-image.png"><img src="/corrupt.png">'+
    '<svg width="10" height="10"><use href="/sprite.svg#icon"></use></svg>');
  const requests=[];
  const fetch=async (url,kind)=>{
    requests.push(url.href);
    if (url.pathname==='/missing.png') throw new ImportError('The source did not provide a public document (HTTP 404).',422,'http-status');
    if (url.pathname==='/not-image.png') assetSizeLimit(kind,'text/html');
    if (url.pathname==='/corrupt.png') return withBytes(url,Buffer.from('unrecognized image'),'image/png');
    if (kind==='style') return withBytes(new URL('https://cdn.example.org/layout/theme.css'),
      Buffer.from('@font-face {font-family:test;src:url("face.woff2")} body {background-image:url("paper.png")}'),'text/css');
    if (kind==='font') throw Object.assign(new Error('Font host could not be resolved.'),{code:'ENOTFOUND'});
    return withBytes(url,png,'image/png');
  };
  const audit=new ImportAudit();
  const run=trace=>articleSnapshots(source,page,budgetAssets(fetch,new AbortController().signal,trace),'both',trace);
  const snapshot=await run(audit);
  assert.deepEqual(audit.errors,{});
  assert.equal(requests.filter(u=>u.endsWith('/missing.png')).length,1);
  for (const layout of ['reader','archive']) {
    assert.equal(observed(audit,layout,'http-status')[0].source,page.origin+'/missing.png');
    assert.match(observed(audit,layout,'http-status')[0].detail,/404/);
    assert.match(observed(audit,layout,'unsupported-content-type')[0].detail,/text\/html/);
    assert.deepEqual(observed(audit,layout,'interactive-media').map(x=>x.context),['#vid-explainer','#anim-rollouts']);
    assert.equal(observed(audit,layout,'svg-reference')[0].outcome,'omitted');
    assert.ok(audit.assets.some(x=>x.layout===layout && x.outcome==='saved' && x.source.endsWith('fig_toy_example.png') && x.context.includes('#fig-2')));
  }
  assert.equal(observed(audit,'reader','image-format').length,1);
  assert.equal(observed(audit,'archive','unsupported-bytes').length,1);
  assert.ok(observed(audit,'reader','reader-selection').some(x=>x.source.endsWith('/logo.png')));
  assert.equal(observed(audit,'reader','reader-styling').length,1);
  assert.equal(observed(audit,'archive','dns')[0].source,'https://cdn.example.org/layout/face.woff2');
  assert.ok(audit.assets.some(a=>a.layout==='archive' && a.source==='https://cdn.example.org/layout/paper.png' && a.outcome==='saved'));
  assert.ok(observed(audit,'archive','embedded-image').some(x=>x.source.endsWith('/cover.jpg')));
  assert.ok(!requests.some(u=>u.endsWith('.mp4') || u.includes('sprite.svg')));
  assert.deepEqual(snapshot,await run(undefined),'enabling diagnostics leaves the saved documents identical');
});

test('reports distinguish the image count, shared request budget, byte budget and deadline',async()=>{
  const audit=new ImportAudit();
  const signal=new AbortController();
  const fetch=async url=>withBytes(url,png,'image/png');
  const imageList=Array.from({length:82},(_,i)=>'<img src="/'+i+'.png">').join('');
  await articleSnapshots(article(imageList),page,budgetAssets(fetch,signal.signal,audit),'both',audit);
  assert.equal(observed(audit,'reader','reader-image-count').length,62);
  assert.ok(observed(audit,'archive','resource-limit').some(x=>x.source.endsWith('/80.png')));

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

test('the CLI writes both previews and an actionable offline report, and can fail on missing assets',async t=>{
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
  assert.equal(row.audit.counts.reader.missing,1);
  assert.ok(observed(row.audit,'archive','not-in-capture').some(a=>a.source===new URL('lost.png',sites[1].url).href && a.context.includes('#one')));
  assert.equal(row.checks.length,4);
  assert.ok(row.checks.every(check=>check.passed));
  for (const file of [row.page,row.archive,row.auditPage,'index.html']) assert.ok((await readFile(join(directory,file))).length>0);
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
  assert.match(await readFile(join(directory,failures[0].auditPage),'utf8'),/before either layout/);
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
  for (const layout of ['reader','archive']) {
    const saved=row.audit.assets.filter(a=>a.layout===layout && a.outcome==='saved').map(a=>a.source);
    assert.ok(saved.includes(cdn+'small') && saved.includes(cdn+'large'));
    assert.match(observed(row.audit,layout,'http-status')[0].detail,/HTTP 403/);
    assert.equal(observed(row.audit,layout,'body-not-captured')[0].source,new URL('no-body.png',final).href);
    assert.equal(observed(row.audit,layout,'not-in-capture')[0].source,new URL('never-requested.png',final).href);
  }
  assert.equal(observed(row.audit,'reader','image-conversion').length,1);
  if (process.env.CHROMIUM_PATH) {
    assert.equal(run('--screenshot').status,1);
    const [render]=await read();
    assert.ok(render.renderIssues.some(i=>i.layout==='archive' && i.code==='browser-decode' && i.source.endsWith('/invalid.png')));
    assert.ok(render.hiddenImages.some(i=>i.layout==='archive' && i.source===cdn+'large' && i.detail.includes('opacity: 0')));
    assert.equal(render.screenshots.length,2);
  }
});
