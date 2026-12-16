// The clip library and reels: a clip replaced while its watermark check runs, the "Reel started" window, and the
// reel the library makes. Throwaway folders only: the real clip library, projects and data are never touched.
// Run with: node --test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg, ROOT } from '../server/lib/config.js';
import { run } from '../server/lib/ff.js';
import { createProject } from '../server/editor/projects.js';
import { Library } from '../server/library/library.js';
import { FolderSync, MarkQueue } from '../server/library/sync.js';
import { WATERMARK_VERSION } from '../server/qc/watermark.js';
import { fitMode } from '../web/editor/model.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-r2-${name}-`));
const noFfmpeg = [cfg.ffmpeg, cfg.ffprobe].some((cmd) => spawnSync(cmd, ['-version']).error) && 'needs ffmpeg and ffprobe';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 8000) => {
  for (const t0 = Date.now(); !ok(); await wait(20)) if (Date.now() - t0 > ms) throw new Error('timed out');
};

// everything this file writes goes to throwaway folders (categories are copied, read only)
Object.assign(cfg, { clipLibrary: tmp('clips'), projectsDir: tmp('projects'), exportsDir: tmp('exports'), localDir: tmp('local'), dataDir: tmp('data') });
fs.copyFileSync(path.join(ROOT, 'data', 'categories.json'), path.join(cfg.dataDir, 'categories.json'));

async function makeVideo(file, seconds, colour = 'blue', size = '180x320') {
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=${size}:r=10:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  assert.equal(r.code, 0, r.stderr);
}

// what a fake check says: the old file had someone's name on it, the new one is clean
const verdict = (old) => ({ status: old ? 'found' : 'none', items: old ? [{ text: '@old_owner', kind: 'text', sure: true }] : [], captions: [], checked_at: new Date().toISOString(), version: WATERMARK_VERSION });

// ---------------------------------------------------------------- a clip replaced while its check runs
test('a clip replaced while its watermark check runs is checked again, and the old verdict is not kept', { skip: noFfmpeg }, async () => {
  const dir = tmp('race');
  const lib = new Library(dir);
  lib.ensureDirs();
  let release;
  const gate = new Promise((r) => (release = r));
  const seen = [];
  const marks = new MarkQueue({
    library: lib,
    dir,
    check: async (file) => {
      seen.push(fs.statSync(file).size);
      const first = seen.length === 1;
      if (first) await gate; // the first check is still reading when the file is replaced
      return verdict(first);
    },
  });
  const sync = new FolderSync({ library: lib, dir, marks, settleMs: 50 });
  const file = path.join(dir, 'media', 'clip.mp4');
  await makeVideo(file, 2, 'blue');
  const oldSize = fs.statSync(file).size;
  await sync.scan();
  await wait(80);
  await sync.scan(); // added: its check starts
  await until(() => marks.status().running === 'clip');

  // he saves an edited 4 s version under the same name (written beside it, then moved into place)
  const edit = path.join(dir, 'edit.mp4');
  await makeVideo(edit, 4, 'red');
  fs.renameSync(edit, file);
  const newSize = fs.statSync(file).size;
  await sync.scan();
  await wait(80);
  await sync.scan(); // noticed and measured again while the first check still runs
  assert.equal(marks.status().running, 'clip');
  assert.ok(Math.abs(lib.get('clip').media.duration - 4) < 0.2);

  release();
  await until(() => seen.length === 2 && !marks.status().running && !marks.status().waiting);
  const rec = lib.get('clip');
  assert.deepEqual(seen, [oldSize, newSize], 'the new file was checked too');
  assert.equal(rec.watermark.status, 'none');
  assert.deepEqual(rec.watermark.items, []);
  assert.equal(MarkQueue.wants(rec), false);
});

test('a check whose file changed while it was read keeps no verdict; the folder sync asks again', { skip: noFfmpeg }, async () => {
  const dir = tmp('stale');
  const lib = new Library(dir);
  lib.ensureDirs();
  const file = path.join(dir, 'media', 'clip.mp4');
  await makeVideo(file, 2, 'blue');
  const st = fs.statSync(file);
  lib.add({ id: 'clip', file: 'media/clip.mp4', media: { duration: 2, bytes: st.size }, file_mtime_ms: st.mtimeMs, watermark: { status: 'unchecked', items: [], by: 'auto' } });
  let release;
  const gate = new Promise((r) => (release = r));
  const seen = [];
  const marks = new MarkQueue({
    library: lib,
    dir,
    check: async (f) => {
      seen.push(fs.statSync(f).size);
      const first = seen.length === 1;
      if (first) await gate;
      return verdict(first);
    },
  });
  marks.add('clip');
  await until(() => marks.status().running === 'clip');
  // replaced (or a slow copy carried on) while it is read; the folder sync has not looked yet
  const edit = path.join(dir, 'edit.mp4');
  await makeVideo(edit, 4, 'red');
  fs.renameSync(edit, file);
  release();
  await until(() => !marks.status().running);
  assert.equal(lib.get('clip').watermark.status, 'unchecked', "not the old file's verdict");
  assert.equal(seen.length, 1);

  // once the new file has settled, the folder sync measures it again and asks for its check
  const sync = new FolderSync({ library: lib, dir, marks, settleMs: 50 });
  await sync.scan();
  await wait(80);
  await sync.scan();
  await until(() => seen.length === 2 && !marks.status().running);
  assert.equal(seen[1], fs.statSync(file).size);
  assert.equal(lib.get('clip').watermark.status, 'none');
});

test('after his answer and an edit, "Let the check decide" checks the new file instead of bringing back the old verdict', { skip: noFfmpeg }, async () => {
  const dir = tmp('auto');
  const lib = new Library(dir);
  lib.ensureDirs();
  const seen = [];
  const marks = new MarkQueue({ library: lib, dir, check: async (f) => (seen.push(fs.statSync(f).size), verdict(seen.length === 1)) });
  const sync = new FolderSync({ library: lib, dir, marks, settleMs: 50 });
  const file = path.join(dir, 'media', 'clip.mp4');
  await makeVideo(file, 2, 'blue');
  await sync.scan();
  await wait(80);
  await sync.scan();
  await until(() => lib.get('clip')?.watermark?.status === 'found');
  lib.setWatermarkByOwner('clip', 'no');
  await wait(20);

  await makeVideo(file, 4, 'red'); // edited and saved under the same name
  const newSize = fs.statSync(file).size;
  await sync.scan();
  await wait(80);
  await sync.scan();
  let wm = lib.get('clip').watermark;
  assert.equal(wm.by, 'owner');
  assert.equal(wm.status, 'none', 'his answer stays');
  assert.ok(wm.file_changed_at);
  assert.equal(wm.auto, null, 'the old file\'s check result is not kept to come back later');
  assert.equal(seen.length, 1);

  // "Let the check decide": what PATCH /api/clips/:id does (server/library/api.js)
  const clip = lib.setWatermarkByOwner('clip', 'auto');
  assert.equal(clip.watermark.status, 'unchecked');
  if (clip.watermark.status === 'unchecked') marks.add(clip.id, { front: true });
  await until(() => seen.length === 2 && !marks.status().running);
  wm = lib.get('clip').watermark;
  assert.equal(seen[1], newSize, 'the new file was checked');
  assert.equal(wm.by, 'auto');
  assert.equal(wm.status, 'none');
  assert.ok(wm.checked_at >= lib.get('clip').file_changed_at, 'checked after the edit');
});

// ---------------------------------------------------------------- the Reel started window
test('the Reel started window gives no editor link before Claude has built the first cut', () => {
  // opening the bare clips there wrote them as the baseline, the first cut the export compares against
  const src = fs.readFileSync(path.join(ROOT, 'web/library/library.js'), 'utf8');
  const start = src.indexOf('function showMade(');
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.ok(body.includes("'Reel started'"));
  assert.ok(!body.includes('r.url') && !body.includes('/editor/'), 'no way into the editor from this window');
  assert.ok(body.includes('Claude sends you the editor link when the first cut is ready.'));
});

// ---------------------------------------------------------------- the reel the library makes
let made;
/** "Make the reel" from three clips: dropped into the folder with no details yet, a close call, and a landscape
 *  clip whose category is not in the list. Made once, shared by the tests below. */
const libraryReel = () =>
  (made ||= (async () => {
    const lib = new Library(cfg.clipLibrary);
    lib.ensureDirs();
    const media = (name) => path.join(cfg.clipLibrary, 'media', name);
    await makeVideo(media('Funny dog.mp4'), 1, 'blue');
    await makeVideo(media('skateboard.mp4'), 1, 'red');
    await makeVideo(media('Wide shot.mp4'), 1, 'green', '320x180');
    lib.add({ id: 'Funny_dog', file: 'media/Funny dog.mp4', category: null, tags: [], score: null, needs_details: true });
    lib.add({ id: 'skateboard', file: 'media/skateboard.mp4', category: 'close_call', tags: [], score: 8 });
    lib.add({ id: 'Wide_shot', file: 'media/Wide shot.mp4', category: 'gone_category', tags: [], score: 6 });
    const p = await createProject({ name: 'Library reel', clips: ['Funny_dog', 'skateboard', 'Wide_shot'] });
    assert.ok(fs.existsSync(path.join(cfg.projectsDir, p.id, 'project.json')));
    return p.tracks.find((t) => t.type === 'video').items;
  })());

test('a reel from the library labels clips with their category or file name, never null or an id', { skip: noFfmpeg }, async () => {
  const items = await libraryReel();
  assert.deepEqual(items.map((it) => it.label), ['1. Funny dog', '2. Close call', '3. Wide shot']);
  assert.deepEqual(items.map((it) => it.clip_id), ['Funny_dog', 'skateboard', 'Wide_shot']);
});

test('a reel from the library forces no fit on wide clips: fitMode decides from the clip area', { skip: noFfmpeg }, async () => {
  const items = await libraryReel();
  assert.deepEqual(items.map((it) => 'fit' in it), [false, false, false]);
  // the landscape clip is still shown whole by default, the tall ones fill the frame
  const frame = { x: 0, y: 0, w: 1080, h: 1920 };
  assert.equal(fitMode(items[2], { width: 320, height: 180 }, frame), 'contain');
  assert.equal(fitMode(items[0], { width: 180, height: 320 }, frame), 'cover');
});
