// Checks on a finished Short: black picture, gaps with no sound, long still pictures, loudness, length and size,
// other people's marks in the picture, and words or graphics placed where YouTube's own buttons and title cover
// the frame. The measured part runs ffmpeg once over the whole video.
//
// Report: {ok, hard_fails, warnings, info, measures: {lufs, true_peak, seconds, width, height, fps, black, silences,
// freezes}, marks, file, project, checked_at}. Each problem is {check, message, at?}: plain words for the owner.
import fs from 'node:fs';
import path from 'node:path';
import { defaultBox, dur, end, layoutFor, overlayTrack, rankRows, rankingMaxSeconds, videoTrack } from '../../web/editor/model.js';
import { cfg, resolveSrc } from '../lib/config.js';
import { probe, run } from '../lib/ff.js';
import { readJson, writeJson } from '../lib/store.js';
import { checkVideoForMarks, describeMarks } from './watermark.js';

const num = (s) => (s == null ? null : Number(s));
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);

/** 74.3 -> "1:14" */
export function clock(t) {
  if (t == null || !Number.isFinite(t)) return '';
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- reading ffmpeg's report (pure)

/** blackdetect lines: [{start, end, dur}] */
export function parseBlack(text) {
  const out = [];
  for (const m of String(text).matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/g)) out.push({ start: r2(num(m[1])), end: r2(num(m[2])), dur: r2(num(m[3])) });
  return out;
}

/** freezedetect lines: [{start, end, dur}]. A still picture that lasts to the end has no end line: it ends at `total`. */
export function parseFreeze(text, total = null) {
  const out = [];
  let open = null;
  for (const line of String(text).split('\n')) {
    let m = /freeze_start:\s*([\d.]+)/.exec(line);
    if (m) {
      open = { start: r2(num(m[1])), end: null, dur: null };
      out.push(open);
      continue;
    }
    m = /freeze_duration:\s*([\d.]+)/.exec(line);
    if (m && open) open.dur = r2(num(m[1]));
    m = /freeze_end:\s*([\d.]+)/.exec(line);
    if (m && open) {
      open.end = r2(num(m[1]));
      if (open.dur == null) open.dur = r2(open.end - open.start);
      open = null;
    }
  }
  for (const f of out) {
    if (f.end == null && total != null) {
      f.end = r2(total);
      f.dur = r2(total - f.start);
    }
  }
  return out.filter((f) => f.dur != null);
}

/** silencedetect lines: [{start, end, dur}]. A silence that lasts to the end has no end line. */
export function parseSilence(text, total = null) {
  const out = [];
  let open = null;
  for (const line of String(text).split('\n')) {
    let m = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (m) {
      open = { start: r2(Math.max(0, num(m[1]))), end: null, dur: null };
      out.push(open);
      continue;
    }
    m = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line);
    if (m && open) {
      open.end = r2(num(m[1]));
      open.dur = r2(num(m[2]));
      open = null;
    }
  }
  for (const s of out) {
    if (s.end == null && total != null) {
      s.end = r2(total);
      s.dur = r2(total - s.start);
    }
  }
  return out.filter((s) => s.dur != null);
}

/** ebur128 summary: {lufs, true_peak} (true_peak in dBTP) or nulls. */
export function parseLoudness(text) {
  const t = String(text);
  const at = t.lastIndexOf('Summary:');
  const sum = at >= 0 ? t.slice(at) : t;
  const I = /\bI:\s*(-?[\d.]+|-inf)\s*LUFS/.exec(sum);
  const peakBlock = /True peak:\s*\n\s*Peak:\s*(-?[\d.]+|-inf)\s*dBFS/.exec(sum);
  const val = (m) => (!m ? null : m[1] === '-inf' ? -Infinity : Number(m[1]));
  return { lufs: val(I), true_peak: val(peakBlock) };
}

// ---------------------------------------------------------------- what sits where on the frame (pure)

const STYLE_OF = { title: 'title', label: 'label', rank: 'rank' };

/**
 * A rough box [x, y, w, h] in pixels for words on screen, centred on (x, y) as the editor draws them: the layout's
 * style, then the project's format's (data/layout.json "formats"), then the item's own values.
 */
export function textBox(item, layout, project = null) {
  const name = STYLE_OF[item.style] || 'label';
  const style = { ...(layout[name] || layout.label || {}), ...(layout.formats?.[project?.format]?.[name] || {}) };
  const size = Number(item.size || style.size || 60);
  const x = Number(item.x ?? style.x ?? 540);
  const y = Number(item.y ?? style.y ?? 960);
  const maxW = Number(style.w || 900);
  const lines = String(item.text || '').split('\n');
  const perLine = Math.max(1, Math.floor(maxW / (size * 0.55)));
  let rows = 0;
  let widest = 0;
  for (const l of lines) {
    rows += Math.max(1, Math.ceil(l.length / perLine));
    widest = Math.max(widest, Math.min(maxW, l.length * size * 0.55));
  }
  const h = rows * size * 1.15;
  return [x - widest / 2, y - h / 2, widest, h];
}

/** Share of box a (pixels) covered by box b. */
export function covered(a, b) {
  const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return a[2] * a[3] > 0 ? (x * y) / (a[2] * a[3]) : 0;
}

/**
 * The box an arrow covers at one of its keys, as drawArrow (web/editor/overlays.js) draws it: the tip at (x, y),
 * the body back along `angle`, its length and width from the layout's arrow times the item's size (1 is normal),
 * plus its outline and the black edge stepped down and to the right.
 */
export function arrowBox(key, size, style = {}) {
  const st = { length: 230, width: 150, stroke_w: 4, edge_depth: 14, ...style };
  const s = Number(size) || 1;
  const L = st.length * s;
  const half = (st.width * s) / 2; // the head
  const shaft = st.width * s * 0.22;
  const a = ((key.angle ?? 135) * Math.PI) / 180;
  const xs = [];
  const ys = [];
  for (const [u, v] of [[0, 0], [-L * 0.48, -half], [-L * 0.48, half], [-L, -shaft], [-L, shaft]]) {
    xs.push(key.x + u * Math.cos(a) - v * Math.sin(a));
    ys.push(key.y + u * Math.sin(a) + v * Math.cos(a));
  }
  const pad = Number(st.stroke_w) || 0;
  const depth = (Number(st.edge_depth) || 0) * s;
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  return [x0, y0, Math.max(...xs) + pad + depth * 0.55 - x0, Math.max(...ys) + pad + depth - y0];
}

const DIARY_PAGE = [50, 1250, 880, 196]; // where drawDiary (web/editor/overlays.js) puts the page

/**
 * Everything we place on the frame, with a name, a time and a box: [{what, name, at, box}].
 * names: reaction id -> the name he sees (from the reaction library).
 */
export function placedBoxes(project, layout, names = new Map()) {
  const out = [];
  for (const t of project?.tracks || []) {
    // a muted text or arrow row is not drawn; on the Reactions row, off is their sound and they are still drawn
    if (t.muted && (t.type === 'text' || t.type === 'graphics')) continue;
    for (const it of t.items || []) {
      if (t.type === 'text' && it.text) out.push({ what: 'Text', name: `"${String(it.text).replace(/\s+/g, ' ').slice(0, 40)}"`, at: it.start, box: textBox(it, layout, project) });
      else if (t.type === 'overlay' && it.box) out.push({ what: 'Reaction', name: it.name || names.get(String(it.reaction)) || it.reaction || '', at: it.start, box: [it.box.x, it.box.y, it.box.w, it.box.h] });
      else if (t.type === 'graphics' && Array.isArray(it.keys)) {
        for (const k of it.keys) out.push({ what: 'Arrow', name: '', at: (it.start || 0) + (k.t || 0), box: arrowBox(k, it.size, layout.arrow) });
      }
    }
  }
  if (project?.captions?.style === 'diary') out.push({ what: 'Diary page', name: '', at: 0, box: DIARY_PAGE });
  return out;
}

/** Placed things that go under YouTube's buttons or title: [{check, message, at}] (one per thing and zone). */
export function zoneProblems(project, layout, names) {
  const zones = layout.ui_zones || [];
  const seen = new Set();
  const out = [];
  for (const p of placedBoxes(project, layout, names)) {
    for (const z of zones) {
      if (covered(p.box, [z.x, z.y, z.w, z.h]) <= 0.15) continue;
      const key = `${p.what}|${p.name}|${z.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ check: 'zones', message: `${p.what}${p.name ? ` ${p.name}` : ''} at ${clock(p.at)} goes under YouTube's ${z.name}.`, at: r2(p.at) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- our own mark, so it is not reported

const CHANNEL_NAMES = { unreal: 'Unreal Shorts TV', oops: 'Oops Diary' };

/**
 * Our channel names and where our mark sits (boxes as fractions), so the mark check leaves them out. The place
 * is the project's format's (a ranking centres the mark under the title), as drawMark in web/editor/overlays.js.
 */
export function ownMark(layout, project) {
  const channels = readJson(path.join(cfg.dataDir, 'channels.json'), null);
  const names = new Set(Object.values(CHANNEL_NAMES));
  for (const c of Object.values(channels?.channels || channels || {})) if (c && typeof c === 'object' && c.name) names.add(String(c.name));
  if (project?.channel && channels?.[project.channel]?.name) names.add(String(channels[project.channel].name));
  for (const n of [...names]) names.add(n.replace(/\s+TV$/i, ''));
  const W = layout.frame?.w || 1080;
  const H = layout.frame?.h || 1920;
  const m = layoutFor(layout, project).watermark || {};
  const h = Number(m.h || 64);
  const w = h * 8; // the logo and the channel name beside it
  const x = m.corner?.includes('right') ? W - (m.x || 48) - w : m.corner?.endsWith('center') ? (W - w) / 2 + Number(m.x || 0) : Number(m.x || 48);
  const y = m.corner?.startsWith('bottom') ? H - Number(m.y || 0) - h : Number(m.y || 180);
  return { names: [...names], boxes: [[x / W, y / H, w / W, (h * 1.4) / H].map((v) => Math.max(0, Math.min(1, v)))] };
}

/**
 * Where and when we draw words ourselves: text items, a ranking's title and its list of labels, the diary page.
 * [{box: [x, y, w, h] as fractions of the frame, from, to}] in seconds. The mark check leaves out what it reads
 * there and then, by place and time only: never by the letters, so a rank number on screen does not hide a mark
 * that happens to contain the same digit.
 */
export function ownTextSpans(project, layout, total) {
  const W = project?.width || 1080;
  const H = project?.height || 1920;
  const out = [];
  const add = ([x, y, w, h], from, to, pad = 30) => out.push({ box: [(x - pad) / W, (y - pad) / H, (w + 2 * pad) / W, (h + 2 * pad) / H], from, to });
  for (const t of project?.tracks || []) {
    if (t.type !== 'text' || t.muted) continue;
    for (const it of t.items || []) if (it.text) add(textBox(it, layout, project), it.start, end(it));
  }
  const R = project?.ranking;
  if (R) {
    const fmt = layout.formats?.[project.format] || {};
    if (R.title) add(textBox({ text: R.title, style: 'title' }, layout, project), 0, total);
    if ((R.style || fmt.rank_style || layout.rank_style || 'big') === 'list') {
      // as drawRanking (web/editor/overlays.js) lays out the list: a row per number from the top (rankRows: smallest
      // first, or his list 1, 2, 3, 6, 4); a label shows after its number from the moment its clip starts
      const L = { x: 96, y0: 790, y_last_max: 1480, gap: 140, size: 66, label_size: 46, w: 700, ...(fmt.rank_list || layout.rank_list || {}) };
      const band = fmt.text_band || layout.text_band || {};
      const right = Math.min(band.x1_beside_buttons ?? 880, band.x1 ?? 960);
      const rows = rankRows(project); // a row per number, also one no clip reaches
      const step = rows.length > 1 ? Math.min(L.gap, (L.y_last_max - L.y0) / (rows.length - 1)) : L.gap;
      const numW = (String(Math.max(0, ...rows.map((r) => r.n))).length + 1) * L.size * 0.6;
      rows.forEach(({ row, entry: e }) => {
        if (!e?.label) return;
        const lx = L.x + numW + L.size * 0.25;
        const labelW = Math.min(Math.max(40, Math.min(L.w, right - lx)), String(e.label).replace(/[*_]/g, '').length * L.label_size * 0.55);
        add([L.x, L.y0 + row * step - L.size * 0.6, lx - L.x + labelW, L.size * 1.2], e.start, total, 20);
      });
    }
  }
  if (project?.captions?.style === 'diary') add(DIARY_PAGE, 0, total, 10);
  return out;
}

/**
 * The stretches of the export to check for marks one clip at a time: [{from, to, src, clip_id}] in seconds.
 * Clips and held frames of the same file in a row are one stretch. Text screens are ours, and reactions are
 * checked in their own files.
 */
export function clipSpans(project, total) {
  const out = [];
  for (const it of videoTrack(project)?.items || []) {
    if (it.type !== 'clip' && it.type !== 'freeze') continue;
    const to = Math.min(end(it), total);
    if (to - it.start <= 0.01) continue;
    const last = out.at(-1);
    if (last && last.src === it.src && Math.abs(last.to - it.start) < 0.01) last.to = to;
    else out.push({ from: it.start, to, src: it.src, clip_id: it.clip_id || null });
  }
  return out;
}

/**
 * The reactions in a reel, over the picture (with or without a box of its own) or after a clip, and the part of
 * their own file that shows: [{item, start, from, len}] (len null for a picture). A clip plays from `in` and
 * holds its last frame.
 */
export function reactionSpans(project, total) {
  const out = [];
  for (const t of project?.tracks || []) {
    if (t.type !== 'video' && t.type !== 'overlay') continue;
    for (const it of t.items || []) {
      if (it.type !== 'reaction' || !it.src || it.start >= total - 0.01) continue;
      const shown = Math.min(dur(it), total - it.start);
      if (it.kind === 'image') out.push({ item: it, start: it.start, from: 0, len: null });
      else out.push({ item: it, start: it.start, from: it.in || 0, len: Math.max(0.05, Math.min(shown, (it.media_dur || Infinity) - (it.in || 0))) });
    }
  }
  return out;
}

/** Does the owner say, in the clip library, that this clip has no watermark? (clips.json, read only) */
export function ownerSaidNone() {
  const lib = readJson(path.join(cfg.clipLibrary, 'clips.json'), { clips: [] });
  const clips = (Array.isArray(lib) ? lib : lib?.clips) || [];
  const byId = new Map(clips.map((c) => [c.id, c]));
  const byFile = new Map(clips.filter((c) => c.file).map((c) => [`clip:${c.file}`, c]));
  return (span) => {
    const c = (span.clip_id && byId.get(span.clip_id)) || byFile.get(span.src);
    return c?.watermark?.by === 'owner' && c.watermark.status === 'none';
  };
}

// ---------------------------------------------------------------- the check

/**
 * Check a finished video. project (optional) adds the placement checks, tells which channel's mark and words are
 * ours, and has the mark check go clip by clip (his own "No watermark" answers in the clip library count) and look
 * at each reaction in its own file. save: write the report beside the video as <video>.check.json.
 */
export async function checkVideo(file, { project = null, save = true, marks = true } = {}) {
  if (!fs.existsSync(file)) throw new Error(`No video at ${file}`);
  const layout = readJson(path.join(cfg.dataDir, 'layout.json'), {});
  const info = await probe(file);
  const total = info.duration || 0;
  const hard = [];
  const warn = [];
  const note = [];

  // one pass: picture checks on the video, silence and loudness on the sound
  const parts = ['[0:v]blackdetect=d=0.1:pic_th=0.98:pix_th=0.10,freezedetect=n=-60dB:d=2.5[v]'];
  const maps = ['-map', '[v]'];
  if (info.hasAudio) {
    parts.push('[0:a]silencedetect=noise=-45dB:d=0.6,ebur128=peak=true:framelog=verbose[a]');
    maps.push('-map', '[a]');
  }
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-i', file, '-filter_complex', parts.join(';'), ...maps, '-f', 'null', '-']);
  if (r.code !== 0) throw new Error(`ffmpeg could not read the video: ${r.stderr.split('\n').slice(-3).join(' ')}`);
  const black = parseBlack(r.stderr);
  const freezes = parseFreeze(r.stderr, total);
  const silences = info.hasAudio ? parseSilence(r.stderr, total) : [];
  const loud = info.hasAudio ? parseLoudness(r.stderr) : { lufs: null, true_peak: null };

  // length and size
  if (total > 180) hard.push({ check: 'length', message: `It is ${clock(total)} long. Shorts can be up to 3 minutes.` });
  else if (total > 60) note.push({ check: 'length', message: `It is ${clock(total)} long. That is fine for Shorts (up to 3 minutes), but rankings usually keep more viewers under a minute.` });
  // the maximum for a ranking (32 s, 35 s on Oops Diary); a few hundredths over is rounding in the file
  const maxS = rankingMaxSeconds(project);
  if (project?.ranking && total > maxS + 0.05) hard.push({ check: 'length', message: `It is ${total.toFixed(1)} s long. A ranking is ${maxS} s at most.` });
  if (info.width !== 1080 || info.height !== 1920) warn.push({ check: 'size', message: `The video is ${info.width} x ${info.height}, not 1080 x 1920.` });
  if (info.fps && info.fps < 24) warn.push({ check: 'size', message: `It plays at ${Math.round(info.fps)} frames a second; 30 looks smoother.` });

  // picture
  for (const b of black) hard.push({ check: 'black', message: `${b.dur.toFixed(1)} s of black picture at ${clock(b.start)}.`, at: b.start });
  for (const f of freezes) {
    const p = { check: 'still', message: `The picture holds still for ${f.dur.toFixed(1)} s at ${clock(f.start)}.${f.dur <= 6 ? ' Fine if it is a planned pause.' : ''}`, at: f.start };
    (f.dur > 6 ? warn : note).push(p);
  }

  // sound
  if (!info.hasAudio) hard.push({ check: 'sound', message: 'The video has no sound at all.' });
  for (const s of silences) {
    const p = { check: 'silence', message: `${s.dur.toFixed(1)} s of silence at ${clock(s.start)}.`, at: s.start };
    (s.dur >= 2 ? hard : warn).push(p);
  }
  if (loud.lufs != null && Number.isFinite(loud.lufs)) {
    if (loud.lufs > -10) warn.push({ check: 'loudness', message: `It is loud (${loud.lufs.toFixed(1)} LUFS). YouTube turns Shorts down to about -14, so the loudest parts get squashed.` });
    else if (loud.lufs < -18) warn.push({ check: 'loudness', message: `It is quiet (${loud.lufs.toFixed(1)} LUFS). About -14 LUFS sounds right on phones.` });
    else note.push({ check: 'loudness', message: `Loudness ${loud.lufs.toFixed(1)} LUFS (about -14 is the aim).` });
  }
  if (loud.true_peak != null && Number.isFinite(loud.true_peak) && loud.true_peak > -1) warn.push({ check: 'loudness', message: `The loudest moment peaks at ${loud.true_peak.toFixed(1)} dB. Keep it under -1 dB so it does not crackle on phones.` });

  // reaction names as he sees them (the reaction library, read only)
  const rxLib = project ? readJson(path.join(cfg.reactionLibrary, 'reactions.json'), { items: [] }) : null;
  const names = new Map((rxLib?.items || []).filter((r) => r?.name).map((r) => [String(r.id), String(r.name)]));

  // other people's marks in the picture (ours left out). With a project, each clip is checked on its own stretch
  // of the export (a mark on one clip of five is on screen for a fifth of the reel, too little for a check over the
  // whole), and each reaction in its own file at full size (small on screen, and it never had a library check).
  // In a reaction only plain marks count (strict): its words and pictures are the joke, and he cannot clear one.
  let markResult = null;
  if (marks) {
    const own = ownMark(layout, project);
    const base = { ignore: own.boxes, ignoreText: own.names, logos: false };
    // our own words, and reactions over the picture (checked below in their own files), are not the clip's
    const leave = project ? ownTextSpans(project, layout, total) : [];
    const W = project?.width || 1080;
    const H = project?.height || 1920;
    for (const it of (project && overlayTrack(project)?.items) || []) {
      if (it.type !== 'reaction') continue;
      // one with no box of its own is drawn where the export puts it (server/editor/export.js): the default box
      const b = it.box || defaultBox(layout, it.mw || 16, it.mh || 9, undefined, project);
      leave.push({ box: [(b.x - 6) / W, (b.y - 6) / H, (b.w + 12) / W, (b.h + 12) / H], from: it.start, to: end(it) });
    }
    const spans = project ? clipSpans(project, total) : [];
    const said = spans.length ? ownerSaidNone() : () => false;
    const items = [];
    const captions = [];
    for (const s of spans.length ? spans : [null]) {
      const m = await checkVideoForMarks(file, { ...base, own: leave, ...(s ? { from: s.from, len: s.to - s.from, count: Math.min(16, Math.max(8, Math.round((s.to - s.from) / 2))) } : {}) });
      captions.push(...m.captions);
      const cleared = s && said(s); // he said in the clip library that this clip has no watermark: his answer wins
      for (const it of m.items) {
        items.push(cleared ? { ...it, owner_said_none: true } : it);
        const w = it.seen?.[0] != null ? ` from ${clock(it.seen[0])} to ${clock(it.seen[1])}` : '';
        if (cleared) note.push({ check: 'marks', message: `The check saw ${describeMarks([it])}${w}, on a clip you said has no watermark.`, at: it.seen?.[0] ?? null });
        else if (it.sure) hard.push({ check: 'marks', message: `Another creator's mark (${it.text}) at the ${it.where}${w}.`, at: it.seen?.[0] ?? null });
        else warn.push({ check: 'marks', message: `Something that may be a mark: ${describeMarks([it])}${w}. Have a look.`, at: it.seen?.[0] ?? null });
      }
    }
    for (const r of project ? reactionSpans(project, total) : []) {
      const name = names.get(String(r.item.reaction)) || r.item.reaction || 'reaction';
      let m;
      try {
        m = await checkVideoForMarks(resolveSrc(r.item.src), { from: r.from, len: r.len, count: 8, strict: true });
      } catch (err) {
        note.push({ check: 'marks', message: `Could not check the reaction ${name} at ${clock(r.start)} for marks: ${err.message}`, at: r2(r.start) });
        continue;
      }
      for (const it of m.items) {
        const seen = it.seen?.[0] != null ? it.seen.map((t) => r2(r.start + t - r.from)) : [r2(r.start), r2(r.start)];
        items.push({ ...it, seen, reaction: name });
        if (it.sure) hard.push({ check: 'marks', message: `The reaction ${name} at ${clock(seen[0])} carries another creator's mark (${it.text}, ${it.where}).`, at: seen[0] });
        else warn.push({ check: 'marks', message: `The reaction ${name} at ${clock(seen[0])} may carry a mark: ${describeMarks([it])}. Have a look.`, at: seen[0] });
      }
    }
    const open = items.filter((it) => !it.owner_said_none);
    markResult = { status: open.some((i) => i.sure) ? 'found' : open.length ? 'unsure' : 'none', items, captions };
  }

  // placement against YouTube's buttons and title
  if (project) warn.push(...zoneProblems(project, layout, names));

  const report = {
    ok: hard.length === 0,
    hard_fails: hard,
    warnings: warn,
    info: note,
    measures: { seconds: r2(total), width: info.width, height: info.height, fps: info.fps ? r2(info.fps) : null, lufs: loud.lufs != null && Number.isFinite(loud.lufs) ? r2(loud.lufs) : loud.lufs, true_peak: loud.true_peak != null && Number.isFinite(loud.true_peak) ? r2(loud.true_peak) : loud.true_peak, black, silences, freezes },
    marks: markResult && { status: markResult.status, items: markResult.items, captions: markResult.captions },
    file,
    project: project?.id || null,
    checked_at: new Date().toISOString(),
  };
  if (save) writeJson(`${file}.check.json`, report);
  return report;
}

/** The newest export of a project: exports/<id>_<stamp>.mp4, or null. */
export function latestExport(projectId) {
  if (!fs.existsSync(cfg.exportsDir)) return null;
  const files = fs
    .readdirSync(cfg.exportsDir)
    .filter((f) => f.startsWith(`${projectId}_`) && /\.(mp4|mov)$/i.test(f))
    .map((f) => path.join(cfg.exportsDir, f))
    .filter((f) => {
      // "dog_fails_2_..." is not an export of "dog_fails": the part after the id must be the time stamp
      const rest = path.basename(f).slice(projectId.length + 1);
      return /^\d{8}_\d{6}\.(mp4|mov)$/i.test(rest);
    });
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] || null;
}

/** Plain lines for a person reading the report in a terminal. */
export function reportText(rep) {
  const lines = [];
  lines.push(rep.ok ? 'OK: nothing that must be fixed.' : `${rep.hard_fails.length} thing(s) to fix before posting:`);
  for (const p of rep.hard_fails) lines.push(`  FIX   ${p.message}`);
  for (const p of rep.warnings) lines.push(`  CHECK ${p.message}`);
  for (const p of rep.info) lines.push(`  NOTE  ${p.message}`);
  const m = rep.measures;
  lines.push(`  ${m.width} x ${m.height}, ${m.fps} fps, ${clock(m.seconds)} long, loudness ${m.lufs ?? 'n/a'} LUFS, peak ${m.true_peak ?? 'n/a'} dB`);
  return lines.join('\n');
}
