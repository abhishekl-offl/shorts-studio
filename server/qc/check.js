// Checks on a finished Short: black picture, gaps with no sound, long still pictures, loudness, length and size,
// other people's marks in the picture, and words or graphics placed where YouTube's own buttons and title cover
// the frame. The measured part runs ffmpeg once over the whole video.
//
// Report: {ok, hard_fails, warnings, info, measures: {lufs, true_peak, seconds, width, height, fps, black, silences,
// freezes}, marks, file, project, checked_at}. Each problem is {check, message, at?}: plain words for the owner.
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../lib/config.js';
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

/** A rough box [x, y, w, h] in pixels for words on screen, centred on (x, y) as the editor draws them. */
export function textBox(item, layout) {
  const style = layout[STYLE_OF[item.style] || 'label'] || layout.label || {};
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

/** Everything we place on the frame, with a name, a time and a box: [{what, name, at, box}]. */
export function placedBoxes(project, layout) {
  const out = [];
  for (const t of project?.tracks || []) {
    if (t.muted) continue;
    for (const it of t.items || []) {
      if (t.type === 'text' && it.text) out.push({ what: 'Text', name: `"${String(it.text).replace(/\s+/g, ' ').slice(0, 40)}"`, at: it.start, box: textBox(it, layout) });
      else if (t.type === 'overlay' && it.box) out.push({ what: 'Reaction', name: it.name || it.reaction || '', at: it.start, box: [it.box.x, it.box.y, it.box.w, it.box.h] });
      else if (t.type === 'graphics' && Array.isArray(it.keys)) {
        const size = Number(it.size || layout.arrow?.length || 240);
        for (const k of it.keys) out.push({ what: 'Arrow', name: '', at: (it.start || 0) + (k.t || 0), box: [k.x - size / 2, k.y - size / 2, size, size] });
      }
    }
  }
  if (project?.captions?.style === 'diary') out.push({ what: 'Diary page', name: '', at: 0, box: [50, 1250, 880, 196] });
  return out;
}

/** Placed things that go under YouTube's buttons or title: [{check, message, at}] (one per thing and zone). */
export function zoneProblems(project, layout) {
  const zones = layout.ui_zones || [];
  const seen = new Set();
  const out = [];
  for (const p of placedBoxes(project, layout)) {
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

/** Our channel names and where our mark sits (boxes as fractions), so the mark check leaves them out. */
export function ownMark(layout, project) {
  const channels = readJson(path.join(cfg.dataDir, 'channels.json'), null);
  const names = new Set(Object.values(CHANNEL_NAMES));
  for (const c of Object.values(channels?.channels || channels || {})) if (c && typeof c === 'object' && c.name) names.add(String(c.name));
  if (project?.channel && channels?.[project.channel]?.name) names.add(String(channels[project.channel].name));
  for (const n of [...names]) names.add(n.replace(/\s+TV$/i, ''));
  const W = layout.frame?.w || 1080;
  const H = layout.frame?.h || 1920;
  const m = layout.watermark || {};
  const h = Number(m.h || 64);
  const w = h * 8; // the logo and the channel name beside it
  const x = m.corner?.includes('right') ? W - (m.x || 48) - w : Number(m.x || 48);
  const y = Number(m.y || 180);
  return { names: [...names], boxes: [[x / W, y / H, w / W, (h * 1.4) / H].map((v) => Math.max(0, Math.min(1, v)))] };
}

// ---------------------------------------------------------------- the check

/**
 * Check a finished video. project (optional) adds the placement checks and tells which channel's mark is ours.
 * save: write the report beside the video as <video>.check.json.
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

  // other people's marks in the picture (ours left out)
  let markResult = null;
  if (marks) {
    const own = ownMark(layout, project);
    const texts = [...own.names];
    for (const t of project?.tracks || []) if (t.type === 'text') for (const it of t.items || []) if (it.text) texts.push(String(it.text));
    markResult = await checkVideoForMarks(file, { ignore: own.boxes, ignoreText: texts, logos: false });
    for (const it of markResult.items) {
      const when = it.seen && it.seen[0] != null ? ` from ${clock(it.seen[0])} to ${clock(it.seen[1])}` : '';
      if (it.sure) hard.push({ check: 'marks', message: `Another creator's mark (${it.text}) at the ${it.where}${when}.`, at: it.seen?.[0] ?? null });
      else warn.push({ check: 'marks', message: `Something that may be a mark: ${describeMarks([it])}${when}. Have a look.`, at: it.seen?.[0] ?? null });
    }
  }

  // placement against YouTube's buttons and title
  if (project) warn.push(...zoneProblems(project, layout));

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
