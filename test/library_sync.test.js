// The clip library and its media/ folder: files dropped in by hand, files edited and put back, files gone; the
// owner's watermark answers; the watermark check queue. Uses throwaway folders and small made-up videos.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg } from '../server/lib/config.js';
import { run } from '../server/lib/ff.js';
import { idFromFileName, isMediaFile, Library, planSync } from '../server/library/library.js';
import { FolderSync, MarkQueue } from '../server/library/sync.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-${name}-`));
const noFfmpeg = [cfg.ffmpeg, cfg.ffprobe].some((cmd) => spawnSync(cmd, ['-version']).error) && 'needs ffmpeg and ffprobe';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeVideo(file, seconds, colour = 'blue') {
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=180x320:r=10:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  assert.equal(r.code, 0, r.stderr);
}

// ---------------------------------------------------------------- planning (no disk)
const rec = (id, file, extra = {}) => ({ id, file, media: { bytes: 100 }, ...extra });

test('a new file counts only once two looks a while apart saw it the same', () => {
  const files = [{ name: 'my clip.mp4', size: 500, mtimeMs: 1 }];
  let p = planSync([], files, { now: 1000 });
  assert.deepEqual(p.add, []);
  assert.equal(p.pending.get('my clip.mp4').size, 500);
  p = planSync([], files, { now: 1500, pending: p.pending });
  assert.deepEqual(p.add, []); // not long enough yet
  p = planSync([], files, { now: 3100, pending: p.pending });
  assert.deepEqual(p.add.map((f) => f.name), ['my clip.mp4']);
  // still growing: the clock starts again
  let q = planSync([], [{ name: 'big.mov', size: 10, mtimeMs: 1 }], { now: 0 });
  q = planSync([], [{ name: 'big.mov', size: 20, mtimeMs: 2 }], { now: 2500, pending: q.pending });
  assert.deepEqual(q.add, []);
});

test('files that are not clips, hidden files and half-written files are left alone', () => {
  assert.equal(isMediaFile('a.mp4'), true);
  assert.equal(isMediaFile('A.MOV'), true);
  assert.equal(isMediaFile('pic.jpeg'), true);
  assert.equal(isMediaFile('.DS_Store'), false);
  assert.equal(isMediaFile('clip.part.mp4'), false);
  assert.equal(isMediaFile('notes.txt'), false);
  const files = [{ name: 'clip.part.mp4', size: 5, mtimeMs: 1 }, { name: 'notes.txt', size: 5, mtimeMs: 1 }];
  let p = planSync([], files, { now: 0 });
  p = planSync([], files, { now: 5000, pending: p.pending });
  assert.deepEqual(p.add, []);
});

test('edited files, older records, missing files and files put back', () => {
  const records = [
    rec('a', 'media/a.mp4', { file_mtime_ms: 10 }),
    rec('b', 'media/b.mp4'), // an older record with no file time yet
    rec('c', 'media/c.mp4', { file_mtime_ms: 10 }),
    rec('d', 'media/d.mp4', { file_mtime_ms: 10, missing: true }),
  ];
  const files = [
    { name: 'a.mp4', size: 222, mtimeMs: 20 }, // edited
    { name: 'b.mp4', size: 100, mtimeMs: 5 }, // same size: just note its time
    { name: 'd.mp4', size: 100, mtimeMs: 10 }, // back, unchanged
  ];
  let p = planSync(records, files, { now: 0 });
  assert.deepEqual(p.baseline, [{ id: 'b', mtimeMs: 5 }]);
  assert.deepEqual(p.missing, ['c']);
  assert.deepEqual(p.back, ['d']);
  assert.deepEqual(p.changed, []); // waits for the edit to settle
  p = planSync(records, files, { now: 2500, pending: p.pending });
  assert.deepEqual(p.changed.map((c) => c.id), ['a']);
});

test('ids from file names are safe and never taken twice', () => {
  assert.equal(idFromFileName('My clip (2).mp4', new Set()), 'My_clip_2');
  assert.equal(idFromFileName('../../etc/passwd.mp4', new Set()), 'etc_passwd');
  assert.equal(idFromFileName('a.mp4', new Set(['a', 'a_2'])), 'a_3');
  assert.equal(idFromFileName('….mp4', new Set()), 'clip');
});

// ---------------------------------------------------------------- the library's own record changes
test('giving details clears the prompt; the owner\'s watermark answer is kept apart from the check', () => {
  const dir = tmp('lib');
  const lib = new Library(dir);
  lib.ensureDirs();
  lib.add({ id: 'x', file: 'media/x.mp4', category: null, score: null, tags: [], needs_details: true, watermark: { status: 'found', items: [{ text: '@a', kind: 'text' }], by: 'auto', version: 1, checked_at: 't' } });
  assert.equal(lib.add({ id: 'x', file: 'media/other.mp4' }), null); // an id is never reused
  lib.patch('x', { category: 'fail' });
  assert.equal(lib.get('x').needs_details, true); // a score is still missing
  lib.patch('x', { score: 7 });
  assert.equal(lib.get('x').needs_details, undefined);

  lib.setWatermarkByOwner('x', 'no');
  let wm = lib.get('x').watermark;
  assert.equal(wm.status, 'none');
  assert.equal(wm.by, 'owner');
  assert.equal(wm.auto.status, 'found'); // what the check saw is kept beside his answer
  lib.setWatermarkByOwner('x', 'yes');
  wm = lib.get('x').watermark;
  assert.equal(wm.status, 'found');
  assert.equal(wm.auto.status, 'found');
  lib.setWatermarkByOwner('x', 'auto');
  wm = lib.get('x').watermark;
  assert.equal(wm.by, 'auto');
  assert.equal(wm.status, 'found');
});

// ---------------------------------------------------------------- the folder, for real
test('folder sync: dropped in, edited, gone and back', { skip: noFfmpeg }, async () => {
  const dir = tmp('sync');
  const lib = new Library(dir);
  lib.ensureDirs();
  const checked = [];
  const marks = new MarkQueue({ library: lib, dir, check: async (file) => (checked.push(path.basename(file)), { status: 'none', items: [], captions: [], checked_at: 'now', version: 1 }) });
  const sync = new FolderSync({ library: lib, dir, marks, settleMs: 50 });
  const file = path.join(dir, 'media', 'Funny dog.mp4');
  await makeVideo(file, 2);

  await sync.scan(); // first look: waits
  assert.equal(lib.all().length, 0);
  await wait(80);
  await sync.scan();
  const [r] = lib.all();
  assert.equal(r.id, 'Funny_dog');
  assert.equal(r.file, 'media/Funny dog.mp4');
  assert.equal(r.needs_details, true);
  assert.ok(Math.abs(r.media.duration - 2) < 0.2);
  assert.ok(fs.existsSync(path.join(dir, r.thumb)));
  await wait(100);
  assert.deepEqual(checked, ['Funny dog.mp4']); // the new clip was checked for watermarks
  assert.equal(lib.get('Funny_dog').watermark.status, 'none');

  // he labels it, then edits the file and puts it back under the same name
  lib.patch('Funny_dog', { category: 'dog', score: 8, tags: ['ball'] });
  await wait(20);
  await makeVideo(file, 4, 'red');
  await sync.scan();
  await wait(80);
  await sync.scan();
  const e = lib.get('Funny_dog');
  assert.ok(Math.abs(e.media.duration - 4) < 0.2, 'measured again');
  assert.equal(e.category, 'dog');
  assert.equal(e.score, 8);
  assert.deepEqual(e.tags, ['ball']);
  assert.ok(e.file_changed_at);
  await wait(100);
  assert.equal(checked.length, 2); // checked again after the edit

  // gone: the record stays, marked missing
  fs.renameSync(file, path.join(dir, 'aside.mp4'));
  await sync.scan();
  assert.equal(lib.get('Funny_dog').missing, true);
  // back
  fs.renameSync(path.join(dir, 'aside.mp4'), file);
  await sync.scan();
  assert.equal(lib.get('Funny_dog').missing, undefined);
  assert.equal(lib.all().length, 1);
});

test('a file that cannot be read is left alone until it changes', { skip: noFfmpeg }, async () => {
  const dir = tmp('broken');
  const lib = new Library(dir);
  lib.ensureDirs();
  const sync = new FolderSync({ library: lib, dir, settleMs: 10 });
  fs.writeFileSync(path.join(dir, 'media', 'broken.mp4'), 'not a video');
  await sync.scan();
  await wait(20);
  await sync.scan();
  assert.equal(lib.all().length, 0);
  assert.ok(sync.broken.has('broken.mp4'));
});

test('without ffmpeg a dropped clip is not taken for a broken file, and the message says what to install', async (t) => {
  const saved = cfg.ffprobe;
  cfg.ffprobe = path.join(os.tmpdir(), 'no-such-folder', 'ffprobe');
  const log = t.mock.method(console, 'error', () => {});
  try {
    const dir = tmp('noffmpeg');
    const lib = new Library(dir);
    lib.ensureDirs();
    const sync = new FolderSync({ library: lib, dir, settleMs: 10 });
    fs.writeFileSync(path.join(dir, 'media', 'clip.mp4'), 'x');
    for (let look = 0; look < 3; look++) {
      await sync.scan();
      await wait(20);
    }
    assert.equal(lib.all().length, 0);
    assert.equal(sync.broken.size, 0, 'it is read once ffmpeg is there');
    assert.equal(log.mock.callCount(), 1, 'said once, not at every look');
    assert.match(log.mock.calls[0].arguments[0], /ffprobe was not found\. Install ffmpeg/);
  } finally {
    cfg.ffprobe = saved;
  }
});

test('watermark queue: one at a time, the owner\'s answer is never replaced', async () => {
  const dir = tmp('marks');
  const lib = new Library(dir);
  lib.ensureDirs();
  lib.add({ id: 'a', file: 'media/a.mp4' });
  lib.add({ id: 'b', file: 'media/b.mp4', watermark: { status: 'none', by: 'owner', items: [] } });
  lib.add({ id: 'c', file: 'media/c.mp4', missing: true });
  let busy = 0;
  let most = 0;
  const marks = new MarkQueue({
    library: lib,
    dir,
    check: async () => {
      busy++;
      most = Math.max(most, busy);
      await wait(20);
      busy--;
      return { status: 'found', items: [{ text: '@x', kind: 'text', sure: true }], captions: [], checked_at: 'now', version: 1 };
    },
  });
  assert.equal(MarkQueue.wants(lib.get('a')), true);
  assert.equal(MarkQueue.wants(lib.get('b')), false);
  assert.equal(MarkQueue.wants(lib.get('c')), false);
  marks.addAllDue();
  marks.add('b', { force: true }); // he asked for a fresh check on b
  await wait(150);
  assert.equal(most, 1);
  assert.equal(lib.get('a').watermark.status, 'found');
  assert.equal(lib.get('b').watermark.status, 'none'); // still his answer
  assert.equal(lib.get('b').watermark.auto.status, 'found'); // the check's view, kept beside it
  assert.equal(lib.get('c').watermark, undefined);
});
