// Does a video carry someone else's watermark or logo? Used for every clip in the clip library and for the
// finished export (where our own channel mark is ignored).
//
// How: about 16 frames are taken from across the video. Apple's Vision framework reads the words in each
// (server/qc/ocr.js), and words that come back at the same place in many frames are a mark (a TikTok-style mark
// that jumps between two or three places counts too). Separately, small shapes whose edges stay put while the
// picture around them changes are a logo without words. It is careful on purpose: "found" only for an @handle,
// a known app or brand name, or a handle-like name; "unsure" for something static and small that is not clear;
// big lines of text that stay on screen are the clip's own caption, not a mark.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cfg } from '../lib/config.js';
import { probe } from '../lib/ff.js';
import { ocrImages } from './ocr.js';

export const WATERMARK_VERSION = 1;

// ---------------------------------------------------------------- words: grouping and naming (pure)

/** Lower case, single spaces, no punctuation around it (an @ at the start is kept). */
export function normText(t) {
  return String(t)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}@]+|[^\p{L}\p{N}]+$/gu, '');
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** Two readings of the same words (the text reader slips a letter now and then). */
export function sameText(a, b) {
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  if (short < 5) return false;
  return 1 - lev(a, b) / Math.max(a.length, b.length) >= 0.8;
}

const centre = (b) => [b[0] + b[2] / 2, b[1] + b[3] / 2];
const median = (list) => {
  const s = [...list].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

/** Group a word's sightings by where they were: [{box (median), frames, hits}] most seen first. */
export function clusterPlaces(hits, near = 0.08) {
  const places = [];
  for (const h of hits) {
    const [cx, cy] = centre(h.box);
    let p = places.find((q) => Math.abs(q.cx - cx) < near && Math.abs(q.cy - cy) < near);
    if (!p) places.push((p = { cx, cy, hits: [] }));
    p.hits.push(h);
    const cs = p.hits.map((x) => centre(x.box));
    p.cx = median(cs.map((c) => c[0]));
    p.cy = median(cs.map((c) => c[1]));
  }
  return places
    .map((p) => ({ box: [0, 1, 2, 3].map((i) => round4(median(p.hits.map((x) => x.box[i])))), frames: new Set(p.hits.map((x) => x.f)).size, hits: p.hits.length }))
    .sort((a, b) => b.frames - a.frames);
}

const round4 = (v) => Math.round(v * 10000) / 10000;

/**
 * Words that come back in many of the sampled frames.
 * frames: [{text: [{t, c, box}]}] in time order. Returns [{text, key, frames, frac, places, stable, first, last}]
 * where first and last are frame numbers.
 */
export function groupTexts(frames, { minFrac = 0.35, minConf = 0.35 } = {}) {
  const N = frames.length;
  const groups = [];
  frames.forEach((fr, f) => {
    for (const w of fr.text || []) {
      if (!(w.c >= minConf) || !Array.isArray(w.box)) continue;
      const key = normText(w.t);
      if (key.replace(/[^\p{L}\p{N}@]/gu, '').length < 3) continue; // a single letter or a number on screen says nothing
      let g = groups.find((x) => sameText(x.key, key));
      if (!g) groups.push((g = { key, texts: new Map(), hits: [] }));
      g.texts.set(w.t.trim(), (g.texts.get(w.t.trim()) || 0) + 1);
      g.hits.push({ f, box: w.box });
    }
  });
  const need = Math.max(2, Math.ceil(minFrac * N));
  const out = [];
  for (const g of groups) {
    const seen = [...new Set(g.hits.map((h) => h.f))].sort((a, b) => a - b);
    if (seen.length < need) continue;
    const places = clusterPlaces(g.hits);
    const top = places.slice(0, 3).reduce((n, p) => n + p.hits, 0);
    const text = [...g.texts].sort((a, b) => b[1] - a[1])[0][0];
    out.push({ text, key: g.key, frames: seen.length, frac: round4(seen.length / N), places, stable: top >= 0.7 * g.hits.length, first: seen[0], last: seen.at(-1) });
  }
  return out.sort((a, b) => b.frames - a.frames);
}

const BRANDS = /(^|[^a-z])(tik ?tok|capcut|instagram|reels|youtube|ifunny|9gag|fail ?army|ladbible|unilad|jukin ?media|viral ?hog|newsflare|storyful|rumble|daily ?mail|pubity|memezar|kapwing|inshot|snapchat|likee|kwai|triller|douyin|bilibili)([^a-z]|$)/i;

/** An @handle, or a one-word name that looks like one (letters with dots, underscores or numbers). */
export function handleLike(text) {
  const t = String(text).trim();
  if (/^@[\p{L}\p{N}._]{2,30}$/u.test(t)) return true;
  return /^[\p{L}\p{N}._]{4,30}$/u.test(t) && /[._\d]/.test(t) && /\p{L}/u.test(t) && !/^\d+([.:]\d+)*$/.test(t);
}

/** What kind of thing a group of repeated words is: 'mark' (sure), 'maybe', 'caption' or null (nothing). */
export function kindOfText(g) {
  const t = g.text.trim();
  const words = t.split(/\s+/).length;
  const h = median(g.places.slice(0, 3).map((p) => p.box[3]));
  if (!g.stable) return null; // words that move with the picture: something in the scene, not a mark
  if (t.includes('@') || BRANDS.test(t) || (words === 1 && handleLike(t))) return 'mark';
  if (words >= 4 || h >= 0.05) return 'caption';
  if (h < 0.04 && words <= 3) return 'maybe';
  return 'caption';
}

/** "top right", "middle left", "bottom centre" for a box given as fractions of the frame. */
export function where(box) {
  const [cx, cy] = centre(box);
  const v = cy < 0.34 ? 'top' : cy > 0.66 ? 'bottom' : 'middle';
  const hz = cx < 0.34 ? 'left' : cx > 0.66 ? 'right' : 'centre';
  return v === 'middle' && hz === 'centre' ? 'centre' : `${v} ${hz}`;
}

export function overlap(a, b) {
  const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return x * y;
}
/** How much of box a is covered by box b, 0 to 1. */
export const coveredBy = (a, b) => (a[2] * a[3] > 0 ? overlap(a, b) / (a[2] * a[3]) : 0);

// ---------------------------------------------------------------- shapes that stay put (pure)

/**
 * Small regions whose edges stay in place while the picture around them changes: a logo without words.
 * gray: {w, h, frames: [Uint8Array w*h]}. Returns {regions: [{box, persist, around}], moving, still_scene, std}.
 * `std` (per pixel, 0 to 255) is kept so callers can ask whether the picture around a box moves.
 */
export function staticRegions({ w, h, frames }) {
  const N = frames.length;
  const P = w * h;
  const sum = new Float64Array(P);
  const sq = new Float64Array(P);
  const edges = new Uint16Array(P);
  for (const f of frames) {
    for (let p = 0; p < P; p++) {
      sum[p] += f[p];
      sq[p] += f[p] * f[p];
    }
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w + x;
        if (Math.abs(f[p + 1] - f[p - 1]) + Math.abs(f[p + w] - f[p - w]) > 60) edges[p]++;
      }
    }
  }
  const std = new Float32Array(P);
  for (let p = 0; p < P; p++) {
    const m = sum[p] / N;
    std[p] = Math.sqrt(Math.max(0, sq[p] / N - m * m));
  }
  // black bars and the frame's own border are not marks
  const skip = new Uint8Array(P);
  for (let y = 0; y < h; y++) {
    let m = 0;
    let s = 0;
    for (let x = 0; x < w; x++) {
      m += sum[y * w + x] / N;
      s = Math.max(s, std[y * w + x]);
    }
    if (m / w < 24 && s < 10) for (let x = 0; x < w; x++) skip[y * w + x] = 1;
  }
  for (let x = 0; x < w; x++) {
    let m = 0;
    let s = 0;
    for (let y = 0; y < h; y++) {
      m += sum[y * w + x] / N;
      s = Math.max(s, std[y * w + x]);
    }
    if (m / h < 24 && s < 10) for (let y = 0; y < h; y++) skip[y * w + x] = 1;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) skip[y * w + x] = 1;

  let open = 0;
  let movingPx = 0;
  for (let p = 0; p < P; p++) {
    if (skip[p]) continue;
    open++;
    if (std[p] > 18) movingPx++;
  }
  const moving = open ? movingPx / open : 0;
  const result = { regions: [], moving: round4(moving), still_scene: moving < 0.25, std, w, h };
  // With a still camera, the room's own edges (cupboards, knobs, a window) stay put next to a moving person and
  // look just like a logo. Only a picture that changes almost everywhere tells a logo apart.
  if (N < 6 || moving < 0.5) return result;

  // edges seen in at least 80% of the frames, outside the bars, grown by one pixel so a logo's parts join up
  const hot = new Uint8Array(P);
  for (let p = 0; p < P; p++) if (!skip[p] && edges[p] >= 0.8 * N) hot[p] = 1;
  const grown = new Uint8Array(P);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (hot[y * w + x]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) grown[(y + dy) * w + x + dx] = 1;

  const seen = new Uint8Array(P);
  const regions = [];
  for (let start = 0; start < P; start++) {
    if (!grown[start] || seen[start]) continue;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let n = 0;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop();
      const x = p % w;
      const y = (p - x) / w;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q >= 0 && q < P && grown[q] && !seen[q] && Math.abs((q % w) - x) <= 1) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    const area = (bw * bh) / P;
    if (area < 0.0006 || area > 0.02 || bw < 3 || bh < 3 || bw > 0.45 * w || bh > 0.3 * h) continue;
    const box = [x0 / w, y0 / h, bw / w, bh / h];
    // marks sit near the frame's edge; something in the middle that stays put is far more likely the scene
    if (Math.min(box[0], box[1], 1 - box[0] - box[2], 1 - box[1] - box[3]) > 0.1) continue;
    const around = ringStd({ std, w, h }, box);
    if (around < 20) continue; // the picture around it is still too: probably part of the scene
    let inside = 0;
    const insideStd = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        insideStd.push(std[y * w + x]);
        if (hot[y * w + x]) inside++;
      }
    }
    if (inside / (bw * bh) < 0.2) continue;
    const still = median(insideStd);
    if (still > 12) continue; // a printed mark does not change; the scene inside this box does
    regions.push({ box: box.map(round4), persist: round4(inside / (bw * bh)), around: Math.round(around), inside: Math.round(still) });
  }
  result.regions = regions;
  return result;
}

/** How much the picture changes just around a box (median per-pixel change, 0 to 255). */
export function ringStd({ std, w, h }, box) {
  const pad = Math.max(3, Math.round(0.03 * w));
  const x0 = Math.max(0, Math.floor(box[0] * w) - pad);
  const y0 = Math.max(0, Math.floor(box[1] * h) - pad);
  const x1 = Math.min(w - 1, Math.ceil((box[0] + box[2]) * w) + pad);
  const y1 = Math.min(h - 1, Math.ceil((box[1] + box[3]) * h) + pad);
  const bx0 = Math.floor(box[0] * w);
  const by0 = Math.floor(box[1] * h);
  const bx1 = Math.ceil((box[0] + box[2]) * w);
  const by1 = Math.ceil((box[1] + box[3]) * h);
  const vals = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (x < bx0 || x > bx1 || y < by0 || y > by1) vals.push(std[y * w + x]);
  return median(vals);
}

// ---------------------------------------------------------------- putting it together (pure)

/**
 * The verdict from the words and the still shapes.
 * groups: from groupTexts; still: from staticRegions (or null); times: seconds of each sampled frame.
 * ignore: boxes (fractions) to leave out (our own mark); ignoreText: words to leave out (our own channel names).
 */
export function judgeMarks(groups, still, { times = [], ignore = [], ignoreText = [], logos = true } = {}) {
  const ign = ignoreText.map(normText).filter(Boolean);
  const ignored = (box) => ignore.some((b) => coveredBy(box, b) > 0.3);
  const items = [];
  const captions = [];
  const explained = []; // boxes of words already accounted for
  const span = (g) => (times.length ? [times[g.first] ?? null, times[g.last] ?? null] : null);
  for (const g of groups) {
    const kind = kindOfText(g);
    const places = g.places.filter((p) => !ignored(p.box));
    if (!kind || !places.length) continue;
    if (ign.some((t) => sameText(t, g.key) || g.key.includes(t) || (t.includes(g.key) && g.key.length >= 5))) continue;
    explained.push(...places.map((p) => p.box));
    if (kind === 'caption') {
      captions.push({ text: g.text, box: places[0].box, frames: g.frames, kind: 'caption', where: where(places[0].box) });
      continue;
    }
    if (kind === 'maybe') {
      // small words that are not clearly a mark: only when they sit near the edge, stay most of the video,
      // and the picture around them moves (otherwise they are part of the scene: a sign, a label, an apron)
      const b = places[0].box;
      const edge = Math.min(b[0], b[1], 1 - b[0] - b[2], 1 - b[1] - b[3]);
      if (g.frac < 0.7 || edge > 0.15 || (still && ringStd(still, b) < 14)) continue;
    }
    items.push({ text: g.text, box: places[0].box, frames: g.frames, kind: 'text', sure: kind === 'mark', where: places.length > 1 ? places.slice(0, 3).map((p) => where(p.box)).join(', then ') : where(places[0].box), places: places.length, seen: span(g) });
  }
  if (logos && still) {
    for (const r of still.regions) {
      if (ignored(r.box) || explained.some((b) => coveredBy(r.box, b) > 0.2 || coveredBy(b, r.box) > 0.2)) continue;
      // a shape right next to a sure mark belongs to it (the TikTok note beside "TikTok")
      const near = items.find((it) => it.sure && Math.abs(centre(it.box)[1] - centre(r.box)[1]) < 0.05 && Math.abs(centre(it.box)[0] - centre(r.box)[0]) < 0.2);
      if (near) continue;
      items.push({ text: '', box: r.box, frames: null, kind: 'logo', sure: false, where: where(r.box), places: 1, seen: null });
    }
  }
  const status = items.some((i) => i.sure) ? 'found' : items.length ? 'unsure' : 'none';
  return { status, items, captions };
}

/** One line for people: "@el_hovakimyan (bottom right)" or "a small logo (top left)". */
export function describeMarks(items = []) {
  return items
    .filter((i) => i.kind !== 'caption')
    .map((i) => (i.kind === 'logo' ? `a small logo (${i.where})` : `${i.text} (${i.where})`))
    .join('; ');
}

// ---------------------------------------------------------------- reading the video

function spawnBuffer(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => (err = (err + d.toString()).slice(-4000)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg failed: ${err.split('\n').slice(-4).join(' ')}`))));
  });
}

const even = (v) => Math.max(2, Math.round(v / 2) * 2);

/**
 * Take `count` frames spread across a video: JPEG pictures (long side 1280) for reading words, and small grey
 * frames (long side 240) for still shapes, from the same moments, in one pass.
 */
export async function sampleFrames(file, { count = 16, dir } = {}) {
  const info = await probe(file);
  if (!info.hasVideo) throw new Error('That file has no picture.');
  const W = info.width;
  const H = info.height;
  const long = Math.max(W, H);
  const jw = even((W * Math.min(1280, long)) / long);
  const jh = even((H * Math.min(1280, long)) / long);
  const gw = even((W * 240) / long);
  const gh = even((H * 240) / long);
  const dur = info.duration || 0;
  fs.mkdirSync(dir, { recursive: true });
  if (dur < 0.6) {
    // a photo or a very short clip: one frame, words only
    await spawnBuffer(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', file, '-frames:v', '1', '-vf', `scale=${jw}:${jh}`, '-q:v', '2', path.join(dir, 'f01.jpg')]);
    return { times: [0], jpgs: [path.join(dir, 'f01.jpg')], gray: null, info };
  }
  const rate = `${count}/${dur.toFixed(3)}`;
  const raw = await spawnBuffer(cfg.ffmpeg, [
    '-hide_banner', '-nostdin', '-y', '-i', file,
    '-filter_complex', `[0:v]fps=${rate},split=2[a][b];[a]scale=${jw}:${jh}[A];[b]scale=${gw}:${gh},format=gray[B]`,
    '-map', '[A]', '-frames:v', String(count), '-q:v', '2', path.join(dir, 'f%02d.jpg'),
    '-map', '[B]', '-frames:v', String(count), '-f', 'rawvideo', 'pipe:1',
  ]);
  const size = gw * gh;
  const frames = [];
  for (let i = 0; i + size <= raw.length && frames.length < count; i += size) frames.push(new Uint8Array(raw.buffer, raw.byteOffset + i, size));
  const jpgs = fs.readdirSync(dir).filter((f) => /^f\d+\.jpg$/.test(f)).sort().map((f) => path.join(dir, f));
  const times = jpgs.map((_, k) => Math.round(((k + 0.5) * dur * 100) / count) / 100);
  return { times, jpgs, gray: frames.length >= 6 ? { w: gw, h: gh, frames } : null, info };
}

/**
 * Check a video for other people's marks.
 * Returns {status: 'none'|'found'|'unsure', items, captions, checked_at, version, frames, still_scene}.
 * ignore: boxes [x, y, w, h] as fractions to leave out (our own mark); ignoreText: our channel names;
 * logos: also look for word-less logos (off for our own exports, whose titles and boxes stay put on purpose).
 */
export async function checkVideoForMarks(file, { ignore = [], ignoreText = [], logos = true, count = 16 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-marks-'));
  try {
    const sample = await sampleFrames(file, { count, dir });
    const read = await ocrImages(sample.jpgs);
    const byFile = new Map(read.map((r) => [r.file, r]));
    const frames = sample.jpgs.map((f) => byFile.get(f) || { text: [] });
    const groups = groupTexts(frames, { minFrac: sample.jpgs.length === 1 ? 0 : 0.35 });
    const still = logos && sample.gray ? staticRegions(sample.gray) : null;
    if (sample.jpgs.length === 1) {
      // a single picture: any @handle or app name on it is a mark
      for (const g of groups) g.stable = true;
    }
    const verdict = judgeMarks(groups, still, { times: sample.times, ignore, ignoreText, logos });
    return { ...verdict, checked_at: new Date().toISOString(), version: WATERMARK_VERSION, frames: sample.jpgs.length, still_scene: still ? still.still_scene : null };
  } finally {
    for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true });
    fs.rmdirSync(dir);
  }
}
