import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HeldArchives } from '../dist/import-document.js';

test('held layouts are handed out once, to their owner, for the matching digest',() => {
  const held=new HeldArchives(1024,60000);
  const json=JSON.stringify({version:1,html:'<p>café 😀</p>',missingAssets:0});
  const digest=held.hold('owner',json);
  // The browser hashes the UTF-8 bytes of the same JSON text.
  assert.equal(digest,createHash('sha256').update(new TextEncoder().encode(json)).digest('hex'));
  assert.equal(held.take('other',digest),null);
  assert.equal(held.take('owner','0'.repeat(64)),null);
  assert.equal(held.take('owner',digest)?.toString('utf8'),json);
  assert.equal(held.take('owner',digest),null);
  assert.equal(held.size,0);
});

test('a new import replaces the owner\'s held layout and the byte budget is enforced',() => {
  const held=new HeldArchives(100,60000);
  const first=held.hold('owner','x'.repeat(60));
  const second=held.hold('owner','y'.repeat(60));
  assert.equal(held.take('owner',first),null);
  assert.equal(held.hold('someone','z'.repeat(60)),null,'over budget: the browser uploads instead');
  assert.equal(held.take('owner',second)?.length,60);
  assert.ok(held.hold('someone','z'.repeat(60)));
});
