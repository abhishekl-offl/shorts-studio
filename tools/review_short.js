// Get a finished Short ready for Claude's retention review (will people keep watching?): frame sheets of the first
// two seconds, every half second, the key moments and the loop, and the measured facts, in projects/<id>/review/.
// Claude then looks at the sheets and writes review.json there; the editor shows it (showReview in web/editor/main.js).
//
//   node tools/review_short.js <project id> [video.mp4]     (default: the project's newest export)
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../server/lib/config.js';
import { ffmpeg, probe } from '../server/lib/ff.js';
import { readJson, writeJson } from '../server/lib/store.js';
import { checkVideo, latestExport } from '../server/qc/check.js';
import { captionWords, dur, end, layoutFor, normalizeProject, rankEntries, videoTrack } from '../web/editor/model.js';
import { plainText } from '../web/editor/overlays.js';

const [id, given] = process.argv.slice(2);
if (!id) {
  console.error('Usage: node tools/review_short.js <project id> [video.mp4]');
  process.exit(1);
}
const project = normalizeProject(readJson(path.join(cfg.projectsDir, id, 'project.json'), null) || {});
if (!project.tracks) {
  console.error(`No project ${id}`);
  process.exit(1);
}
const file = given ? path.resolve(given) : latestExport(id);
if (!file || !fs.existsSync(file)) {
  console.error('No export found. Export the project first (node cli.js export <id> --check for a test render).');
  process.exit(1);
}
const outDir = path.join(cfg.projectsDir, id, 'review');
fs.mkdirSync(outDir, { recursive: true });
const info = await probe(file);
const total = info.duration;

/** A contact sheet: one row of frames at the given times, each labelled with its time. */
async function sheet(name, times, height = 480) {
  const parts = [];
  for (const [k, t] of times.entries()) {
    const f = path.join(outDir, `_${name}_${k}.jpg`);
    // a seek right at the end can land after the last frame: step back a little until a frame comes out
    for (const back of [0, 0.08, 0.2, 0.4]) {
      const at = Math.max(0, Math.min(total - 0.04, t) - back);
      try {
        await ffmpeg(['-ss', at.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=-2:${height},drawtext=text='${t.toFixed(2)}s':x=8:y=8:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.6`, f]);
        break;
      } catch {
        /* try a little earlier */
      }
    }
    if (fs.existsSync(f)) parts.push(f);
  }
  const out = path.join(outDir, `${name}.jpg`);
  if (parts.length === 1) {
    fs.renameSync(parts[0], out); // xstack needs at least two pictures
    return out;
  }
  const cols = Math.min(parts.length, 11);
  const rows = Math.ceil(parts.length / cols);
  const inputs = parts.flatMap((p) => ['-i', p]);
  const pad = Array.from({ length: rows * cols - parts.length }, (_, i) => `color=c=black:s=${Math.round((height * 9) / 16) & ~1}x${height}:d=1[pad${i}]`);
  const labels = [...parts.map((_, i) => `[${i}:v]`), ...pad.map((_, i) => `[pad${i}]`)];
  const filter = [...pad, `${labels.join('')}xstack=inputs=${rows * cols}:layout=${Array.from({ length: rows * cols }, (_, i) => `${(i % cols) ? Array.from({ length: i % cols }, () => 'w0').join('+') : '0'}_${Math.floor(i / cols) ? Array.from({ length: Math.floor(i / cols) }, () => 'h0').join('+') : '0'}`).join('|')}[o]`].join(';');
  await ffmpeg([...inputs, '-filter_complex', filter, '-map', '[o]', '-frames:v', '1', '-q:v', '3', out]);
  for (const p of parts) fs.unlinkSync(p);
  return out;
}

// the moments to look at
const first2 = Array.from({ length: 21 }, (_, i) => i * 0.1);
const every = [];
for (let t = 2; t < total; t += 0.5) every.push(Math.round(t * 100) / 100);
const events = [];
for (const t of project.tracks) {
  for (const it of t.items) {
    if (it.type === 'reaction') events.push({ t: it.start, what: `reaction ${it.reaction} (${it.place})` });
    if (it.type === 'arrow') events.push({ t: it.start, what: 'arrow appears' });
    if (it.type === 'text') events.push({ t: it.start, what: `text: ${plainText(it.text)}` });
    if (it.type === 'audio' && t.role === 'sfx') events.push({ t: it.start, what: `sound ${it.sound || it.src}` });
  }
}
// a ranking's list labels appear at their clip's start, or label_at seconds into it (after the payoff)
const labelAt = new Map(videoTrack(project).items.map((x) => [x.id, x.label_at || 0]));
const entries = project.ranking ? rankEntries(project).map((e) => ({ ...e, label_shown_at: Math.round((e.start + labelAt.get(e.id)) * 1000) / 1000 })) : [];
for (const e of entries) if (e.label) events.push({ t: e.label_shown_at, what: `rank label: ${e.n}. ${plainText(e.label)}` });
events.sort((a, b) => a.t - b.t);
const keyTimes = [...new Set(events.map((e) => Math.round((e.t + 0.15) * 100) / 100))].filter((t) => t < total);
const loop = [total - 0.1, total - 0.067, total - 0.034, 0];

const sheets = {
  first_two_seconds: await sheet('first_two_seconds', first2, 360),
  every_half_second: await sheet('every_half_second', every, 360),
  key_moments: keyTimes.length ? await sheet('key_moments', keyTimes.slice(0, 33), 360) : null,
  loop: await sheet('loop', loop, 480),
};

// measured facts
const check = await checkVideo(file, { project, save: true });
const text = project.tracks.filter((t) => t.type === 'text').flatMap((t) => t.items);
const voice = captionWords(project).map((w) => w.w).join(' ');
const rankItems = text.filter((x) => x.style === 'rank').map((x) => ({ text: x.text, start: x.start, end: end(x) }));
const changes = events.map((e) => e.t).concat(videoTrack(project).items.map((x) => x.start));
// what changes on screen, without sounds (visual events are counted apart)
const seen = events.filter((e) => !e.what.startsWith('sound ')).map((e) => e.t).concat(videoTrack(project).items.map((x) => x.start));
const per10 = [];
for (let s = 0; s < total; s += 10) per10.push({ from: s, to: Math.min(total, s + 10), events: changes.filter((t) => t >= s && t < s + 10).length, visual_events: seen.filter((t) => t >= s && t < s + 10).length });
// the sizes our own words are drawn at (data/layout.json for this format)
const lay = layoutFor(readJson(path.join(cfg.dataDir, 'layout.json'), {}), project);
const sizes = { title_px: lay.title?.size, rank_list_number_px: lay.rank_list?.size, rank_list_label_px: lay.rank_list?.label_size, label_px: lay.label?.size, mark_height_px: lay.watermark?.h, mark_name_px: lay.watermark?.h ? Math.round(lay.watermark.h * 0.56) : null };
const facts = {
  project: id,
  channel: project.channel,
  format: project.format,
  file: path.basename(file),
  length_s: Math.round(total * 100) / 100,
  width: info.width,
  height: info.height,
  fps: info.fps,
  loudness: check.measures,
  hard_fails: check.hard_fails,
  warnings: check.warnings,
  marks: check.marks,
  clips: videoTrack(project).items.map((x) => ({ type: x.type, start: x.start, length: Math.round(dur(x) * 100) / 100, label: x.label || x.reaction || x.text || '' })),
  text_items: text.map((x) => ({ text: x.text, style: x.style, start: x.start, end: end(x), size: x.size || null })),
  rank_numbers: rankItems,
  ranking: project.ranking ? { title: plainText(project.ranking.title), style: project.ranking.style || lay.rank_style || 'big', count: project.ranking.count || 'down', entries } : null,
  text_sizes: sizes,
  reactions: project.tracks.flatMap((t) => t.items.filter((x) => x.type === 'reaction').map((x) => ({ reaction: x.reaction, place: x.place, start: x.start, length: x.dur, sound: x.sound }))),
  arrows: project.tracks.flatMap((t) => t.items.filter((x) => x.type === 'arrow').map((x) => ({ start: x.start, length: x.dur, positions: (x.keys || []).length }))),
  transcript: voice || null,
  events_per_10s: per10,
  events,
};
writeJson(path.join(outDir, 'facts.json'), facts);
console.log(`Review material for ${id} in ${path.relative(process.cwd(), outDir)}:`);
for (const [k, v] of Object.entries(sheets)) if (v) console.log(`  ${k}: ${path.relative(process.cwd(), v)}`);
console.log(`  facts.json (${check.hard_fails.length} must-fix, ${check.warnings.length} to look at)`);
console.log('Now look at the sheets and write review.json in the same folder (its fields: showReview in web/editor/main.js).');
