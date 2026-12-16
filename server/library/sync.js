// Keeps the clip library in step with its media/ folder, and checks every clip for other people's watermarks.
//
// FolderSync: a video dropped into media/ becomes a record that asks for its details; a file edited and put back
// under the same name is measured again (new thumbnail, new watermark check, the labels kept); a record
// whose file has gone is marked missing (never deleted). It looks when the folder changes and every 10 seconds.
//
// MarkQueue: one watermark check at a time in the background (server/qc/watermark.js). The owner's own answer
// ("has a watermark" / "no watermark") is never replaced by a check.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { ffmpeg, probe } from '../lib/ff.js';
import { checkVideoForMarks, WATERMARK_VERSION } from '../qc/watermark.js';
import { idFromFileName, planSync } from './library.js';

const IMAGE = /\.(jpe?g|png)$/i;

export const mediaFacts = (info) => ({ duration: info.duration || null, width: info.width, height: info.height, fps: info.fps ? Math.round(info.fps * 100) / 100 : null, has_audio: info.hasAudio, bytes: info.bytes });

/** A 360 px wide still for the library card. Overwrites an older one. */
export async function makeThumb(file, thumb, info) {
  const video = info.hasVideo && (info.duration || 0) > 0.2;
  const at = video ? Math.min(1, (info.duration || 0) / 2) : 0;
  try {
    await ffmpeg([...(video ? ['-ss', String(at)] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', thumb]);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- watermark checks, one at a time

/** A file's size and time, to tell whether it changed while it was being checked ('' when it is gone). */
function fileStamp(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return '';
  }
}

export class MarkQueue extends EventEmitter {
  /** dir: the clip library folder. check: the function that looks at a file (replaceable in tests). */
  constructor({ library, dir, check = (file) => checkVideoForMarks(file) }) {
    super();
    this.library = library;
    this.dir = dir;
    this.check = check;
    this.queue = []; // ids waiting
    this.running = null;
    this.forced = new Set(); // ids the owner asked to check again (run even when the owner has answered)
    this.again = new Set(); // ids asked for while their own check ran (the file may have changed): checked once more
  }

  /** Does this record still want an automatic check? */
  static wants(rec) {
    if (!rec?.file || rec.missing) return false;
    const wm = rec.watermark;
    if (!wm) return true;
    if (wm.by === 'owner') return false;
    return wm.status === 'unchecked' || wm.status === 'checking' || (wm.version || 0) < WATERMARK_VERSION;
  }

  add(id, { front = false, force = false } = {}) {
    if (force) this.forced.add(id);
    if (this.running === id) {
      this.again.add(id);
      return;
    }
    if (this.queue.includes(id)) return;
    if (front) this.queue.unshift(id);
    else this.queue.push(id);
    setImmediate(() => this.#pump());
  }

  /** Queue every clip that has no up-to-date check. */
  addAllDue() {
    for (const r of this.library.all()) if (MarkQueue.wants(r)) this.add(r.id);
  }

  status() {
    return { running: this.running, waiting: this.queue.length };
  }

  async #pump() {
    if (this.running || !this.queue.length) return;
    const id = this.queue.shift();
    const rec = this.library.get(id);
    const force = this.forced.delete(id);
    if (!rec || rec.missing || (!force && rec.watermark?.by === 'owner')) return setImmediate(() => this.#pump());
    this.running = id;
    const file = path.join(this.dir, rec.file);
    const stamp = fileStamp(file); // the file as this check starts to read it
    this.library.update(id, (c) => {
      if (c.watermark?.by !== 'owner') c.watermark = { status: 'checking', items: [], by: 'auto' };
    });
    this.emit('change', id);
    try {
      const r = await this.check(file);
      const result = { status: r.status, items: r.items, captions: r.captions || [], checked_at: r.checked_at, version: r.version };
      // replaced (or still being copied in) while it was read: the result is about a file that is not there now.
      // It is dropped; the folder sync asks again once the new file has settled.
      const stale = fileStamp(file) !== stamp;
      this.library.update(id, (c) => {
        if (stale) {
          if (c.watermark?.by !== 'owner') c.watermark = { status: 'unchecked', items: [], by: 'auto' };
        } else if (c.watermark?.by === 'owner') c.watermark.auto = result;
        else c.watermark = { ...result, by: 'auto' };
      });
    } catch (err) {
      this.library.update(id, (c) => {
        if (c.watermark?.by !== 'owner') c.watermark = { status: 'unchecked', items: [], by: 'auto', error: String(err.message || err).slice(0, 300), checked_at: new Date().toISOString() };
      });
    } finally {
      this.running = null;
      if (this.again.delete(id)) this.add(id, { front: true });
      this.emit('change', id);
      setImmediate(() => this.#pump());
    }
  }
}

// ---------------------------------------------------------------- the media/ folder

export class FolderSync extends EventEmitter {
  /**
   * dir: the clip library folder. marks: a MarkQueue (or null). settleMs: how long a new or changed file must stay the same before it counts.
   */
  constructor({ library, dir, marks = null, settleMs = 2000, intervalMs = 10000 }) {
    super();
    this.library = library;
    this.dir = dir;
    this.media = path.join(dir, 'media');
    this.marks = marks;
    this.settleMs = settleMs;
    this.intervalMs = intervalMs;
    this.pending = new Map();
    this.broken = new Map(); // name -> "size:mtime" of a file that could not be read, so it is not retried until it changes
    this.warned = false; // ffmpeg is missing: said once, not at every look
    this.scanning = null;
    this.again = false;
  }

  start() {
    fs.mkdirSync(this.media, { recursive: true });
    try {
      this.watcher = fs.watch(this.media, () => this.soon());
      this.watcher.on('error', () => {}); // the slow rescan still runs
      this.watcher.unref?.();
    } catch {
      /* no file watching here: the slow rescan still runs */
    }
    this.timer = setInterval(() => this.scan(), this.intervalMs);
    this.timer.unref?.();
    this.scan();
  }

  stop() {
    this.watcher?.close();
    clearInterval(this.timer);
    clearTimeout(this.soonTimer);
  }

  soon(ms = this.settleMs + 300) {
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => this.scan(), ms);
    this.soonTimer.unref?.();
  }

  /** Look at the folder now. Resolves when this look (and any it had to wait for) is done. */
  scan() {
    if (this.scanning) {
      this.again = true;
      return this.scanning;
    }
    this.scanning = this.#scan().finally(() => {
      this.scanning = null;
      if (this.again) {
        this.again = false;
        this.soon(50);
      }
    });
    return this.scanning;
  }

  async #scan() {
    let entries;
    try {
      entries = fs.readdirSync(this.media, { withFileTypes: true });
    } catch {
      return;
    }
    const files = [];
    for (const e of entries) {
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(path.join(this.media, e.name));
        files.push({ name: e.name, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* gone between the listing and the look */
      }
    }
    const now = Date.now();
    const plan = planSync(this.library.all(), files, { pending: this.pending, now, settleMs: this.settleMs });
    this.pending = plan.pending;
    const stamp = new Date(now).toISOString();
    let changed = 0;
    for (const b of plan.baseline) this.library.update(b.id, (c) => (c.file_mtime_ms = b.mtimeMs));
    for (const id of plan.missing) {
      this.library.update(id, (c) => {
        c.missing = true;
        c.missing_since = stamp;
      });
      changed++;
    }
    for (const id of plan.back) {
      this.library.update(id, (c) => {
        delete c.missing;
        delete c.missing_since;
      });
      changed++;
    }
    for (const f of plan.add) changed += (await this.#added(f)) ? 1 : 0;
    for (const c of plan.changed) changed += (await this.#changed(c)) ? 1 : 0;
    if (plan.pending.size) this.soon();
    if (changed) this.emit('change');
  }

  async #read(f) {
    const key = `${f.size}:${f.mtimeMs}`;
    if (this.broken.get(f.name) === key) return null;
    try {
      const info = await probe(path.join(this.media, f.name));
      if (!info.hasVideo && !IMAGE.test(f.name)) throw new Error('no picture');
      this.broken.delete(f.name);
      return info;
    } catch (err) {
      // nothing wrong with the file: it is read once ffmpeg is there
      if (err.toolMissing) {
        if (!this.warned) console.error(`New clips cannot be read: ${err.message}`);
        this.warned = true;
        return null;
      }
      this.broken.set(f.name, key);
      return null;
    }
  }

  async #added(f) {
    const info = await this.#read(f);
    if (!info) return false;
    const id = idFromFileName(f.name, new Set(this.library.all().map((r) => r.id)));
    const thumbRel = `thumbs/${id}.jpg`;
    fs.mkdirSync(path.join(this.dir, 'thumbs'), { recursive: true });
    const thumbed = await makeThumb(path.join(this.media, f.name), path.join(this.dir, thumbRel), info);
    const rec = this.library.add({
      id,
      file: `media/${f.name}`,
      thumb: thumbed ? thumbRel : null,
      category: null,
      tags: [],
      score: null,
      note: '',
      media: mediaFacts(info),
      file_mtime_ms: f.mtimeMs,
      needs_details: true,
      watermark: { status: 'unchecked', items: [], by: 'auto' },
    });
    if (rec) this.marks?.add(rec.id);
    return !!rec;
  }

  async #changed({ id, file: f }) {
    const info = await this.#read(f);
    if (!info) return false;
    const rec = this.library.get(id);
    if (!rec) return false;
    const thumbRel = rec.thumb || `thumbs/${id}.jpg`;
    const thumbed = await makeThumb(path.join(this.media, f.name), path.join(this.dir, thumbRel), info);
    const stamp = new Date().toISOString();
    this.library.update(id, (c) => {
      c.media = mediaFacts(info);
      c.file_mtime_ms = f.mtimeMs;
      if (thumbed) c.thumb = thumbRel;
      c.file_changed_at = stamp;
      c.updated_at = stamp;
      if (c.watermark?.by === 'owner') {
        c.watermark.file_changed_at = stamp; // the answer stays; the page says it predates the change
        c.watermark.auto = null; // what the check saw was the old file: "Let the check decide" checks the new one
      } else c.watermark = { status: 'unchecked', items: [], by: 'auto' };
    });
    if (this.library.get(id)?.watermark?.by !== 'owner') this.marks?.add(id);
    return true;
  }
}
