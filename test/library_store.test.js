// The clip library on disk: labels, records, trash. Uses a throwaway folder, never the real library.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanScore, cleanTags, Library } from '../server/library/library.js';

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
  media: { duration: 5, width: 720, height: 1280, fps: 30, has_audio: true, bytes: 10 },
  ...extra,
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

test('add, patch, tags', () => {
  const { dir, lib } = tempLibrary();
  assert.deepEqual(lib.all(), []);
  const a = lib.add(record('clip_a'));
  assert.ok(a.saved_at && a.updated_at);
  lib.add(record('clip_b', { tags: ['gym', 'pool'] }));
  assert.deepEqual(lib.tags(), [{ tag: 'gym', count: 2 }, { tag: 'pool', count: 1 }]);

  const patched = lib.patch('clip_a', { category: 'fall', tags: ['#Slip', 'slip'], score: 9, note: 'good one', file: 'hacked' });
  assert.equal(patched.category, 'fall');
  assert.deepEqual(patched.tags, ['slip']);
  assert.equal(patched.score, 9);
  assert.equal(patched.file, 'media/clip_a.mp4'); // only labels can change
  assert.equal(lib.patch('nope', { score: 1 }), null);

  // an id that is taken is never written over
  assert.equal(lib.add(record('clip_a', { score: 3 })), null);
  assert.equal(lib.get('clip_a').score, 9);
  assert.equal(lib.all().length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'clips.json'), 'utf8')).version, 1);
});

test('trash moves the files and keeps a note of the record', () => {
  const { dir, lib } = tempLibrary();
  lib.add(record('clip_a'));
  fs.writeFileSync(path.join(dir, 'media/clip_a.mp4'), 'video');
  fs.writeFileSync(path.join(dir, 'thumbs/clip_a.jpg'), 'thumb');
  assert.ok(lib.trash('clip_a'));
  assert.equal(lib.all().length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'media/clip_a.mp4')), false);
  const inTrash = fs.readdirSync(path.join(dir, 'trash'));
  assert.equal(inTrash.filter((f) => f.endsWith('clip_a.mp4')).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'trash/trashed.json'), 'utf8'))[0].id, 'clip_a');
  assert.equal(lib.trash('clip_a'), null);
});
