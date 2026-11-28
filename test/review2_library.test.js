// Second review, library group: a clip saved again after its file went missing, a clip replaced while its
// watermark check runs, the "Reel started" window, and the reel the library makes. Throwaway folders only:
// the real clip library, projects and data are never touched. Run with: node --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg, ROOT } from '../server/lib/config.js';
import { run } from '../server/lib/ff.js';
import { collector, saveClips } from '../server/collector/api.js';
import { DownloadQueue } from '../server/collector/download.js';
import { Library } from '../server/collector/library.js';
import { FolderSync, MarkQueue } from '../server/collector/sync.js';
import { createProject } from '../server/editor/projects.js';
import { WATERMARK_VERSION } from '../server/qc/watermark.js';
import { fitMode } from '../web/editor/model.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-r2-${name}-`));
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

// ---------------------------------------------------------------- saved again after the file went missing
test('a record replaced by a new download keeps his note and his own watermark answer', () => {
  const lib = new Library(tmp('put'));
  lib.ensureDirs();
  const first = lib.put({
    id: 'ig_A', file: 'media/ig_A.mp4', category: 'dog', tags: [], score: 7, note: 'credit Jane',
    watermark: { status: 'none', items: [], by: 'owner', set_at: '2026-11-28T10:00:00Z', auto: { status: 'found', items: [{ text: 'CAM01' }] } },
    missing: true, missing_since: '2026-11-28T11:00:00Z',
  });
  const again = lib.put({ id: 'ig_A', file: 'media/ig_A.mp4', category: 'dog', tags: [], score: 9, note: '', watermark: { status: 'unchecked', items: [], by: 'auto' } });
  assert.deepEqual(lib.get('ig_A'), again);
  assert.equal(again.saved_at, first.saved_at);
  assert.equal(again.score, 9, 'the labels of the new save apply');
  assert.equal(again.note, 'credit Jane');
  assert.equal(again.watermark.by, 'owner');
  assert.equal(again.watermark.status, 'none');
  assert.equal(again.watermark.set_at, '2026-11-28T10:00:00Z');
  assert.equal(again.watermark.auto, null, 'what the check saw was the old file');
  assert.ok(again.watermark.file_changed_at, 'the page says his answer predates this file');
  assert.equal(again.missing, undefined);
  assert.equal(again.missing_since, undefined);

  // a note that comes with the new record wins; an automatic result is simply replaced
  lib.put({ id: 'ig_B', file: 'media/ig_B.mp4', note: 'old', watermark: { status: 'found', items: [{ text: '@x' }], by: 'auto' } });
  const b = lib.put({ id: 'ig_B', file: 'media/ig_B.mp4', note: 'new', watermark: { status: 'unchecked', items: [], by: 'auto' } });
  assert.equal(b.note, 'new');
  assert.deepEqual(b.watermark, { status: 'unchecked', items: [], by: 'auto' });
});

test('saving a clip again from the panel after its file went missing keeps his note and his answer', async () => {
  const dir = tmp('resave');
  const lib = new Library(dir);
  lib.ensureDirs();
  const src = path.join(dir, 'source.mp4');
  await makeVideo(src, 2);
  lib.put({
    id: 'ig_DcAbC123', file: 'media/ig_DcAbC123.mp4', thumb: null, category: 'dog', tags: ['ball'], score: 7,
    note: 'use the second jump, credit Jane in the description',
    source: { site: 'instagram', url: 'https://www.instagram.com/reel/DcAbC123/', shortcode: 'DcAbC123', item: 1, of: 1, username: 'filmer_jane', caption: '' },
    media: { duration: 2, bytes: 1 }, file_mtime_ms: 1,
    watermark: { status: 'none', items: [], by: 'owner', set_at: '2026-11-28T10:00:00Z', auto: { status: 'found', items: [{ text: 'CAM01' }] } },
    missing: true, missing_since: '2026-11-28T11:00:00Z',
  });
  const before = lib.get('ig_DcAbC123');
  collector.cfg = { ...cfg, clipLibrary: dir };
  collector.library = lib;
  collector.queue = new DownloadQueue({ cfg: collector.cfg, library: lib });
  const checks = [];
  const marks = new MarkQueue({ library: lib, dir, check: async (file) => (checks.push(file), verdict(false)) });
  collector.queue.on('saved', (id) => marks.add(id)); // as register() wires it
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(fs.readFileSync(src)); // the file link, without the network
  try {
    // the panel sends only category, tags and score (extension/panel.js)
    const out = saveClips({ site: 'instagram', key: 'DcAbC123', url: 'https://www.instagram.com/reel/DcAbC123/', username: 'filmer_jane', of: 1, items: [{ index: 1, kind: 'video', url: 'https://cdn.example/v.mp4' }], meta: { category: 'dog', tags: ['ball'], score: 9 } });
    assert.deepEqual(out.results.map((r) => r.state), ['queued']);
    await until(() => !collector.queue.activeIds().length);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(collector.queue.list().map((j) => [j.state, j.error]), [['done', null]]);
  await wait(50);
  const after = lib.get('ig_DcAbC123');
  assert.ok(fs.existsSync(path.join(dir, after.file)));
  assert.equal(after.score, 9);
  assert.equal(after.note, 'use the second jump, credit Jane in the description');
  assert.equal(after.watermark.by, 'owner');
  assert.equal(after.watermark.status, 'none');
  assert.equal(after.missing, undefined);
  assert.equal(after.saved_at, before.saved_at);
  assert.deepEqual(checks, [], 'the check queued after the download leaves his answer alone');
});

// ---------------------------------------------------------------- a clip replaced while its check runs
test('a clip replaced while its watermark check runs is checked again, and the old verdict is not kept', async () => {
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

test('a check whose file changed while it was read keeps no verdict; the folder sync asks again', async () => {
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

test('after his answer and an edit, "Let the check decide" checks the new file instead of bringing back the old verdict', async () => {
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

  // "Let the check decide": what PATCH /api/clips/:id does (server/collector/api.js)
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
/** "Make the reel" from three clips: dropped into the folder with no details yet, a close call by @jane, and a
 *  landscape clip whose category is not in the list. Made once, shared by the tests below. */
const libraryReel = () =>
  (made ||= (async () => {
    const lib = new Library(cfg.clipLibrary);
    lib.ensureDirs();
    const media = (name) => path.join(cfg.clipLibrary, 'media', name);
    await makeVideo(media('Funny dog.mp4'), 1, 'blue');
    await makeVideo(media('ig_JANE1.mp4'), 1, 'red');
    await makeVideo(media('ig_WIDE1.mp4'), 1, 'green', '320x180');
    lib.add({ id: 'Funny_dog', file: 'media/Funny dog.mp4', category: null, tags: [], score: null, source: { site: 'local', username: null }, origin: 'added_by_hand', needs_details: true });
    lib.add({ id: 'ig_JANE1', file: 'media/ig_JANE1.mp4', category: 'close_call', tags: [], score: 8, source: { site: 'instagram', username: 'jane' } });
    lib.add({ id: 'ig_WIDE1', file: 'media/ig_WIDE1.mp4', category: 'gone_category', tags: [], score: 6, source: { site: 'instagram', username: 'wideguy' } });
    const p = await createProject({ name: 'Library reel', clips: ['Funny_dog', 'ig_JANE1', 'ig_WIDE1'] });
    assert.ok(fs.existsSync(path.join(cfg.projectsDir, p.id, 'project.json')));
    return p.tracks.find((t) => t.type === 'video').items;
  })());

test('a reel from the library labels clips with category names and accounts, never null or an id', async () => {
  const items = await libraryReel();
  assert.deepEqual(items.map((it) => it.label), ['1. Funny dog', '2. Close call @jane', '3. @wideguy']);
  assert.deepEqual(items.map((it) => it.clip_id), ['Funny_dog', 'ig_JANE1', 'ig_WIDE1']);
});

test('a reel from the library forces no fit on wide clips: fitMode decides from the clip area', async () => {
  const items = await libraryReel();
  assert.deepEqual(items.map((it) => 'fit' in it), [false, false, false]);
  // the landscape clip is still shown whole by default, the tall ones fill the frame
  const frame = { x: 0, y: 0, w: 1080, h: 1920 };
  assert.equal(fitMode(items[2], { width: 320, height: 180 }, frame), 'contain');
  assert.equal(fitMode(items[0], { width: 180, height: 320 }, frame), 'cover');
});
