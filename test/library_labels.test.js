// AI labels, which projects use which clips, and the lock on the clip list. Throwaway folders only: the real clip
// library and projects are never touched. Run with: node --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg } from '../server/lib/config.js';
import { spawn } from 'node:child_process';
import { Library } from '../server/library/library.js';
import { clipFiles, listProjects, shortName } from '../server/editor/projects.js';

process.env.SS_NO_SYNC = '1'; // no folder watching or watermark checks in these tests
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-labels-${name}-`));
const record = (id) => ({ id, file: `media/${id}.mp4`, thumb: `thumbs/${id}.jpg`, category: 'fail', tags: [], score: 5, note: '' });

// ---------------------------------------------------------------- Claude's verdict and his own answer
test("Claude's verdict, his own answer, and back to Claude's", () => {
  const lib = new Library(tmp('ai'));
  lib.ensureDirs();
  lib.add(record('clip_a'));
  let c = lib.setAiByClaude('clip_a', 'unsure', 'Smooth skin, but the water looks real.');
  assert.equal(c.ai.status, 'unsure');
  assert.equal(c.ai.by, 'claude');
  c = lib.setAiByOwner('clip_a', 'yes');
  assert.equal(c.ai.status, 'ai');
  assert.equal(c.ai.by, 'owner');
  assert.equal(c.ai.claude.status, 'unsure', "Claude's verdict is kept beside his answer");
  c = lib.setAiByClaude('clip_a', 'real', 'Phone footage.');
  assert.equal(c.ai.status, 'ai', 'a new verdict never replaces his answer');
  assert.equal(c.ai.claude.status, 'real');
  c = lib.setAiByOwner('clip_a', 'auto');
  assert.equal(c.ai.status, 'real', "back to Claude's latest verdict");
  assert.equal(c.ai.by, 'claude');
  c = lib.setAiByOwner('clip_a', 'no');
  assert.equal(c.ai.status, 'real');
  assert.equal(c.ai.by, 'owner');
  lib.add(record('clip_b'));
  lib.setAiByOwner('clip_b', 'yes');
  c = lib.setAiByOwner('clip_b', 'auto');
  assert.equal(c.ai, undefined, 'no verdict to go back to: not checked');
  assert.equal(lib.setAiByClaude('nope', 'ai', 'x'), null);
});

// ---------------------------------------------------------------- the routes
const testCfg = { ...cfg, clipLibrary: tmp('routes-lib') };
const { register, clipLibrary } = await import('../server/library/api.js');
const routes = new Map();
const add = (method) => (pattern, handler) => routes.set(`${method} ${pattern}`, handler);
await register({ get: add('GET'), post: add('POST'), patch: add('PATCH'), put: add('PUT'), delete: add('DELETE'), static: () => {} }, testCfg);
const patch = (id, body) => routes.get('PATCH /api/clips/:id')({ headers: {} }, {}, { params: { id }, json: async () => body });

test('the clip routes take his AI answer and Claude verdicts', async () => {
  const lib = clipLibrary.library;
  lib.add(record('farm'));
  let r = await patch('farm', { ai_check: { status: 'ai', why: 'The croc melts into the boat.' } });
  assert.equal(r.clip.ai.status, 'ai');
  assert.equal(r.clip.ai.by, 'claude');
  r = await patch('farm', { ai: 'no' });
  assert.equal(r.clip.ai.by, 'owner');
  assert.equal(r.clip.ai.claude.status, 'ai');
  r = await patch('farm', { ai: 'auto' });
  assert.equal(r.clip.ai.status, 'ai');
  await assert.rejects(patch('farm', { ai: 'maybe' }), /AI must be yes, no or auto/);
  await assert.rejects(patch('farm', { ai_check: { status: 'fake', why: 'x' } }), /ai_check needs/);
  await assert.rejects(patch('farm', { ai_check: { status: 'ai', why: '  ' } }), /ai_check needs/);
  assert.equal(lib.get('farm').ai.status, 'ai', 'a refused change leaves the clip as it was');
});

// ---------------------------------------------------------------- which projects use which clips
const video = (items) => ({ id: 'video', type: 'video', items });
test('a project lists its library clips in timeline order, each once', () => {
  const p = {
    tracks: [
      { id: 'sfx', type: 'audio', items: [{ id: 's', start: 0, src: 'sfx:whoosh.mp3' }, { id: 's2', start: 1, src: 'clip:media/c.mp4' }] },
      video([
        { id: 'b', type: 'clip', start: 4, src: 'clip:media/b.mp4' },
        { id: 'a', type: 'clip', start: 0, src: 'clip:media/a.mp4' },
        { id: 'af', type: 'freeze', start: 3, src: 'clip:media/a.mp4' },
        { id: 'y', type: 'clip', start: 6, src: 'proj:x/media/x.mp4' },
        { id: 'card', type: 'card', start: 7 },
      ]),
    ],
  };
  assert.deepEqual(clipFiles(p), ['media/a.mp4', 'media/b.mp4', 'media/c.mp4']);
  assert.deepEqual(clipFiles({}), []);
});

test('a clip played from a cleaned copy counts for its library clip (clip_file)', () => {
  const p = {
    tracks: [
      video([
        { id: 'd', type: 'clip', start: 0, src: 'proj:x/media/dune_clean.mp4', clip_file: 'media/dune.mp4' },
        { id: 'db', type: 'clip', start: 5, src: 'proj:x/media/dune_clean.mp4', clip_file: 'media/dune.mp4' },
        { id: 'a', type: 'clip', start: 6, src: 'clip:media/a.mp4' },
        { id: 'p', type: 'clip', start: 8, src: 'proj:x/media/other.mp4' },
      ]),
    ],
  };
  assert.deepEqual(clipFiles(p), ['media/dune.mp4', 'media/a.mp4']);
});

test('short project names leave out the channel and ", ranked"', () => {
  const oops = { name: 'Oops Diary', full_name: 'Oops Diary' };
  const unreal = { name: 'Unreal Shorts', full_name: 'Unreal Shorts TV' };
  assert.equal(shortName('Wildest pranks (Oops Diary)', oops), 'Wildest pranks');
  assert.equal(shortName('Crocodile close calls, ranked', unreal), 'Crocodile close calls');
  assert.equal(shortName('Kitchen fails, ranked (layout demo)', unreal), 'Kitchen fails (layout demo)');
  assert.equal(shortName('Dogs (Unreal Shorts TV)', unreal), 'Dogs');
  assert.equal(shortName('Water slides (Oops Diary sample)', null), 'Water slides (Oops Diary sample)');
  assert.equal(shortName('(Oops Diary)', oops), '(Oops Diary)', 'never empty');
  assert.equal(shortName('Dogs, ranked by chaos', unreal), 'Dogs, ranked by chaos', 'only a closing ", ranked" goes');
  assert.equal(shortName('Close calls, ranked: part 2', unreal), 'Close calls, ranked: part 2');
  assert.equal(shortName('Cats, ranked worst to best (Unreal Shorts TV)', unreal), 'Cats, ranked worst to best');
});

test('the project list says each project channel, logo and clips', () => {
  const saved = { projectsDir: cfg.projectsDir, dataDir: cfg.dataDir };
  Object.assign(cfg, { projectsDir: tmp('projects'), dataDir: tmp('data') });
  try {
    fs.writeFileSync(path.join(cfg.dataDir, 'channels.json'), JSON.stringify({ oops: { name: 'Oops Diary', full_name: 'Oops Diary', mark: '/editor/brand/oops_mark.png' } }));
    const write = (id, p) => {
      fs.mkdirSync(path.join(cfg.projectsDir, id), { recursive: true });
      fs.writeFileSync(path.join(cfg.projectsDir, id, 'project.json'), JSON.stringify(p));
    };
    write('pranks', { name: 'Wildest pranks (Oops Diary)', channel: 'oops', tracks: [video([{ id: 'a', type: 'clip', start: 0, in: 0, out: 2, src: 'clip:media/a.mp4' }])] });
    write('nochannel', { name: 'Sample', tracks: [video([])] });
    fs.mkdirSync(path.join(cfg.projectsDir, 'halfwritten'), { recursive: true });
    fs.writeFileSync(path.join(cfg.projectsDir, 'halfwritten', 'project.json'), '{"name": "Half written", "tracks": [');
    const list = listProjects();
    const pranks = list.find((p) => p.id === 'pranks');
    assert.equal(pranks.short, 'Wildest pranks');
    assert.equal(pranks.channel, 'oops');
    assert.equal(pranks.channel_name, 'Oops Diary');
    assert.equal(pranks.mark, '/editor/brand/oops_mark.png');
    assert.deepEqual(pranks.clips, ['media/a.mp4']);
    const plain = list.find((p) => p.id === 'nochannel');
    assert.equal(plain.channel, null);
    assert.equal(plain.mark, null);
    assert.deepEqual(plain.clips, []);
    assert.equal(list.length, 2, 'a project file that cannot be read is left out; the rest still list');
  } finally {
    Object.assign(cfg, saved);
  }
});

// ---------------------------------------------------------------- several "ai set" at once with the server stopped
test('separate processes writing the clip list take turns', async () => {
  const dir = tmp('lock');
  const file = path.join(dir, 'clips.json');
  fs.writeFileSync(file, JSON.stringify({ n: 0 }));
  const store = new URL('../server/lib/store.js', import.meta.url).href;
  // each process reads the file, waits a little (so writes would clash), and writes it back one higher
  const code = `const { withLock, readJson, writeJson } = await import(${JSON.stringify(store)});
withLock(${JSON.stringify(file)}, () => { const d = readJson(${JSON.stringify(file)}); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30); d.n += 1; writeJson(${JSON.stringify(file)}, d); });`;
  const run = () => new Promise((resolve, reject) => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`exit ${c}`)))));
  await Promise.all(Array.from({ length: 8 }, run));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).n, 8, 'no write was lost');
  assert.ok(!fs.existsSync(`${file}.lock`), 'the lock is let go');
});

test('a lock left behind by a process that died is taken over safely, by one process at a time', async () => {
  const dir = tmp('stale');
  const file = path.join(dir, 'clips.json');
  fs.writeFileSync(file, JSON.stringify({ n: 0 }));
  fs.writeFileSync(`${file}.lock`, '');
  const old = (Date.now() - 60000) / 1000;
  fs.utimesSync(`${file}.lock`, old, old);
  const store = new URL('../server/lib/store.js', import.meta.url).href;
  const code = `const { withLock, readJson, writeJson } = await import(${JSON.stringify(store)});
withLock(${JSON.stringify(file)}, () => { const d = readJson(${JSON.stringify(file)}); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); d.n += 1; writeJson(${JSON.stringify(file)}, d); });`;
  const run = () => new Promise((resolve, reject) => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`exit ${c}`)))));
  for (let round = 0; round < 3; round++) {
    fs.writeFileSync(file, JSON.stringify({ n: 0 }));
    fs.writeFileSync(`${file}.lock`, '');
    fs.utimesSync(`${file}.lock`, old, old);
    await Promise.all(Array.from({ length: 10 }, run));
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).n, 10, `round ${round}: no write lost`);
    assert.ok(!fs.existsSync(`${file}.lock`) && !fs.existsSync(`${file}.lock.takeover`), 'nothing left behind');
  }
});
