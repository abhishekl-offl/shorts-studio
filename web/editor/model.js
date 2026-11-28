// Timeline rules shared by the editor page, the export page and the server. No DOM, no Node APIs.
//
// A project has tracks. The video track is a packed sequence (no gaps): clip, freeze or card items.
// Other tracks hold free items: text, and audio (voice, music, sound effects).
//   clip    {src, in, out}          plays source seconds in..out at normal speed
//   freeze  {src, at, dur}          holds one source frame
//   card    {dur, text}             a full-frame text screen
//   text    {start, dur, text}      words over the picture
//   audio   {src, start, in, out}   plays source seconds in..out, starting at `start`
// Every item has `start` (seconds on the timeline) and a length: out - in, or dur.

export const EPS = 1e-6;
export const MIN_LEN = 0.1;

export function newId(prefix = 'i') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

export const isSpan = (it) => it.type === 'clip' || it.type === 'audio'; // length comes from in/out
export const dur = (it) => Math.max(0, isSpan(it) ? it.out - it.in : it.dur);
export const end = (it) => it.start + dur(it);
export const videoTrack = (project) => project.tracks.find((t) => t.type === 'video');
export const trackOf = (project, id) => project.tracks.find((t) => t.id === id);
export const dbToGain = (db) => (db <= -60 ? 0 : Math.pow(10, db / 20));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const quantize = (t, fps) => Math.round(t * fps) / fps;

export function findItem(project, id) {
  for (const track of project.tracks) {
    const index = track.items.findIndex((x) => x.id === id);
    if (index >= 0) return { track, item: track.items[index], index };
  }
  return null;
}

export function totalDuration(project) {
  const v = videoTrack(project);
  if (v && v.items.length) return end(v.items[v.items.length - 1]);
  let m = 0;
  for (const t of project.tracks) for (const it of t.items) m = Math.max(m, end(it));
  return m;
}

/** The video item showing at time t (the last one at the very end). */
export function videoItemAt(project, t) {
  const items = videoTrack(project)?.items || [];
  for (const it of items) if (t >= it.start - EPS && t < end(it) - EPS) return it;
  return items.length && t >= end(items[items.length - 1]) - EPS ? items[items.length - 1] : null;
}

/** Pack the video track: each item starts where the one before ends. */
export function packVideo(project) {
  let t = 0;
  for (const it of videoTrack(project).items) {
    it.start = t;
    t += dur(it);
  }
}

/** Music marked fit_video always runs to the end of the video (as far as its file, or its saved cut, allows). */
export function fitMusic(project) {
  const total = totalDuration(project);
  for (const t of project.tracks) {
    if (t.type !== 'audio') continue;
    for (const it of t.items) {
      if (!it.fit_video) continue;
      const max = it.max_out || it.srcDur || Infinity;
      it.out = Math.min(max, it.in + Math.max(MIN_LEN, total - it.start));
    }
  }
}

// ---- keeping sounds, words and voice on their moment when the video track changes ----

/** Before a change to the video track: note which video item each other item sits on, and how far in. */
export function captureAnchors(project) {
  const v = videoTrack(project);
  const anchors = new Map();
  if (!v || !v.items.length) return anchors;
  for (const t of project.tracks) {
    if (t.type === 'video') continue;
    for (const it of t.items) {
      if (it.fit_video) continue;
      const a = anchorOf(v.items, it);
      if (a) anchors.set(it.id, a);
    }
  }
  return anchors;
}

/**
 * Where an item sits against the video. Usually: on the video item it starts in, `offset` seconds into it.
 * An item marked `anchor: "cut"` (a whoosh on the change from one clip to the next) belongs to the nearest
 * cut instead: `host` is the video item that starts at that cut, and `offset` is the distance from the cut
 * (negative when the sound starts just before it). Then it follows the cut when the clip before it changes.
 */
export function anchorOf(videoItems, it) {
  if (!videoItems.length) return null;
  if (it.anchor === 'cut' && videoItems.length > 1) {
    let best = null;
    for (const x of videoItems.slice(1)) if (!best || Math.abs(x.start - it.start) < Math.abs(best.start - it.start)) best = x;
    return { host: best.id, offset: it.start - best.start, cut: true };
  }
  const host = videoItems.find((x) => it.start >= x.start - EPS && it.start < end(x) - EPS);
  if (host) return { host: host.id, offset: it.start - host.start };
  const tail = end(videoItems[videoItems.length - 1]);
  if (it.start >= tail - EPS) return { host: null, offset: it.start - tail };
  return null;
}

/**
 * After the change: put every anchored item back on its video item.
 * headTrim: Map(video item id -> seconds cut from its head; negative when the head was extended), so a
 * sound that was on a moment of the footage stays on that moment.
 */
export function applyAnchors(project, anchors, headTrim = new Map()) {
  const v = videoTrack(project);
  const byId = new Map(v.items.map((x) => [x.id, x]));
  const tail = v.items.length ? end(v.items[v.items.length - 1]) : 0;
  for (const t of project.tracks) {
    if (t.type === 'video') continue;
    for (const it of t.items) {
      const a = anchors.get(it.id);
      if (!a) continue;
      if (a.host === null) it.start = tail + a.offset;
      else if (!byId.has(a.host)) continue;
      else if (a.cut) it.start = Math.max(0, byId.get(a.host).start + a.offset);
      else it.start = byId.get(a.host).start + Math.max(0, a.offset - (headTrim.get(a.host) || 0));
    }
  }
  fitMusic(project);
}

/** Change the video track with `fn`, keeping everything else on its moment when `linked` is on. */
export function editVideo(project, linked, fn) {
  const anchors = linked ? captureAnchors(project) : null;
  const headTrim = new Map();
  fn(headTrim);
  packVideo(project);
  if (anchors) applyAnchors(project, anchors, headTrim);
  else fitMusic(project);
}

/**
 * Ids of the items that sit on a video item and go with it when it is deleted. Music that spans the video
 * does not, and nor does a sound that belongs to a cut: deleting a clip leaves a cut there, and the sound
 * moves to it.
 */
export function itemsOn(project, videoItem) {
  const ids = [];
  for (const t of project.tracks) {
    if (t.type === 'video') continue;
    for (const it of t.items) if (!it.fit_video && it.anchor !== 'cut' && it.start >= videoItem.start - EPS && it.start < end(videoItem) - EPS) ids.push(it.id);
  }
  return ids;
}

// ---- trimming ----

/**
 * Move one edge of an item by `delta` seconds (positive = later). Returns the delta actually applied
 * after limits (source length, minimum length, timeline start). Does not repack the video track.
 */
export function trimEdge(it, edge, delta) {
  const srcMax = it.srcDur || Infinity;
  if (it.type === 'clip') {
    if (edge === 'l') {
      const d = clamp(delta, -it.in, it.out - it.in - MIN_LEN);
      it.in += d;
      return d;
    }
    const d = clamp(delta, -(it.out - it.in - MIN_LEN), srcMax - it.out);
    it.out += d;
    return d;
  }
  if (it.type === 'audio') {
    if (edge === 'l') {
      const d = clamp(delta, Math.max(-it.in, -it.start), it.out - it.in - 0.02);
      it.in += d;
      it.start += d;
      return d;
    }
    const d = clamp(delta, -(it.out - it.in - 0.02), srcMax - it.out);
    it.out += d;
    return d;
  }
  // freeze, card, text: only a length
  if (edge === 'l') {
    const d = clamp(delta, it.type === 'text' ? -it.start : -Infinity, it.dur - MIN_LEN);
    it.dur -= d;
    if (it.type === 'text') it.start += d;
    return d;
  }
  const d = Math.max(delta, -(it.dur - MIN_LEN));
  it.dur += d;
  return d;
}

/** Nearest of `candidates` to t within `tolerance`, else t. */
export function snapTime(t, candidates, tolerance) {
  let best = t;
  let bd = tolerance;
  for (const c of candidates) {
    const d = Math.abs(c - t);
    if (d < bd) {
      bd = d;
      best = c;
    }
  }
  return best;
}

/** Times worth snapping to: 0, every item edge, the end. `skipId` leaves out the item being dragged. */
export function snapPoints(project, skipId) {
  const pts = [0];
  for (const t of project.tracks) for (const it of t.items) if (it.id !== skipId) pts.push(it.start, end(it));
  return pts;
}

// ---- framing ----

/** The largest centred part of the source that has the output's shape, as [x, y, w, h] in source pixels. */
export function coverRect(srcW, srcH, outW, outH) {
  const ar = outW / outH;
  if (srcW / srcH > ar) {
    const w = srcH * ar;
    return [(srcW - w) / 2, 0, w, srcH];
  }
  const h = srcW / ar;
  return [0, (srcH - h) / 2, srcW, h];
}

/** The part of the source frame an item shows at local progress u (0..1), eased, as [x, y, w, h]. */
export function viewRect(item, srcW, srcH, u, outW, outH) {
  const cover = coverRect(srcW, srcH, outW, outH);
  if (!item.view) return cover;
  const a = item.view.from || cover;
  const b = item.view.to || a;
  const k = u * u * (3 - 2 * u);
  return a.map((v, i) => v + (b[i] - v) * k);
}

export const viewMoves = (item) => !!(item.view && item.view.to && item.view.from && item.view.to.some((v, i) => Math.abs(v - item.view.from[i]) > 0.01));

// ---- captions that follow the voice ----

/**
 * Every spoken word with its time on the timeline, from the voice items that carry a caption.
 * A voice item's caption is {words: [{w, s, e}], group}: s and e are seconds from the start of its file.
 * Words outside the item's in..out are dropped, so trimming a line trims its caption too.
 */
export function captionWords(project) {
  const out = [];
  const voice = project.tracks.filter((t) => t.type === 'audio' && t.role === 'voice' && !t.muted);
  const items = voice.flatMap((t) => t.items).filter((it) => it.caption?.words?.length);
  items.sort((a, b) => a.start - b.start);
  for (const it of items) {
    for (const w of it.caption.words) {
      if (w.s < it.in - 0.05 || w.s > it.out) continue;
      out.push({ w: w.w, t0: it.start + (w.s - it.in), t1: it.start + (Math.max(w.e, w.s + 0.1) - it.in), group: it.caption.group ?? 0, item: it.id });
    }
  }
  return out;
}

/** Replace a caption's text while keeping its timing: same word count keeps each time, else spread evenly. */
export function retimeCaption(caption, text, span) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const old = caption.words || [];
  if (words.length === old.length) return { ...caption, words: words.map((w, i) => ({ ...old[i], w })) };
  const s0 = old.length ? old[0].s : span[0];
  const e1 = old.length ? old[old.length - 1].e : span[1];
  const total = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  let t = s0;
  return {
    ...caption,
    words: words.map((w) => {
      const d = ((e1 - s0) * (w.length + 1)) / total;
      const out = { w, s: t, e: t + d * 0.9 };
      t += d;
      return out;
    }),
  };
}
