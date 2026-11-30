import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseHTML } from 'linkedom';
import { auditBody, caseUrl, checkSite, escape, inspectImages, inspectVideos, summarizeAudit } from './import-audit-report.mjs';
import { harDownloader } from './import-har.mjs';

const { values, positionals }=parseArgs({
  allowPositionals:true,
  options:{
    out:{type:'string',default:'dist/import-previews'},
    source:{type:'string'},
    har:{type:'string'},
    images:{type:'string'},
    assets:{type:'string'},
    audit:{type:'boolean'},
    sites:{type:'string'},
    'fail-on-missing':{type:'boolean'},
    screenshot:{type:'boolean'},
    browser:{type:'string'},
    focus:{type:'string',multiple:true,default:[]},
  },
});
const sites=values.audit?JSON.parse(await readFile(values.sites || new URL('../tests/import-asset-sites.json',import.meta.url),'utf8')):[];
const testCases=new Map(sites.map(site=>[caseUrl(site.url),site]));
const urls=positionals.length?positionals:sites.map(site=>site.url);
if (!urls.length || values.source && (urls.length!==1 || values.har) ||
    (values.images || values.assets) && !values.source || values.focus.length && !values.screenshot || (values['fail-on-missing'] || values.sites) && !values.audit) {
  throw Error('Usage: npm run import:preview -- [--out directory] [--audit [--sites cases.json] [--fail-on-missing]] [--har file | --source captured.html --assets directory] [--screenshot [--browser /path/to/chromium] [--focus selector]] URL [URL ...]');
}

const root=fileURLToPath(new URL('../',import.meta.url));
const out=resolve(values.out);
const write=(name,value)=>writeFile(join(out,name),value);
const original=values.source?await readFile(resolve(values.source),'utf8'):null;

async function localAsset(url,kind,source) {
  const extension=extname(url.pathname).toLowerCase();
  const parts=url.pathname.split('/').filter(Boolean);
  if (!parts.every(part=>/^[a-zA-Z0-9._@%+-]+$/.test(part) && part!=='.' && part!=='..')) return null;
  let bytes;
  if (values.assets) {
    bytes=await readFile(join(resolve(values.assets),url.hostname,...parts)).catch(()=>null);
  }
  if (!bytes && kind==='image' && values.images && url.origin===source.origin &&
      /^\.(?:avif|gif|jpe?g|png|webp|svg)$/.test(extension)) {
    bytes=await readFile(join(resolve(values.images),basename(url.pathname))).catch(()=>null);
  }
  if (!bytes) return null;
  const contentType=kind==='video'?(extension==='.mp4'?'video/mp4':'application/octet-stream'):kind==='data'?'application/octet-stream':kind==='style'?'text/css':kind==='font'?'font/'+extension.slice(1):
    extension==='.svg'?'image/svg+xml':extension==='.jpg'?'image/jpeg':'image/'+extension.slice(1);
  return {body:bytes,url,contentType};
}

const htmlPage=(title,csp,styles,body)=>`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escape(csp)}">
<meta name="referrer" content="no-referrer"><title>${escape(title)}</title>
<style>${styles}</style></head><body>${body}</body></html>`;

await mkdir(join(root,'dist'),{recursive:true});
const scratch=await mkdtemp(join(root,'dist','preview-build-'));
let browser;
try {
  await mkdir(out,{recursive:true});
  const [,clientBundle,baseCss]=await Promise.all([
    build({absWorkingDir:root,entryPoints:['server/import-document.ts'],outfile:join(scratch,'importer.mjs'),
      bundle:true,format:'esm',platform:'node',packages:'external',target:'node22'}),
    build({absWorkingDir:root,entryPoints:['scripts/import-preview-client.ts'],write:false,
      bundle:true,format:'iife',target:'chrome120',minify:true}),
    readFile(join(root,'src/styles.css'),'utf8'),
  ]);
  const { articleSnapshots, importDocument, importUrl, ImportAudit, ImportError, budgetAssets, assetSizeLimit, fileTooLarge }=
    await import(pathToFileURL(join(scratch,'importer.mjs')).href);
  const har=values.har?await harDownloader(values.har,{importUrl,ImportError,fileTooLarge}):undefined;
  const js=clientBundle.outputFiles[0].text;
  const digest=createHash('sha256').update(js).digest('base64');
  const csp=`default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; frame-src 'self'; base-uri 'none'`;
  if (values.screenshot) {
    const {chromium}=await import('playwright-core');
    browser=await chromium.launch({headless:true,executablePath:values.browser || process.env.CHROMIUM_PATH || undefined});
  }

  const rows=[];
  for (const [index,input] of urls.entries()) {
    const row={input};
    const audit=values.audit?new ImportAudit():undefined;
    rows.push(row);
    try {
      const url=importUrl(input);
      const replay=async (asset,kind)=>{
        const file=await localAsset(asset,kind,url);
        if (audit) {
          if (!file) throw new ImportError('No matching file in the offline capture.',422,'not-in-capture');
          const limit=assetSizeLimit(kind,file.contentType);
          if (file.body.length>limit) throw fileTooLarge(limit);
        }
        return file;
      };
      const result=original===null?await importDocument(url.href,audit,har):
        await articleSnapshots(original,url,audit?budgetAssets(replay,new AbortController().signal,audit):replay,audit);
      if (result.kind!=='html') {
        if (audit) audit.errors.source={code:'not-html',detail:'The URL returned a PDF. This preview exercises HTML imports.'};
        throw Error('The URL returned a PDF. This preview exercises HTML imports.');
      }
      const slug=(basename(url.pathname,extname(url.pathname)) || url.hostname).toLowerCase().replace(/[^a-z0-9-]+/g,'-').slice(0,65);
      const name=String(index+1).padStart(2,'0')+'-'+slug;
      row.page=name+'.html';
      row.title=result.title;
      row.source=result.url;
      row.complete=result.complete;
      row.note=result.note;
      row.missingAssets=result.archive.missingAssets;
      row.bytes=Buffer.byteLength(result.archive.html);
      row.sha256=createHash('sha256').update(result.archive.html).digest('hex');
      const site=testCases.get(caseUrl(url.href));
      if (site && audit) row.checks=checkSite(site,'archive',parseHTML(result.archive.html).document,audit.assets);
      const videoFiles=Object.fromEntries((result.videoFiles ?? []).map(({video,body})=>[video.digest,body.toString('base64')]));
      const payload=JSON.stringify({archive:result.archive,videoFiles}).replaceAll('<','\\u003c');
      await write(row.page,htmlPage(result.title+' · saved layout',csp,
        'html,body,iframe {box-sizing:border-box;width:100%;height:100%;margin:0;border:0} iframe {display:block}',
        '<iframe title="Saved article layout" sandbox="allow-same-origin" referrerpolicy="no-referrer"></iframe>'+
        '<script id="snapshot" type="application/json">'+payload+'</script><script>'+js+'</script>'));

      if (browser) {
        row.renderIssues=[];
        row.hiddenImages=[];
        function checkDecoded(rendered) {
          const refs=audit?.assets.filter(a=>a.kind==='image' && a.outcome==='saved' && a.code==='embedded-image');
          function identify(image) {
            const ref=refs?.length===rendered.images?refs[image.index]:undefined;
            return {layout:'archive',source:ref?.source,context:ref?.context || image.alt || 'Image '+(image.index+1)};
          }
          for (const image of rendered.failedImages) row.renderIssues.push({...identify(image),code:'browser-decode',detail:'Chromium could not decode the embedded image.'});
          for (const image of rendered.hiddenImages) row.hiddenImages.push({...identify(image),detail:image.detail});
        }
        const page=await browser.newPage({viewport:{width:1180,height:920},deviceScaleFactor:1});
        try {
          const previewRoot='http://localhost/';
          await page.route('**/*',route=>route.request().url()===previewRoot+row.page?
            route.fulfill({path:join(out,row.page),contentType:'text/html; charset=utf-8'}):route.abort());
          await page.goto(previewRoot+row.page);
          await page.locator('html[data-preview-ready]').waitFor({timeout:5000});
          const frame=page.frameLocator('iframe');
          await frame.locator('body').waitFor({timeout:5000});
          const body=frame.locator('body');
          row.rendered=await body.evaluate(async node=>{
            await node.ownerDocument.fonts.ready;
            return {inlineCharts:node.querySelectorAll('svg').length,svgUses:node.querySelectorAll('svg use').length,
              loadedFonts:[...node.ownerDocument.fonts].filter(font=>font.status==='loaded').length};
          });
          Object.assign(row.rendered,await body.evaluate(inspectImages,'img[src^="data:"]'));
          checkDecoded(row.rendered);
          row.rendered.videos=await inspectVideos(body);
          const renderedDigests=new Set(row.rendered.videos.map(video=>video.digest));
          for (const {digest} of result.archive.videos ?? []) if (!renderedDigests.has(digest)) {
            row.renderIssues.push({layout:'archive',code:'video-playback',context:digest,detail:'The saved MP4 has no player in the rendered page.'});
          }
          for (const video of row.rendered.videos) if (video.error) {
            row.renderIssues.push({layout:'archive',code:'video-playback',context:video.label,detail:video.error});
          }
          row.screenshots=[name+'.png'];
          await page.screenshot({path:join(out,row.screenshots[0])});
          const foundFocus=new Set();
          for (const [focusIndex,selector] of values.focus.entries()) {
            const target=frame.locator(selector).first();
            if (!await target.count()) continue;
            foundFocus.add(selector);
            await target.evaluate(node=>node.scrollIntoView({block:'start'}));
            const section=name+'-section-'+(focusIndex+1)+'.png';
            await page.screenshot({path:join(out,section)});
            row.screenshots.push(section);
          }
          for (const selector of values.focus) if (!foundFocus.has(selector)) throw Error('Screenshot target not found: '+selector);
        } finally {
          await page.close();
        }
        if (row.renderIssues.length) throw Error('Browser verification found '+row.renderIssues.length+' issue(s). See the report.');
      }
      console.log(result.title+' → '+join(out,row.page));
    } catch (error) {
      row.error=error.message;
      if (audit && error.reason==='invalid-url') audit.errors.source={code:error.reason,detail:error.message};
      process.exitCode=1;
      console.error(input+' — '+row.error);
    }
    if (audit) {
      row.audit=summarizeAudit(audit,har?'har':original===null?'live':'replay');
      row.auditPage=String(index+1).padStart(2,'0')+'-assets.html';
      const reportStyles='body {font:16px/1.5 system-ui;color:#18282b;margin:2rem auto;padding:0 1rem;max-width:76rem} '+
        'section {margin:2rem 0} summary {cursor:pointer;font-weight:600} details {margin:1rem 0} '+
        'table {width:100%;border-collapse:collapse} th,td {text-align:left;vertical-align:top;padding:.5rem;border-bottom:1px solid #ddd;overflow-wrap:anywhere} small,code {color:#45575a}';
      await write(row.auditPage,htmlPage('Import assets · '+(row.title ?? row.input),csp,reportStyles,auditBody(row)));
      console.log('Asset report → '+join(out,row.auditPage));
      const {archive}=row.audit.counts;
      if (!audit.errors.source) console.log('Saved layout: '+archive.saved+' saved, '+archive.missing+' missing, '+archive.omitted+' omitted.');
      for (const check of row.checks?.filter(check=>!check.passed) ?? []) {
        console.error('Missing expected '+check.kind+': '+check.expected);
        process.exitCode=1;
      }
      if (Object.keys(audit.errors).length || values['fail-on-missing'] && archive.missing) process.exitCode=1;
    }
  }

  await write('report.json',JSON.stringify(rows,null,2)+'\n');
  const indexStyle=baseCss+'main {max-width:90rem;margin:2rem auto;padding:1rem} li {margin:1rem 0} .captures {display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem} .captures a {display:grid;gap:.4rem;align-content:start} .captures img {width:100%;aspect-ratio:1180/920;object-fit:contain;background:white;border:1px solid #ccd9d8;border-radius:.35rem}';
  const indexCsp=csp.replace('img-src data:',"img-src 'self' data:");
  await write('index.html',htmlPage('Article import previews',indexCsp,indexStyle,'<main><h1>Article import previews</h1>'+
    '<p><a href="report.json">Measurements</a></p><ol>'+rows.map(row=>'<li>'+
      (row.page?'<a href="'+escape(row.page)+'">'+escape(row.title)+'</a>':escape(row.input))+
      (row.auditPage?' · <a href="'+escape(row.auditPage)+'">Asset report</a>':'')+
      (row.error?'<p>'+escape(row.error)+'</p>':'')+
      (row.screenshots?.length?'<p class="captures">'+row.screenshots.map(file=>{
        const section=file.match(/-section-(\d+)\.png$/)?.[1];
        const label=section?'Section '+section:'Screenshot';
        return '<a href="'+escape(file)+'"><img src="'+escape(file)+'" alt="" loading="lazy">'+escape(label)+'</a>';
      }).join('')+'</p>':'')+'</li>').join('')+'</ol></main>'));
} finally {
  await browser?.close();
  await rm(scratch,{recursive:true,force:true});
}
