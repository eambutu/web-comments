import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { articleSnapshots, importDocument, importUrl, isPublicAddress } from '../dist/import-document.js';

test('document imports accept public addresses and reject non-public connections',async () => {
  assert.equal(importUrl('https://example.org/read#paragraph').href,'https://example.org/read');
  for (const url of ['file:///a.pdf','https://name:pass@example.org','https://example.org:9443']) {
    assert.throws(()=>importUrl(url),/public/);
  }
  for (const address of ['127.0.0.1','10.0.0.1','169.254.169.254','100.64.0.1','::1','::ffff:127.0.0.1','fe80::1','fc00::2']) {
    assert.equal(isPublicAddress(address),false,address);
  }
  assert.equal(isPublicAddress('8.8.4.4'),true);
  await assert.rejects(importDocument('http://127.0.0.1'),/unavailable for public imports/);
});

test('saved layouts inline styles relative to each final stylesheet URL and replay deterministically',async () => {
  const url=new URL('https://example.org/articles/story');
  const source='<html><head><link rel="stylesheet" href="/theme.css"></head><body class="paper">'+
    '<article><h1>Field notes</h1><p>A passage for an offline reader.</p></article></body></html>';
  const requests=[];
  const load=async (address,kind)=>{
    requests.push([address.href,kind]);
    if (address.pathname==='/theme.css') return {url:new URL('https://cdn.example.org/v1/theme.css'),
      body:Buffer.from('@import "colors.css" screen; .paper {background-image:url(missing.png)}'),contentType:'text/css'};
    if (address.href==='https://cdn.example.org/v1/colors.css') return {url:address,
      body:Buffer.from('h1 {color: navy}'),contentType:'text/css'};
    return null;
  };
  const first=await articleSnapshots(source,url,load);
  assert.deepEqual(requests,[
    ['https://example.org/theme.css','style'],['https://cdn.example.org/v1/missing.png','image'],
    ['https://cdn.example.org/v1/colors.css','style'],
  ]);
  assert.equal(first.html,'<!--web-comments:saved-layout-text:1--><pre>Field notes\nA passage for an offline reader.</pre>');
  assert.equal(first.archive.missingAssets,1);
  const {document}=parseHTML(first.archive.html);
  assert.equal(document.body.className,'paper');
  assert.match(document.querySelector('style').textContent,/@media screen/);
  assert.match(document.querySelector('style').textContent,/color: navy/);
  assert.doesNotMatch(first.archive.html,/colors\.css|missing\.png|<link/);
  assert.deepEqual((await articleSnapshots(source,url,load)).archive,first.archive);
});

test('long articles keep the saved layout and a bounded text fallback',async () => {
  const url=new URL('https://example.org/long');
  const source='<html><body><article><h1>Long article</h1><p>'+('text '.repeat(150_000))+'</p></article></body></html>';
  const archive=await articleSnapshots(source,url,async()=>null);
  assert.equal(archive.title,'Long article');
  assert.equal(archive.archive.version,1);
  assert.ok(Buffer.byteLength(archive.html)<750000);
  assert.match(archive.html,/^<!--web-comments:saved-layout-text:1--><pre>/);
});

test('inline SVG charts count separately from the 100000-element document limit',async () => {
  // Reduced from Goodfire's "Neurons as an Interpretable Basis": about 13700 HTML elements
  // and 18500 SVG shapes, including one scatter plot with over 13000 circles.
  const url=new URL('https://www.goodfire.com/research/neurons-as-an-interpretable-basis');
  const scatter=n=>'<svg viewBox="0 0 100 100" aria-label="Neuron activations">'+
    Array.from({length:n},(_,i)=>'<circle cx="'+(i%100)+'" cy="'+(i%97)+'" r="0.4"/>').join('')+'</svg>';
  const page=(paragraphs,circles)=>'<html><body><article><h1>Neurons as an Interpretable Basis</h1>'+
    '<p>'+'<span>word</span> '.repeat(paragraphs)+'</p>'+('<figure>'+scatter(circles/2)+'</figure>').repeat(2)+'</article></body></html>';
  const load=async()=>null;
  const result=await articleSnapshots(page(13000,18500),url,load);
  assert.equal(result.title,'Neurons as an Interpretable Basis');
  assert.ok(result.archive,'the Saved layout keeps the chart page');
  assert.equal(parseHTML(result.archive.html).document.querySelectorAll('svg circle').length,18500);
  // Goodfire's "Discovering Neuron Communities" marks up token highlights with about 54000 elements.
  assert.ok((await articleSnapshots(page(54000,0),url,load)).archive);
  await assert.rejects(articleSnapshots(page(100500,0),url,load),/exceeded 100000 elements outside inline SVG/);
  await assert.rejects(articleSnapshots(page(10,100_500),url,load),/inline SVG exceeded 100000 elements/);
});
