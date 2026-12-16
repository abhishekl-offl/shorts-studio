// Build a first cut of a ranking Short from a short plan file: the clips in order, where each one starts and ends,
// a hold (freeze, with an optional push-in) on its key moment, the sounds the plan names or the best match by tags and score,
// a teaser label, our own line after the payoff, an optional arrow and reaction cutaway, the default music, one short
// opening voice line over the first clip (or an intro with a riser) and a whoosh on each cut between entries.
// Times in the plan are seconds in each source clip.
//
//   node tools/build_from_plan.js projects/<id>/plan.json      (replaces an earlier cut of the same project)
//
// Plan: { id, name, format: "ranking", channel: "unreal", title,
//   numbers?: [1, 2, 3, 6, 4] | false  (the list's numbers top to bottom, filled from the bottom row up in play order;
//                                      left out, LIST_NUMBERS in web/editor/model.js; false: a countdown)
//   entries: [{ clip, in, out, label, line: { text, at, dur? }, muted?, top?: true (keep the top of a tall clip),
//     freeze?: { at, dur, push?: { center: [x, y], zoom } },
//     sounds?: [{ file? | when: [...], at, gain_db?, len? (seconds to play, faded out), moment, by?: "owner" }],
//     cutaway?: { when: [...], dur, moment } }],
//   arrow?: { entry, from, to, x, y, angle },
//   opener?: { voice, at?, gain_db? }  (instead of an intro, one short voice line such as
//                                      "proj:<id>/voice/opener.wav" over the first clip; `at` is seconds after that
//                                      clip starts in the Short, not a time in the source clip (0.1 by default))
//   intro?: { entry, at, blur?, voice? }  (a clip of this Short, fully blurred, under the voice line and the riser;
//                                           the first clip starts as the riser ends. Not with opener)
//   transition?: false }   (no whoosh on the cuts; left out, the sound library must have whoosh-wind.mp3)
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../server/lib/config.js';
import { probe } from '../server/lib/ff.js';
import { readJson, writeJson } from '../server/lib/store.js';
import { createProject, projectDir, saveProject } from '../server/editor/projects.js';
import { loadReactions, warmReactionLeads } from '../server/editor/reactions.js';
import { peaks } from '../server/editor/peaks.js';
import { loadCuts, loadSounds, warmLeads } from '../server/editor/sounds.js';
import { trackArrow } from '../server/editor/track.js';
import * as M from '../web/editor/model.js';
import { pickPairSound, pickReactions, rankAlternatives } from '../web/editor/rank.js';

const planFile = process.argv[2];
if (!planFile) {
  console.error('Usage: node tools/build_from_plan.js projects/<id>/plan.json');
  process.exit(1);
}
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
if (plan.intro && plan.opener) throw new Error('The plan has both "intro" and "opener": keep one.');
const ID = plan.id;
const dir = projectDir(ID);
for (const f of ['project.json', 'baseline.json']) if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(dir, `${f}.old`));

const layout = readJson(path.join(cfg.dataDir, 'layout.json'), {});
await warmReactionLeads();
const reactions = loadReactions().items;
await warmLeads();
const sounds = loadSounds().sounds;
const cuts = loadCuts();
const r3 = (v) => Math.round(v * 1000) / 1000;
const tagsIn = (s, when) => (s.when || []).filter((t) => when.some((w) => w.toLowerCase() === t.toLowerCase()));

const p = await createProject({ id: ID, name: plan.name || ID, format: plan.format || 'ranking', channel: plan.channel || 'unreal', clips: plan.entries.map((e) => e.clip) });
M.normalizeProject(p);
const created = M.videoTrack(p).items.slice();
const video = M.videoTrack(p).items;
video.length = 0;
const text = p.tracks.find((t) => t.id === 'text').items;
const sfx = p.tracks.find((t) => t.id === 'sfx').items;
const music = p.tracks.find((t) => t.id === 'music').items;
const area = M.clipArea(layout, p);

// ---- the intro: a clip of this Short, fully blurred, under the voice line and the riser ----
const entries = [];
let at = 0;
let intro = null;
if (plan.intro) {
  const voice = plan.intro.voice ? await probe(resolveSrc(plan.intro.voice)) : null;
  const riser = chooseSound('sfx', ['Build-up', 'Transition'], 'The riser under the intro, ending as the first clip starts');
  // where the riser really ends: a file can run on in silence after its build-up
  const env = await peaks(path.join(cfg.sfxLibrary, 'sounds', riser.best.file));
  const lastLoud = env.peaks.findLastIndex((v) => v >= 0.03);
  const riserLen = lastLoud >= 0 ? r3(Math.min(riser.best.seconds, (lastLoud + 1) / env.per_second)) : riser.best.seconds;
  const dur = r3(Math.max(riserLen, (voice?.duration || 0) + 0.25, plan.intro.dur || 0));
  const base = created[plan.intro.entry];
  video.push({ id: 'intro', type: 'clip', src: base.src, in: plan.intro.at, out: r3(plan.intro.at + dur), start: 0, gain_db: 0, muted: true, entry: false, blur: plan.intro.blur ?? 40, label: 'Intro (blurred)', ...(base.fit ? { fit: base.fit } : {}) });
  at = dur;
  intro = { dur, voice, riser, riserLen };
}

// ---- the picture: each entry cut to its moment, with a hold on the key frame ----
for (const [i, e] of plan.entries.entries()) {
  const base = created[i];
  const info = await probe(resolveSrc(base.src));
  const fz = e.freeze;
  const contain = M.fitMode(base, info, area) === 'contain';
  // the part of the source shown: the whole cover crop, or its top when the action is at the top of a tall clip
  const full = M.coverRect(info.width, info.height, area.w, area.h);
  const frame = e.top && !contain ? [full[0], 0, full[2], full[3]] : full;
  const still = e.top && !contain ? { from: frame.map(r3), to: frame.map(r3) } : null;
  const part = (a, b, extra) => {
    const it = { ...base, in: a, out: b, start: r3(at), gain_db: 0, ...(e.muted ? { muted: true } : {}), ...(still ? { view: still } : {}), ...extra };
    at += b - a;
    video.push(it);
    return it;
  };
  const item = part(e.in, fz ? fz.at : e.out, { rank_label: e.label, label_at: e.label_at ?? 0.1 });
  const parts = [item];
  let push = null;
  if (fz) {
    if (fz.push && !contain) {
      const w = frame[2] * fz.push.zoom;
      const h = frame[3] * fz.push.zoom;
      const x = Math.max(0, Math.min(info.width - w, fz.push.center[0] - w / 2));
      const y = Math.max(0, Math.min(info.height - h, fz.push.center[1] - h / 2));
      push = { from: frame.map(r3), to: [x, y, w, h].map(r3) };
    }
    const hold = { id: `${base.id}_hold`, type: 'freeze', src: base.src, at: fz.at, dur: fz.dur, start: r3(at), ...(base.fit ? { fit: base.fit } : {}), ...(push ? { view: push } : still ? { view: still } : {}) };
    video.push(hold);
    parts.push(hold);
    at += fz.dur;
    // after a push-in the clip eases back out from the same framing, so the picture does not snap
    if (e.out > fz.at + 0.05) parts.push(part(fz.at, e.out, { id: `${base.id}b`, entry: false, label: `${base.label} (after the hold)`, ...(push ? { view: { from: push.to, to: push.from } } : {}) }));
  }
  // times are read live: a cutaway put into the clip sequence moves every entry after it
  const x = { e, item, parts };
  Object.defineProperties(x, { start: { get: () => item.start }, end: { get: () => M.end(parts[parts.length - 1]) } });
  // a time at the hold's own frame lands on the hold's start (a sound on the frozen moment); later times come after it
  x.reel = (src) => r3(item.start + (src - e.in) + (fz && src > fz.at + 1e-6 ? fz.dur : 0));
  entries.push(x);
}

// ---- a reaction cutaway right after an entry's payoff, picked by the reaction library's rules ----
// (before words and sounds, because it moves the entries after it)
const cutaways = [];
for (const x of entries) {
  const c = x.e.cutaway;
  if (!c) continue;
  const [best, ...rest] = pickReactions({ reactions, when: c.when, place: 'after' });
  if (!best) {
    console.log(`no reaction fits ${c.when.join(', ')}`);
    continue;
  }
  const isClip = best.kind === 'clip';
  const hasAudio = isClip && best.has_sound !== 'mute';
  const it = {
    id: M.newId('r'), type: 'reaction', reaction: best.id, kind: best.kind, src: best.src, ...(best.alpha ? { alpha: best.alpha } : {}), still: best.still,
    mw: best.width || 1920, mh: best.height || 1080, ...(isClip ? { media_dur: best.seconds, media_has_audio: hasAudio } : {}),
    start: r3(x.end - 0.01), in: 0, dur: r3(c.dur ?? (isClip ? Math.min(best.seconds, 1.5) : 0.8)), place: 'over',
    sound: isClip && hasAudio && (best.audio === 'keep' || (best.audio === 'either' && best.has_sound === 'sound')), gain_db: -3,
    slot: { when: c.when, moment: c.moment || 'Reaction after the payoff', alts: rest.slice(0, 4).map((r) => ({ reaction: r.id, why: `Shares ${tagsIn(r, c.when).join(', ')}` })), picked_by: 'claude' },
  };
  M.overlayTrack(p).items.push(it);
  M.switchPlace(p, it.id, 'after', { linked: false });
  cutaways.push({ it, best, when: c.when });
  console.log(`cutaway after ${x.e.label}: ${best.id} ${best.name}`);
}

// ---- words: the title, teaser labels (in the list), our own line after each payoff ----
// the list 1, 2, 3, 6, 4 unless the plan names its own numbers, or says false for a countdown
p.ranking = { title: plan.title, style: 'list', count: 'down', ...(plan.numbers === false ? {} : { numbers: [...(Array.isArray(plan.numbers) ? plan.numbers : M.LIST_NUMBERS)] }) };
const rl = { y0: 790, gap: 125, size: 72, ...(layout.rank_list || {}) };
const rows = Math.max(1, M.rankRows(p).length); // the list has a row per number, also the one never reached
const lineY = Math.min(1430, Math.round(rl.y0 + (rows - 1) * rl.gap + rl.size * 0.65 + 30 + 40)); // just under the list
for (const [i, x] of entries.entries()) {
  if (!x.e.line) continue;
  const from = x.reel(x.e.line.at);
  text.push({ id: `t_line${i + 1}`, type: 'text', start: from, dur: r3(x.e.line.dur ?? Math.max(1.5, x.end - from)), text: x.e.line.text, style: 'label', y: lineY });
}

// ---- sound ----
function chooseSound(kind, when, moment, by = 'claude') {
  const ranked = rankAlternatives({ sounds, kind, slot: { when, alts: [] }, current: null }).filter((x) => x.tier === 'fits');
  const fitting = ranked.map((x) => sounds.find((s) => s.file === x.file)).filter((s) => tagsIn(s, when).length >= Math.min(2, when.length, (s.when || []).length));
  if (!fitting.length) throw new Error(`No ${kind} fits ${when.join(', ')}`);
  const [best, ...rest] = fitting;
  return { best, slot: { when, moment, alts: rest.slice(0, 4).map((s) => ({ sound: s.file, why: `Shares ${tagsIn(s, when).join(', ')}` })), picked_by: by } };
}
/** A sound the plan names: its own tags describe the moment, and the runners-up are the sounds that share them. */
function namedSound(file, moment, by = 'owner') {
  const s = sounds.find((x) => x.file === file || x.name?.toLowerCase() === String(file).toLowerCase());
  if (!s) throw new Error(`No sound called ${file} in the library`);
  const when = s.when || [];
  const alts = rankAlternatives({ sounds, kind: s.kind, slot: { when, alts: [] }, current: s.file }).filter((x) => x.tier === 'fits').slice(0, 4);
  return { best: s, slot: { when, moment, alts: alts.map((x) => ({ sound: x.file, why: `Shares ${tagsIn(sounds.find((y) => y.file === x.file), when).join(', ')}` })), picked_by: by } };
}
function soundItem(s, { start, gain_db, slot, ...more }) {
  const cut = cuts[s.file];
  const lead = s.lead && s.lead < s.seconds - 0.1 ? s.lead : 0; // an effect's attack on the moment; music skips a fade-in
  return { id: M.newId('a'), type: 'audio', sound: s.file, src: `sfx:${s.file}`, srcDur: s.seconds, start: r3(start), in: cut ? cut.in : lead, out: cut ? cut.out : s.seconds, ...(cut ? { max_out: cut.out } : {}), gain_db: s.level_db ?? gain_db, slot, ...more };
}
{
  // music: the one the plan names, else the track tagged as default, from where it really plays, clean end for the loop
  const pick = plan.music?.file ? namedSound(plan.music.file, 'Music under the whole Short', 'owner') : chooseSound('music', plan.music?.when || ['Default background music', 'Default track', 'Slow background music'], 'The default track under the whole Short');
  // it comes in with the first clip when there is an intro (the voice and the riser carry the intro), and plays again
  // from its start, with a short crossfade, when the track is shorter than the Short
  const total = M.totalDuration(p);
  const fade = 0.3;
  for (let start = intro ? intro.dur : 0, n = 0; start < total - 0.5; n++) {
    const it = soundItem(pick.best, { start: r3(start), gain_db: plan.music?.gain_db ?? -15, slot: pick.slot, fade_out: fade, ...(n ? { fade_in: fade } : {}) });
    music.push(it);
    start += it.out - it.in - fade;
  }
  Object.assign(music[music.length - 1], { fit_video: true, fade_out: 0.06 }); // the last one ends with the Short, clean for the loop
}
if (intro) {
  if (plan.intro.voice) p.tracks.find((t) => t.id === 'voice').items.push({ id: 'v_intro', type: 'audio', src: plan.intro.voice, start: 0.12, in: 0, out: r3(intro.voice.duration), gain_db: 0, slot: { when: [], moment: 'The intro line in the narration voice', alts: [], picked_by: 'owner' } });
  // the whole riser, its last sound landing as the first clip starts
  sfx.push({ ...soundItem(intro.riser.best, { start: r3(Math.max(0, intro.dur - intro.riserLen)), gain_db: -8, slot: intro.riser.slot, fade_out: 0.03 }), in: 0, out: intro.riserLen });
}
if (plan.opener) {
  // no intro: one short voice line over the start of the first clip, no blur, no riser
  const voice = await probe(resolveSrc(plan.opener.voice));
  const lead = plan.opener.at ?? 0.1;
  const first = entries[0];
  p.tracks.find((t) => t.id === 'voice').items.push({ id: 'v_opener', type: 'audio', src: plan.opener.voice, start: r3(first.start + lead), in: 0, out: r3(voice.duration), gain_db: plan.opener.gain_db ?? 0, slot: { when: [], moment: 'The opening line in the narration voice, over the first clip', alts: [], picked_by: 'owner' } });
  // it must stay short, never running through the first clip
  if (voice.duration > 2.5) console.log(`WARNING: the opening line is ${voice.duration.toFixed(2)} s long; keep it under 2.5 s.`);
  if (lead + voice.duration > 0.6 * (first.end - first.start)) console.log(`WARNING: the opening line runs to ${(lead + voice.duration).toFixed(2)} s, past 60% of the first clip (${(first.end - first.start).toFixed(2)} s).`);
}
if (plan.transition !== false) {
  // between entries: the library Whoosh starting on the cut, at -6 dB. The riser is only for the intro, never between entries.
  const { best, slot } = namedSound('whoosh-wind.mp3', 'Whoosh on the cut into the next entry');
  for (const x of entries.slice(1)) sfx.push(soundItem(best, { start: x.start, gain_db: -6, slot, anchor: 'cut' }));
}
for (const x of entries) {
  for (const s of x.e.sounds || []) {
    const pick = s.file ? namedSound(s.file, s.moment, s.by || 'owner') : chooseSound('sfx', s.when, s.moment, s.by || 'claude');
    const item = soundItem(pick.best, { start: x.reel(s.at), gain_db: s.gain_db ?? -6, slot: pick.slot, fade_out: s.fade_out ?? (s.len ? 0.3 : 0.15) });
    if (s.len) item.out = r3(Math.min(item.out, item.in + s.len)); // shorter, so it does not run into the next moment
    sfx.push(item);
  }
}

// a picture, or a cutaway clip with its sound off, gets a paired sound by the same tag rule
for (const { it, best, when } of cutaways) {
  if (it.sound) continue;
  const s = pickPairSound({ sounds, when, reactionWhen: best.when });
  if (!s) continue;
  const item = soundItem(s, { start: it.start, gain_db: -8, slot: { when, moment: `The sound for ${best.name}`, alts: [], picked_by: 'claude' }, pair_of: it.id, fade_out: 0.15 });
  sfx.push(item);
  it.pair = item.id;
}

// a sound still playing when the Short ends fades out on the last frame instead of being cut off (a click)
{
  const total = M.totalDuration(p);
  for (const it of sfx) {
    const over = r3(it.start + (it.out - it.in) - total);
    if (over > 0.01) Object.assign(it, { out: r3(it.out - over), fade_out: Math.max(it.fade_out || 0, 0.25) });
  }
}

// ---- the arrow: on the person just before the moment, following them ----
saveProject(ID, p);
if (plan.arrow) {
  const x = entries[plan.arrow.entry];
  const a = { id: 'g_arrow', type: 'arrow', start: x.reel(plan.arrow.from), dur: r3(x.reel(plan.arrow.to) - x.reel(plan.arrow.from)), size: 1, keys: [{ t: 0, x: plan.arrow.x, y: plan.arrow.y, angle: plan.arrow.angle ?? 135 }] };
  M.graphicsTrack(p).items.push(a);
  saveProject(ID, p);
  try {
    a.keys = (await trackArrow(p, 'g_arrow', a.start)).keys;
  } catch (err) {
    console.log(`arrow not followed (${err.message}); it stays where the plan put it`);
  }
}
p.plan = path.relative(path.join(cfg.projectsDir, ID), path.resolve(planFile));
saveProject(ID, p);
writeJson(path.join(dir, 'baseline.json'), p); // the first cut as handed over
const numbers = new Map(M.rankEntries(p).map((r) => [r.id, r.n]));
for (const x of entries) console.log(`#${numbers.get(x.item.id)} ${x.e.label}: ${x.e.clip} ${x.e.in}-${x.e.out}s, in the Short ${x.start.toFixed(2)}-${x.end.toFixed(2)}s${x.item.fit ? ` (${x.item.fit})` : ''}`);
if (M.totalDuration(p) > M.rankingMaxSeconds(p) + M.EPS) console.log(`WARNING: the Short is ${M.totalDuration(p).toFixed(2)} s long, over the maximum of ${M.rankingMaxSeconds(p)} s: cut each clip to its moment.`);
console.log(`total ${M.totalDuration(p).toFixed(2)} s  ->  http://127.0.0.1:${cfg.port}/editor/?p=${ID}`);
