// Timeline rules shared by the editor page, the export page and the server. No DOM, no Node APIs.
//
// A project has tracks. The video track is a packed sequence (no gaps): clip, freeze, card or reaction items.
// Other tracks hold free items: reactions over the picture, arrows, text, and audio (voice, music, effects).
//   clip     {src, in, out}          plays source seconds in..out at normal speed
//   freeze   {src, at, dur}          holds one source frame
//   card     {dur, text}             a full-frame text screen
//   reaction {reaction, kind, src, in, dur, place, box?, sound}
//            a meme clip or picture from the reaction library. place "after": a video-track item shown full
//            screen; place "over": on the reactions track, drawn in `box` over the picture. A clip plays from
//            `in` and holds its last frame if `dur` is longer than what is left of it.
//   arrow    {start, dur, keys: [{t, x, y, angle}]}   a big arrow; keys are seconds from its start
//   text     {start, dur, text}      words over the picture
//   audio    {src, start, in, out}   plays source seconds in..out, starting at `start`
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
      else {
        const trim = headTrim.get(a.host) || 0;
        it.start = byId.get(a.host).start + Math.max(0, a.offset - trim);
        const lost = trim - a.offset; // an arrow's first moments went with the clip's head
        if (it.type === 'arrow' && lost > 0) {
          for (const k of it.keys || []) k.t -= lost; // its keys stay on the same moments of the picture, as in trimEdge
          it.dur = Math.max(MIN_LEN, it.dur - lost);
        }
      }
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

/**
 * The full-screen reactions right after a video item: its punchlines. They belong to it, so with "Keep sounds
 * with clips" on they move with it and are deleted with it. A reaction has none of its own.
 */
export function punchlinesOf(videoItems, item) {
  const out = [];
  const i = videoItems.indexOf(item);
  if (i < 0 || item.type !== 'clip') return out; // a hold or a text screen owns no punchline: deleting it keeps one
  for (let k = i + 1; videoItems[k]?.type === 'reaction'; k++) out.push(videoItems[k]);
  return out;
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
  if (it.type === 'reaction') {
    const over = it.place === 'over';
    if (edge === 'l') {
      // the head: a clip starts later (or earlier) in itself; the reaction gets shorter (or longer)
      const lo = Math.max(it.kind === 'clip' ? -it.in : -Infinity, over ? -it.start : -Infinity);
      const hi = Math.min(it.dur - MIN_LEN, it.kind === 'clip' && it.media_dur ? it.media_dur - 0.05 - it.in : Infinity);
      const d = clamp(delta, lo, hi);
      if (it.kind === 'clip') it.in += d;
      if (over) it.start += d;
      it.dur -= d;
      return d;
    }
    const d = Math.max(delta, -(it.dur - MIN_LEN)); // longer than the clip: its last frame is held
    it.dur += d;
    return d;
  }
  if (it.type === 'arrow') {
    if (edge === 'l') {
      const d = clamp(delta, -it.start, it.dur - MIN_LEN);
      it.start += d;
      it.dur -= d;
      for (const k of it.keys || []) k.t -= d; // keys stay on the same moment of the picture
      return d;
    }
    const d = Math.max(delta, -(it.dur - MIN_LEN));
    it.dur += d;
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

// ---- the whoosh into an entry: a short blur across the cut ----

export const TRANSITION_FRAMES = 4; // two frames before the cut and two after it: about 0.13 s at 30 fps

/**
 * The transition into video-track item k, or null: the item's own `transition` ({style, frames} or false),
 * else the project's default (`project.transition`, {style: "blur", frames?}) on every entry after the first.
 * Pieces with `entry` false are jump cuts inside a clip and a full-screen reaction follows its clip, so those
 * get none by default. `frames` is even: half before the cut, half after it.
 */
export function transitionInto(project, k) {
  const items = videoTrack(project)?.items || [];
  const it = items[k];
  if (!it || k === 0) return null;
  const own = it.transition !== undefined;
  const tr = own ? it.transition : project.transition;
  if (!tr || (!own && (it.entry === false || it.type === 'reaction'))) return null;
  const frames = Math.max(2, 2 * Math.round((tr.frames || TRANSITION_FRAMES) / 2));
  return { style: tr.style || 'blur', frames };
}

/** The transition under way at time t: {prev, next, style, p} with p from 0 to 1 across its frames, or null. */
export function transitionAt(project, t) {
  const items = videoTrack(project)?.items || [];
  const fps = project.fps || 30;
  for (let k = 1; k < items.length; k++) {
    const tr = transitionInto(project, k);
    if (!tr) continue;
    const half = tr.frames / 2 / fps;
    const cut = items[k].start;
    if (t < cut - half - EPS || t >= cut + half - EPS) continue;
    return { prev: items[k - 1], next: items[k], style: tr.style, p: clamp((t - (cut - half)) / (2 * half), 0, 1) };
  }
  return null;
}

// ---- projects made before reactions and arrows existed ----

/** Add the tracks a project needs, in timeline order. Safe to call on every load. */
export function normalizeProject(p) {
  const want = [
    { id: 'reactions', type: 'overlay', name: 'Reactions', after: 'video' },
    { id: 'graphics', type: 'graphics', name: 'Arrows', after: 'reactions' },
  ];
  for (const w of want) {
    if (p.tracks.some((t) => t.type === w.type)) continue;
    const i = p.tracks.findIndex((t) => t.id === w.after || (w.after === 'video' && t.type === 'video'));
    p.tracks.splice(i + 1, 0, { id: w.id, type: w.type, name: w.name, items: [] });
  }
  if (!p.channel) p.channel = p.format === 'oops_diary' ? 'oops' : 'unreal';
  return p;
}

export const overlayTrack = (p) => p.tracks.find((t) => t.type === 'overlay');
export const graphicsTrack = (p) => p.tracks.find((t) => t.type === 'graphics');

// ---- reactions ----

/** Where in its own clip a reaction is at timeline time t (its last frame is held once the clip runs out). */
export function reactionMediaTime(it, t, fps = 30) {
  const last = it.media_dur ? Math.max(0, it.media_dur - 1 / fps) : Infinity;
  return Math.min(last, it.in + Math.max(0, t - it.start));
}

/** The part of a reaction clip's own sound that plays, as an audio range, or null (no sound, or an image). */
export function reactionAudio(it) {
  if (it.kind !== 'clip' || !it.sound || it.muted || !it.media_has_audio) return null;
  const length = Math.min(it.dur, (it.media_dur || Infinity) - it.in);
  if (!(length > 0.02)) return null;
  return { id: `${it.id}#a`, type: 'audio', src: it.src, start: it.start, in: it.in, out: it.in + length, gain_db: it.gain_db ?? 0, fade_out: 0.08 };
}

// ---- layout (data/layout.json): the shared values, with the project's format on top ----

/** The layout for a project: shared values, then its format's own (ranking, oops_diary). */
export function layoutFor(layout, project) {
  const L = layout || {};
  const f = (L.formats || {})[project?.format] || {};
  return { ...L, ...f, watermark: { ...(L.watermark || {}), ...(f.watermark || {}) } };
}

/** Where clips show on the frame: the format's clip area (below a title band), or the whole frame. */
export function clipArea(layout, project) {
  const a = layoutFor(layout, project).clip_area;
  const W = project?.width || 1080;
  const H = project?.height || 1920;
  return a ? { x: a.x ?? 0, y: a.y ?? 0, w: a.w ?? W, h: a.h ?? H } : { x: 0, y: 0, w: W, h: H };
}

/** The colour behind the clip area (the title band), or null when clips fill the frame. */
export const bandColor = (layout, project) => layoutFor(layout, project).band?.color || null;

/**
 * Fill the area (crop the overflow) or show the whole picture over a blurred copy of itself. The item's own
 * choice wins; else a picture much wider than the area is shown whole, anything else fills it.
 */
export function fitMode(item, info, area) {
  if (item.fit === 'contain' || item.fit === 'cover') return item.fit;
  if (!info?.width || !info?.height) return 'cover';
  // cropping more than about a tenth of the width loses too much of the picture (and maybe a credit at its edge)
  return info.width / info.height / (area.w / area.h) > 1.12 ? 'contain' : 'cover';
}

/** A box for a reaction over the picture: the layout's corner and width, the media's shape, clear of
 *  YouTube's buttons (from y 720 at the right) and inside the clip area. */
export function defaultBox(layout, mw, mh, corner, project) {
  const L = layoutFor(layout, project);
  const frame = L.frame || { w: 1080, h: 1920 };
  const ro = L.reaction_over || {};
  const safe = L.safe || { top: 240, bottom: 400, left: 60, right: 120 };
  const area = L.clip_area || { x: 0, y: safe.top, w: frame.w, h: frame.h - safe.top };
  const w = Math.round(ro.w || 420);
  const h = Math.round((w * (mh || 9)) / (mw || 16));
  const m = ro.margin ?? 30;
  const c = corner || ro.corner || 'top-right';
  const right = Math.min(frame.w - safe.right, 880) - m; // YouTube's button column starts at x 880
  const x = c.endsWith('left') ? Math.max(safe.left, 96) + m : right - w;
  const top = Math.max(area.y ?? 0, safe.top) + m;
  const bottom = frame.h - safe.bottom - m;
  // a ranking's list runs across the middle of the clip: the box goes above or below it, smaller if it must
  const R = project?.ranking;
  if (R && (R.style || L.rank_style) === 'list') {
    const rl = { y0: 790, gap: 140, size: 66, y_last_max: 1480, ...(L.rank_list || {}) };
    const n = rankRows(project).length; // rows, including a number never reached
    const step = n > 1 ? Math.min(rl.gap, (rl.y_last_max - rl.y0) / (n - 1)) : rl.gap;
    const bands = { top: [top, rl.y0 - rl.size * 0.65 - m], bottom: [rl.y0 + Math.max(0, n - 1) * step + rl.size * 0.65 + m, bottom] };
    const want = c.startsWith('top') ? 'top' : 'bottom';
    for (const side of [want, want === 'top' ? 'bottom' : 'top']) {
      const [y0, y1] = bands[side];
      const k = Math.max(0, Math.min(1, (y1 - y0) / h));
      if (k * w < 160 && side === want) continue; // too small there: try the other side of the list
      const bw = Math.round(w * k);
      const bh = Math.round(h * k);
      const bx = c.endsWith('left') ? x : right - bw;
      return { x: Math.round(bx), y: Math.round(side === 'top' ? y0 : y1 - bh), w: bw, h: bh };
    }
  }
  const y = c.startsWith('top') ? top : bottom - h;
  return { x: Math.round(x), y: Math.round(y), w, h };
}

/** The corner a box sits nearest to, so a new picture of another shape can keep that corner where it was. */
export function nearestCorner(box, frame = { w: 1080, h: 1920 }) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return `${cy < frame.h / 2 ? 'top' : 'bottom'}-${cx < frame.w / 2 ? 'left' : 'right'}`;
}

/** The same box for media of another shape: same width, the nearest corner stays put. */
export function refitBox(box, mw, mh, frame = { w: 1080, h: 1920 }) {
  const corner = nearestCorner(box, frame);
  const h = Math.round((box.w * (mh || 9)) / (mw || 16));
  const y = corner.startsWith('top') ? box.y : box.y + box.h - h;
  return { x: box.x, y, w: box.w, h };
}

/** Items in other tracks that go with a reaction: its paired sound. */
export const pairedWith = (p, it) => (it.pair ? findItem(p, it.pair) : null);

/**
 * Move a reaction from over the picture to after the clip it sits on (full screen), or back.
 * Its paired sound keeps its distance from the reaction. Returns the reaction.
 */
export function switchPlace(p, id, place, { linked = true, box } = {}) {
  const found = findItem(p, id);
  if (!found || found.item.type !== 'reaction' || found.item.place === place) return found?.item || null;
  const it = found.item;
  const pair = pairedWith(p, it);
  const pairOffset = pair ? pair.item.start - it.start : 0;
  const v = videoTrack(p);
  const over = overlayTrack(p);
  if (place === 'after') {
    // after the video item it starts on (or the last one)
    const host = videoItemAt(p, it.start) || v.items[v.items.length - 1];
    editVideo(p, linked, () => {
      over.items = over.items.filter((x) => x.id !== id);
      it.over_box = it.box;
      delete it.box;
      it.place = 'after';
      v.items.splice(v.items.indexOf(host) + 1, 0, it);
    });
  } else {
    const i = v.items.indexOf(it);
    const prev = v.items[i - 1] || null;
    // what was placed on the punchline (words, sounds) keeps its place on it
    const on = linked ? [...captureAnchors(p)].filter(([, a]) => a.host === id && !a.cut).map(([x, a]) => [findItem(p, x).item, a.offset]) : [];
    editVideo(p, linked, () => {
      v.items.splice(i, 1);
    });
    it.place = 'over';
    it.box = it.over_box || box || { x: 620, y: 520, w: 420, h: 236 };
    delete it.over_box;
    // over the end of the clip it came after
    it.start = prev ? Math.max(prev.start, end(prev) - it.dur) : 0;
    over.items.push(it);
    for (const [x, off] of on) x.start = Math.max(0, it.start + off);
  }
  if (pair) pair.item.start = Math.max(0, it.start + pairOffset);
  fitMusic(p);
  return it;
}

// ---- arrows ----

/** Where an arrow is at timeline time t: {x, y, angle} (tip position in frame pixels, angle in degrees). */
export function arrowAt(it, t) {
  const keys = (it.keys || []).slice().sort((a, b) => a.t - b.t);
  if (!keys.length) return { x: 540, y: 960, angle: 135 };
  const u = t - it.start;
  if (u <= keys[0].t) return keys[0];
  if (u >= keys[keys.length - 1].t) return keys[keys.length - 1];
  let k = 0;
  while (k < keys.length - 2 && keys[k + 1].t < u) k++;
  const a = keys[k];
  const b = keys[k + 1];
  const f = (u - a.t) / Math.max(1e-6, b.t - a.t);
  let da = (b.angle ?? 135) - (a.angle ?? 135);
  if (da > 180) da -= 360;
  if (da < -180) da += 360;
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, angle: (a.angle ?? 135) + da * f };
}

/** Set the arrow's position at timeline time t: replace a key within half a frame, or add one. */
export function setArrowKey(it, t, pos, fps = 30) {
  const u = Math.max(0, Math.min(it.dur, t - it.start));
  it.keys = it.keys || [];
  const near = it.keys.find((k) => Math.abs(k.t - u) < 0.5 / fps);
  const at = arrowAt(it, t);
  const key = { t: Math.round(u * 1000) / 1000, x: Math.round(pos.x ?? at.x), y: Math.round(pos.y ?? at.y), angle: Math.round(pos.angle ?? at.angle) };
  if (near) Object.assign(near, key);
  else it.keys.push(key);
  it.keys.sort((a, b) => a.t - b.t);
}

// ---- ranking ----
// A ranking reel numbers its entries from the clip order, so the numbers stay right after trims, reorders and
// deletes. project.ranking = {title, style: "big" | "list", count: "down" | "up"}. An entry starts at a clip item
// (not one marked `entry: false`) and lasts until the next one; holds and reactions after a clip belong to it.
// An optional ranking.numbers is the list's numbers top to bottom: the entries fill its rows from the bottom up, in
// play order, and count and tease do nothing then.

/** The usual list, top to bottom: 5 clips play 4, 6, 3, 2, 1; with 4 clips "1." stays empty. */
export const LIST_NUMBERS = [1, 2, 3, 6, 4];

/** The maximum length for a ranking, in seconds. */
export const RANKING_MAX_S = 32;

/** Oops Diary's maximum: its diary narration needs more room. */
export const OOPS_RANKING_MAX_S = 35;

/** The maximum length for this project's ranking: 35 s on Oops Diary, 32 s on Unreal Shorts TV. */
export function rankingMaxSeconds(project) {
  return project?.channel === 'oops' || project?.format === 'oops_ranking' ? OOPS_RANKING_MAX_S : RANKING_MAX_S;
}

/** The project's own list for `count` entries, made longer at the bottom (max + 1, max + 2...) when there are more
 *  entries than numbers; null for a countdown or a count up. */
function listNumbers(project, count) {
  const own = project.ranking?.numbers;
  if (!Array.isArray(own) || !own.length) return null;
  const ns = own.slice();
  while (ns.length < count) ns.push(Math.max(...ns) + 1);
  return ns;
}

export function rankEntries(project) {
  const items = videoTrack(project)?.items || [];
  const starts = items.filter((it) => it.type === 'clip' && it.entry !== false);
  const total = totalDuration(project);
  const ns = listNumbers(project, starts.length);
  const down = (project.ranking?.count || 'down') === 'down';
  // counting down there is one number more than there are clips and the last one is never reached (5, 4, 3, 2 for
  // 4 clips): viewers wait for number 1. tease: false turns it off.
  const top = starts.length + (down && project.ranking?.tease !== false ? 1 : 0);
  return starts.map((it, i) => {
    const n = ns ? ns[ns.length - 1 - i] : down ? top - i : i + 1;
    return {
      id: it.id,
      n,
      // row 0 is the top row: a list of numbers fills from the bottom row up; a countdown has a row per number from 1
      row: ns ? ns.length - 1 - i : n - 1,
      start: it.start,
      end: i + 1 < starts.length ? starts[i + 1].start : total,
      label: it.rank_label || '',
    };
  });
}

/** The list's rows, top to bottom: {n, row, entry}. entry is null for a number no clip reaches: it stays empty. */
export function rankRows(project) {
  const entries = rankEntries(project);
  // a countdown or a count up: a row per number from 1, also the one never reached
  const ns = listNumbers(project, entries.length) || Array.from({ length: Math.max(0, ...entries.map((e) => e.n)) }, (_, i) => i + 1);
  return ns.map((n, row) => ({ n, row, entry: entries.find((e) => e.row === row) || null }));
}

/** The entry showing at time t, or null. */
export function rankEntryAt(project, t) {
  return rankEntries(project).find((e) => t >= e.start - EPS && t < e.end - EPS) || null;
}
