import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchReferenceResult, searchOpenverse, searchWikimedia } from '../src/keyflow/search';

const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

test('reference search adapters normalize Openverse and Wikimedia results', async () => {
  const openverse = await searchOpenverse('mountain', async () => json({ results: [{ id: 'a', title: 'Hill', creator: 'Ada', license: 'by', license_version: '4.0',
    thumbnail: 'https://img.test/thumb.jpg', url: 'https://img.test/full.jpg', foreign_landing_url: 'https://source.test/a', width: 1200, height: 800 }] }));
  assert.deepEqual(openverse[0], { id: 'openverse:a', title: 'Hill', creator: 'Ada', license: 'BY 4.0', landing: 'https://source.test/a',
    preview: 'https://img.test/thumb.jpg', asset: 'https://img.test/full.jpg', width: 1200, height: 800, source: 'openverse' });

  const wikimedia = await searchWikimedia('mountain', async () => json({ query: { pages: [{ pageid: 7, title: 'File:Peak.jpg', imageinfo: [{
    thumburl: 'https://commons.test/thumb.jpg', url: 'https://commons.test/full.jpg', descriptionurl: 'https://commons.test/file', width: 900, height: 600,
    extmetadata: { Artist: { value: '<b>Lin</b>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } }
  }] }] } }));
  assert.deepEqual(wikimedia[0], { id: 'wikimedia:7', title: 'Peak.jpg', creator: 'Lin', license: 'CC BY-SA 4.0', landing: 'https://commons.test/file',
    preview: 'https://commons.test/thumb.jpg', asset: 'https://commons.test/full.jpg', width: 900, height: 600, source: 'wikimedia' });
});

test('reference result download falls back to the service thumbnail', async () => {
  const seen: string[] = [];
  const blob = await fetchReferenceResult({ id: 'x', title: 'x', landing: 'https://source.test', asset: 'https://blocked.test', preview: 'https://ok.test', source: 'openverse' },
    async (input) => { const url = String(input); seen.push(url); return url.includes('blocked') ? new Response('', { status: 403 }) : new Response(new Blob(['image'], { type: 'image/jpeg' })); });
  assert.deepEqual(seen, ['https://blocked.test', 'https://ok.test']);
  assert.equal(blob.type, 'image/jpeg');
});
