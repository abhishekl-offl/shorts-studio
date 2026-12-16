// Media references and the folder settings. Uses a throwaway copy of config.js with its own config.json beside it.
// Run with: node --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../server/lib/config.js';

async function configWith(settings) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-config-')));
  fs.mkdirSync(path.join(dir, 'server', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'server', 'lib', 'config.js'), path.join(dir, 'server', 'lib', 'config.js'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(typeof settings === 'function' ? settings(dir) : settings));
  return { dir, ...(await import(pathToFileURL(path.join(dir, 'server', 'lib', 'config.js')).href)) };
}

test('a reference that leaves its folder, or has no known prefix, is refused', async () => {
  const { dir, resolveSrc } = await configWith({});
  assert.equal(resolveSrc('clip:media/a.mp4'), path.join(dir, 'libraries', 'clips', 'media', 'a.mp4'));
  assert.equal(resolveSrc('sfx:a.mp3'), path.join(dir, 'libraries', 'sfx', 'sounds', 'a.mp3'));
  for (const src of ['clip:../sfx/a.mp3', 'clip:/etc/hosts', 'clip:../clips_other/a.mp4', 'proj:a/../../config.json']) assert.throws(() => resolveSrc(src), /leaves its folder/, src);
  for (const src of ['media/a.mp4', ':a.mp4', 'file:/etc/hosts']) assert.throws(() => resolveSrc(src), /Unknown media reference/, src);
});

test('a library folder in config.json may be relative or end in a slash', async () => {
  for (const clipLibrary of ['libraries/clips', './libraries/clips/', (dir) => `${dir}/libraries/clips/`]) {
    const { dir, resolveSrc, toSrc } = await configWith((d) => ({ clipLibrary: typeof clipLibrary === 'function' ? clipLibrary(d) : clipLibrary }));
    const file = path.join(dir, 'libraries', 'clips', 'media', 'a.mp4');
    assert.equal(resolveSrc('clip:media/a.mp4'), file);
    assert.equal(toSrc(file), 'clip:media/a.mp4');
    assert.throws(() => resolveSrc('clip:../a.mp4'), /leaves its folder/);
  }
});
