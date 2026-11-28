// The clip library on disk: <clip_library>/clips.json plus media/, thumbs/ and trash/.
// clips.json is {version: 1, clips: [record, ...]}. One record per saved clip:
//   {id, file, thumb, category, tags, score, note,
//    source: {site, url, shortcode, item, of, username, caption, taken_at},
//    media: {duration, width, height, fps, has_audio, bytes}, saved_at, updated_at}
// Every change is read, changed and written back in one go, so two downloads finishing together cannot clash.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from '../lib/store.js';

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);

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

  /** Add a new record, or replace the one with the same id (keeping its first saved_at). */
  put(record) {
    const data = this.#read();
    const now = new Date().toISOString();
    const i = data.clips.findIndex((c) => c.id === record.id);
    const next = { ...record, saved_at: i >= 0 ? data.clips[i].saved_at : now, updated_at: now };
    if (i >= 0) data.clips[i] = next;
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
    clip.updated_at = new Date().toISOString();
    writeJson(this.file, data);
    return clip;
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
