// The clip library on disk: ids, labels, records, trash. Uses a throwaway folder, never the real library.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanScore, cleanTags, clipId, Library } from '../server/collector/library.js';

function tempLibrary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-lib-'));
  const lib = new Library(dir);
  lib.ensureDirs();
  return { dir, lib };
}

const record = (id, extra = {}) => ({
  id,
  file: `media/${id}.mp4`,
  thumb: `thumbs/${id}.jpg`,
  category: 'fail',
  tags: ['gym'],
  score: 7,
  note: '',
  source: { site: 'instagram', url: 'https://www.instagram.com/p/AAAAA/', shortcode: 'AAAAA', item: 1, of: 1, username: 'u', caption: '', taken_at: null },
  media: { duration: 5, width: 720, height: 1280, fps: 30, has_audio: true, bytes: 10 },
  ...extra,
});

test('clip ids', () => {
  assert.equal(clipId({ site: 'instagram', key: 'CbIDNhuBWcQ' }), 'ig_CbIDNhuBWcQ');
  assert.equal(clipId({ site: 'instagram', key: 'CbIDNhuBWcQ', item: 3, of: 5 }), 'ig_CbIDNhuBWcQ_3');
  assert.equal(clipId({ site: 'youtube', key: 'dQw4w9WgXcQ' }), 'youtube_dQw4w9WgXcQ');
  assert.equal(clipId({ site: 'tiktok', key: '../../etc/passwd' }), 'tiktok_etc_passwd'); // never a path
});

test('labels are cleaned', () => {
  assert.deepEqual(cleanTags(['  #Gym ', 'gym', 'Wet   Floor', '', 'x'.repeat(60)]), ['gym', 'wet floor', 'x'.repeat(40)]);
  assert.deepEqual(cleanTags('a, b ,a'), ['a', 'b']);
  assert.equal(cleanTags(Array.from({ length: 30 }, (_, i) => `t${i}`)).length, 12);
  assert.equal(cleanScore('8'), 8);
  assert.equal(cleanScore(0), null);
  assert.equal(cleanScore(11), null);
  assert.equal(cleanScore(7.5), null);
});

test('put, patch, tags, lookup by source', () => {
  const { dir, lib } = tempLibrary();
  assert.deepEqual(lib.all(), []);
  const a = lib.put(record('ig_AAAAA'));
  assert.ok(a.saved_at && a.updated_at);
  lib.put(record('ig_BBBBB_2', { tags: ['gym', 'pool'], source: { site: 'instagram', shortcode: 'BBBBB', item: 2, of: 4 } }));
  assert.deepEqual(lib.tags(), [{ tag: 'gym', count: 2 }, { tag: 'pool', count: 1 }]);
  assert.equal(lib.fromSource({ site: 'instagram', key: 'BBBBB' }).length, 1);
  assert.equal(lib.fromSource({ url: 'https://www.instagram.com/p/AAAAA/' }).length, 1);

  const patched = lib.patch('ig_AAAAA', { category: 'fall', tags: ['#Slip', 'slip'], score: 9, note: 'good one', file: 'hacked' });
  assert.equal(patched.category, 'fall');
  assert.deepEqual(patched.tags, ['slip']);
  assert.equal(patched.score, 9);
  assert.equal(patched.file, 'media/ig_AAAAA.mp4'); // only labels can change
  assert.equal(lib.patch('nope', { score: 1 }), null);

  // putting the same id again keeps the first saved_at
  const again = lib.put(record('ig_AAAAA', { score: 3 }));
  assert.equal(again.saved_at, a.saved_at);
  assert.equal(lib.all().length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'clips.json'), 'utf8')).version, 1);
});

test('trash moves the files and keeps a note of the record', () => {
  const { dir, lib } = tempLibrary();
  lib.put(record('ig_AAAAA'));
  fs.writeFileSync(path.join(dir, 'media/ig_AAAAA.mp4'), 'video');
  fs.writeFileSync(path.join(dir, 'thumbs/ig_AAAAA.jpg'), 'thumb');
  assert.ok(lib.trash('ig_AAAAA'));
  assert.equal(lib.all().length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'media/ig_AAAAA.mp4')), false);
  const inTrash = fs.readdirSync(path.join(dir, 'trash'));
  assert.equal(inTrash.filter((f) => f.endsWith('ig_AAAAA.mp4')).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'trash/trashed.json'), 'utf8'))[0].id, 'ig_AAAAA');
  assert.equal(lib.trash('ig_AAAAA'), null);
});
