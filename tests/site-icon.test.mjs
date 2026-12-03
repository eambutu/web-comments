import assert from 'node:assert/strict';
import test from 'node:test';
import { iconCandidates, iconType } from '../dist/import-document.js';

test('picks the page’s declared favicon, preferring scalable then 32px and up', () => {
  const page=new URL('https://news.example/2026/story');
  const html='<html><head><base href="https://cdn.example/site/">'+
    '<link rel="apple-touch-icon" href="touch.png" sizes="180x180">'+
    '<link rel="icon" href="/16.png" sizes="16x16"><link rel="icon" href="/48.png" sizes="48x48">'+
    '<link rel="mask-icon" href="mask.svg"><link rel="shortcut icon" href="favicon.svg" type="image/svg+xml">'+
    '<link rel="icon" href="javascript:alert(1)"></head><body><link rel="icon" href="/late.png"></body></html>';
  assert.deepEqual(iconCandidates(html,page).map(candidate=>candidate.url.href),[
    'https://cdn.example/site/favicon.svg','https://cdn.example/48.png','https://cdn.example/16.png','https://cdn.example/site/touch.png',
  ]);
  assert.deepEqual(iconCandidates('<p>No head here</p>',page),[]);
});

test('names icon types from their bytes, whatever the server declared', () => {
  assert.equal(iconType(Buffer.from([0x89,0x50,0x4e,0x47,13,10]),'application/octet-stream'),'image/png');
  assert.equal(iconType(Buffer.from([0,0,1,0,1,0]),'text/plain'),'image/x-icon');
  assert.equal(iconType(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'),'text/xml'),'image/svg+xml');
  assert.equal(iconType(Buffer.from('<!doctype html><title>Not found</title>'),'text/html'),null);
});
