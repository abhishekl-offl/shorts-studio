// Small JSON files on disk. Writes are atomic (temp file, then rename) so a crash never leaves half a file.
import fs from 'node:fs';
import path from 'node:path';

export function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1) + '\n');
  fs.renameSync(tmp, file);
}

/**
 * Run fn while holding a lock beside `file`, so separate processes change it one at a time. The lock is a file made
 * with "wx", which only one process can make. A lock older than 10 s was left by a process that died: one waiter at a
 * time takes it over (it looks again while holding a second lock, so it never removes a lock just made by another).
 */
export function withLock(file, fn) {
  const lock = `${file}.lock`;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const make = (f) => fs.closeSync(fs.openSync(f, 'wx'));
  const stale = () => Date.now() - fs.statSync(lock).mtimeMs > 10000;
  for (let tries = 0; ; tries++) {
    try {
      make(lock);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (tries > 400) throw new Error(`${path.basename(file)} is busy. Try again.`);
    try {
      if (stale()) {
        make(`${lock}.takeover`);
        try {
          if (stale()) fs.unlinkSync(lock);
        } finally {
          fs.unlinkSync(`${lock}.takeover`);
        }
        continue;
      }
    } catch {
      /* let go of just now, or another waiter is taking it over */
    }
    Atomics.wait(nap, 0, 0, 25);
  }
  try {
    return fn();
  } finally {
    fs.unlinkSync(lock);
  }
}

export function appendJsonl(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + '\n');
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}
