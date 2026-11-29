import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseHTML } from 'linkedom';
import { chromium } from 'playwright-core';
import postcss from 'postcss';
import { escape } from '../scripts/import-audit-report.mjs';

const {values}=parseArgs({options:{
  source:{type:'string'},out:{type:'string',default:'dist/canvas-preview'},browser:{type:'string'},
}});
if (!values.source) throw Error('Pass --source with the saved HTML of Jiaxin Wen’s reward-hacking article.');
const {document}=parseHTML(await readFile(values.source,'utf8'));
const figure=document.querySelector('figure#anim-rollouts');
const script=figure?.nextElementSibling;
assert.ok(figure && script?.localName==='script','The capture must contain the rollout figure and its inline script.');
const js=script.textContent;
// The experiment replays only the inspected figure from publisher revision bb158fe.
const figureHash=createHash('sha256').update(figure.outerHTML).update('\0').update(js).digest('hex');
assert.equal(figureHash,'9e61c2c4d9d8e45b981f604384e2106c0765fc1c3bb440e0479dda2298fadd64','The publisher figure or script changed.');
const rules=[];
for (const style of document.querySelectorAll('style')) {
  postcss.parse(style.textContent).walkRules(rule=>{
    if (rule.selector.includes('.rollout-anim')) rules.push(rule.toString());
  });
}
const hash=createHash('sha256').update(js).digest('base64');
const policy="default-src 'none'; script-src 'sha256-"+hash+"'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const meta=content=>'<meta http-equiv="Content-Security-Policy" content="'+escape(content)+'">';
const styles=rules.join('\n').replaceAll('<','\\3c ');
const inner='<!doctype html><html lang="en"><head><meta charset="utf-8">'+meta(policy+"; frame-src 'none'")+
  '<style>body{margin:0;font:16px/1.5 system-ui;color:#282725}figcaption{margin-top:1rem}'+styles+'</style></head><body>'+
  figure.outerHTML+'<script>'+js+'</script></body></html>';
const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  meta(policy+"; frame-src 'self'")+'<title>Jiaxin Wen · Rollout animation</title>'+
  '<style>html,body{margin:0;height:100%}iframe{width:100%;height:100%;border:0}</style></head><body>'+
  '<iframe title="Rollout animation from Jiaxin Wen’s article" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="'+
  escape(inner)+'"></iframe></body></html>';
await mkdir(values.out,{recursive:true});
const file=join(values.out,'rollout-animation.html');
await writeFile(file,html);

const browser=await chromium.launch({executablePath:values.browser || process.env.CHROMIUM_PATH});
try {
  const page=await browser.newPage({viewport:{width:750,height:340}});
  const url='http://localhost/rollout-animation.html';
  const outside=[];
  await page.route('**/*',route=>{
    if (route.request().url()===url) return route.fulfill({path:file,contentType:'text/html'});
    outside.push(route.request().url());
    return route.abort();
  });
  await page.goto(url);
  const frame=page.frameLocator('iframe');
  const canvas=frame.locator('canvas');
  assert.equal(await canvas.evaluate(el=>el.ownerDocument.defaultView.origin),'null');
  const counter=frame.locator('.ra-n');
  await counter.filter({hasText:/^\d+$/}).waitFor();
  const start=await counter.textContent();
  const pixels=await canvas.screenshot();
  await counter.filter({hasText:new RegExp('^'+start+'$')}).waitFor({state:'hidden',timeout:10000});
  assert.notDeepEqual(await canvas.screenshot(),pixels,'The canvas pixels should change as the rollout count advances.');
  await frame.locator('figure').screenshot({path:join(values.out,'rollout-animation.png')});
  assert.deepEqual(outside,[]);
  console.log('Verified offline canvas animation and saved '+file);
} finally {
  await browser.close();
}
