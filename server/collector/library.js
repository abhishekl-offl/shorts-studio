// The clip library on disk: <clip_library>/clips.json plus media/, thumbs/ and trash/.
// clips.json is {version: 1, clips: [record, ...]}. One record per saved clip:
//   {id, file, thumb, category, tags, score, note,
//    source: {site, url, shortcode, item, of, username, caption, taken_at},
//    media: {duration, width, height, fps, has_audio, bytes}, file_mtime_ms, saved_at, updated_at,
//    watermark: {status, items, checked_at, version, by, auto?},      (see server/qc/watermark.js)
//    origin: 'added_by_hand' and needs_details: true                 (a file he dropped into media/ himself)
//    missing: true                                                    (its file is gone from media/)}
// Every change is read, changed and written back in one go, so two downloads finishing together cannot clash.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/store.js';

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);

export const MEDIA_FILE = /\.(mp4|mov|m4v|webm|mkv|avi|jpe?g|png)$/i;

/** A file in media/ that the library should look at: a video or picture, not hidden, not a download in progress. */
export const isMediaFile = (name) => MEDIA_FILE.test(name) && !name.startsWith('.') && !/\.part\./i.test(name) && !name.includes('/');

/** A clip id made from a file name he chose ("My clip (2).mp4" -> My_clip_2), not used by another record. */
export function idFromFileName(name, taken) {
  const base = safe(name.replace(/\.[^.]+$/, '')) || 'clip';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
}

/**
 * Compare the files in media/ with the records (pure: no disk access).
 * files: [{name, size, mtimeMs}]. pending: what the last scans saw of files not yet settled (Map name -> {size,
 * mtimeMs, at}). A new or changed file only counts once two scans at least `settleMs` apart saw the same size and
 * time, so a file still being copied in is left alone. busy: ids being downloaded right now.
 * Returns {add: [file], changed: [{id, file}], baseline: [{id, mtimeMs}], missing: [id], back: [id], pending}.
 */
export function planSync(records, files, { pending = new Map(), now = Date.now(), settleMs = 2000, busy = new Set() } = {}) {
  const plan = { add: [], changed: [], baseline: [], missing: [], back: [], pending: new Map() };
  const byFile = new Map(records.filter((r) => typeof r.file === 'string').map((r) => [r.file, r]));
  const present = new Set();
  const settled = (f) => {
    const was = pending.get(f.name);
    if (was && was.size === f.size && was.mtimeMs === f.mtimeMs) {
      if (now - was.at >= settleMs) return true;
      plan.pending.set(f.name, was); // keep waiting from the first time it looked like this
      return false;
    }
    plan.pending.set(f.name, { size: f.size, mtimeMs: f.mtimeMs, at: now });
    return false;
  };
  for (const f of files) {
    if (!isMediaFile(f.name)) continue;
    const rel = `media/${f.name}`;
    present.add(rel);
    const rec = byFile.get(rel);
    if (busy.has(f.name.replace(/\.[^.]+$/, '')) && !rec) continue; // a download is putting it in place
    if (!rec) {
      if (settled(f)) plan.add.push(f);
      continue;
    }
    if (rec.missing) plan.back.push(rec.id);
    const bytes = rec.media?.bytes;
    if (rec.file_mtime_ms == null && bytes === f.size) {
      plan.baseline.push({ id: rec.id, mtimeMs: f.mtimeMs }); // first look at an older record: nothing changed
      continue;
    }
    if (bytes === f.size && rec.file_mtime_ms === f.mtimeMs) continue;
    if (settled(f)) plan.changed.push({ id: rec.id, file: f });
  }
  for (const r of records) if (typeof r.file === 'string' && r.file.startsWith('media/') && !present.has(r.file) && !r.missing) plan.missing.push(r.id);
  return plan;
}

/** The id (and file name) of a clip. Instagram: ig_<shortcode>, or ig_<shortcode>_<n> for item n of a multi-item post. */
export function clipId({ site, key, item = 1, of = 1 }) {
  const base = site === 'instagram' ? `ig_${safe(key)}` : `${safe(site || 'web').toLowerCase()}_${safe(key)}`;
  return of > 1 ? `${base}_${item}` : base;
}

/** Lower case, no leading #, no repeats, at most 12 tags of 40 characters. */
export function cleanTags(tags) {
  const out = [];
  for (const raw of Array.isArray(tags) ? tags : String(tags || '').split(',')) {
    const t = String(raw).trim().replace(/^#+/, '').replace(/\s+/g, ' ').toLowerCase().slice(0, 40);
    if (t && !out.includes(t)) out.push(t);
  }
  return out.slice(0, 12);
}

/** A whole number from 1 to max, or null. */
export function cleanScore(score, max = 10) {
  const n = Number(score);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}

export class Library {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'clips.json');
  }

  ensureDirs() {
    for (const d of ['media', 'thumbs', 'trash']) fs.mkdirSync(path.join(this.dir, d), { recursive: true });
  }

  #read() {
    const data = readJson(this.file, null);
    return data && Array.isArray(data.clips) ? data : { version: 1, clips: [] };
  }

  all() {
    return this.#read().clips;
  }

  get(id) {
    return this.all().find((c) => c.id === id) || null;
  }

  /** Records that came from one post or page. */
  fromSource({ site, key, url }) {
    return this.all().filter((c) => (key && c.source?.site === site && c.source?.shortcode === key) || (!key && url && c.source?.url === url));
  }

  /**
   * Add a new record, or replace the one with the same id (a clip saved again after its file went missing).
   * A replacement keeps the first saved_at, his note when it brings none, and his own watermark answer: an
   * automatic one never replaces it, and what the check saw of the old file is dropped.
   */
  put(record) {
    const data = this.#read();
    const now = new Date().toISOString();
    const i = data.clips.findIndex((c) => c.id === record.id);
    const prev = i >= 0 ? data.clips[i] : null;
    const next = { ...record, saved_at: prev ? prev.saved_at : now, updated_at: now };
    if (prev?.note && !record.note) next.note = prev.note;
    if (prev?.watermark?.by === 'owner' && record.watermark?.by !== 'owner') next.watermark = { ...prev.watermark, auto: null, file_changed_at: now };
    if (prev) data.clips[i] = next;
    else data.clips.push(next);
    writeJson(this.file, data);
    return next;
  }

  /** Change the owner's labels on a clip. Only category, tags, score and note can change. */
  patch(id, changes) {
    const data = this.#read();
    const clip = data.clips.find((c) => c.id === id);
    if (!clip) return null;
    if ('category' in changes) clip.category = changes.category || null;
    if ('tags' in changes) clip.tags = cleanTags(changes.tags);
    if ('score' in changes) clip.score = changes.score ?? null;
    if ('note' in changes) clip.note = String(changes.note || '').slice(0, 2000);
    if (clip.needs_details && clip.category && clip.score) delete clip.needs_details; // he has given the details
    clip.updated_at = new Date().toISOString();
    writeJson(this.file, data);
    return clip;
  }

  /** Change one record in place with fn(record). Returns the record, or null if there is none. */
  update(id, fn) {
    const data = this.#read();
    const clip = data.clips.find((c) => c.id === id);
    if (!clip) return null;
    fn(clip);
    writeJson(this.file, data);
    return clip;
  }

  /** Add a record only if its id is free (a file found in media/). Returns the record, or null if the id is taken. */
  add(record) {
    const data = this.#read();
    if (data.clips.some((c) => c.id === record.id)) return null;
    const now = new Date().toISOString();
    const next = { ...record, saved_at: now, updated_at: now };
    data.clips.push(next);
    writeJson(this.file, data);
    return next;
  }

  /**
   * The owner's word on a watermark: 'yes', 'no', or 'auto' (let the check decide again).
   * His word is kept apart from the automatic result and is never replaced by it.
   */
  setWatermarkByOwner(id, answer) {
    return this.update(id, (clip) => {
      const wm = clip.watermark || { status: 'unchecked', items: [] };
      const auto = wm.by === 'owner' ? wm.auto || null : wm.status === 'unchecked' ? null : { status: wm.status, items: wm.items || [], checked_at: wm.checked_at || null, version: wm.version || null };
      if (answer === 'auto') clip.watermark = auto ? { ...auto, by: 'auto' } : { status: 'unchecked', items: [], by: 'auto' };
      else clip.watermark = { status: answer === 'yes' ? 'found' : 'none', items: auto?.items || [], by: 'owner', set_at: new Date().toISOString(), auto };
    });
  }

  /** Move a clip's files into trash/ and take it out of the list. Nothing is deleted. */
  trash(id) {
    const data = this.#read();
    const i = data.clips.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const [clip] = data.clips.splice(i, 1);
    const trashDir = path.join(this.dir, 'trash');
    fs.mkdirSync(trashDir, { recursive: true });
    const stamp = Date.now();
    for (const rel of [clip.file, clip.thumb]) {
      const from = rel && path.join(this.dir, rel);
      // the folder goes into the name: a photo and its thumbnail are both called <id>.jpg
      if (from && fs.existsSync(from)) fs.renameSync(from, path.join(trashDir, `${stamp}_${rel.replace(/\//g, '_')}`));
    }
    const logFile = path.join(trashDir, 'trashed.json');
    const log = readJson(logFile, []);
    log.push({ ...clip, trashed_at: new Date().toISOString() });
    writeJson(logFile, log);
    writeJson(this.file, data);
    return clip;
  }

  /** Every tag in use, most used first. */
  tags() {
    const count = new Map();
    for (const c of this.all()) for (const t of c.tags || []) count.set(t, (count.get(t) || 0) + 1);
    return [...count].map(([tag, n]) => ({ tag, count: n })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }
}
