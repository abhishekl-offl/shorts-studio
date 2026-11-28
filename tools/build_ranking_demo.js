// Builds the demo "kitchen_fails_ranked": a short ranking in the Unreal Shorts TV layout from three real fail clips
// in the clip library. It shows the layout (title band, clip area, the rank list that fills in from the bottom,
// the channel mark under the title), our own line after each payoff, a short hold (freeze) on each key moment, a
// hit sound where things land, a red arrow on the dish, one full-screen punchline (reactions are light, as the owner
// wants), his default music track and the riser into each next entry.
// Third version, after two retention reviews (projects/kitchen_fails_ranked/review/review.json). Times in PLAN are
// seconds in the source clip, watched on frame sheets.
//
//   node tools/build_ranking_demo.js        (replaces an earlier demo of the same name)
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../server/lib/config.js';
import { probe } from '../server/lib/ff.js';
import { readJson, writeJson } from '../server/lib/store.js';
import { createProject, projectDir, saveProject } from '../server/editor/projects.js';
import { loadReactions, warmReactionLeads } from '../server/editor/reactions.js';
import { loadCuts, loadSounds, warmLeads } from '../server/editor/sounds.js';
import { trackArrow } from '../server/editor/track.js';
import * as M from '../web/editor/model.js';
import { pickPairSound, pickReactions, rankAlternatives } from '../web/editor/rank.js';

const ID = 'kitchen_fails_ranked';
const dir = projectDir(ID);
for (const f of ['project.json', 'baseline.json']) if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(dir, `${f}.old`));

const layout = readJson(path.join(cfg.dataDir, 'layout.json'), {});
await warmReactionLeads();
const reactions = loadReactions().items;
await warmLeads();
const sounds = loadSounds().sounds;
const cuts = loadCuts();
const r3 = (v) => Math.round(v * 1000) / 1000;

// weakest first: the count goes down (#3, #2, #1)
const PLAN = [
  {
    clip: 'ig_CZFIfykIpHl', in: 0.5, out: 4.5, label: 'The toss', label_src: 2.5, muted: true, // its own sound may be a song (review v2)
    joke: { text: 'Even the *handle* gave up', src: 2.6 }, // the pan comes off its handle at the toss (review v3)
    freeze: { src: 1.4, dur: 0.35, push: { center: [540, 450], zoom: 0.8 } }, // the omelette leaves the pan
    hit: { src: 2.15, when: ['Fall', 'Crash'], moment: 'The pan and the omelette hit the floor' },
  },
  {
    clip: 'ig_Dca4OM5smvy', in: 3.0, out: 7.8, label: 'Pancake launch', label_src: 5.75,
    joke: { text: 'He *offered* to help', src: 5.85 },
    freeze: { src: 4.8, dur: 0.35 }, // the pancake in the air beside the pan (shown whole: no push-in, nothing cropped)
    hit: { src: 5.7, when: ['Impact', 'Fall'], moment: 'The pancake lands on the floor' },
  },
  {
    clip: 'ig_Dd3nGVlCVxX', in: 7.2, out: 10.5, label: 'Oven door landing', label_src: 9.8, // the dish tips at 8.4 s
    joke: { text: 'Served *on the oven door*', src: 9.85, dur: 2.1 }, // runs into the punchline, to the end
    hit: { src: 9.8, when: ['Reveal', 'Disappointing Surprise'], moment: 'Dinner is seen on the oven door' },
  },
];
const p = await createProject({ id: ID, name: 'Kitchen fails, ranked (layout demo)', format: 'ranking', channel: 'unreal', clips: PLAN.map((x) => x.clip) });
M.normalizeProject(p);
const created = M.videoTrack(p).items.slice();
const video = M.videoTrack(p).items;
video.length = 0;
const text = p.tracks.find((t) => t.id === 'text').items;
const area = M.clipArea(layout, p);
const entries = []; // per plan: { item, start, end, reel(source time) -> reel time }
let at = 0;
for (const [i, plan] of PLAN.entries()) {
  const base = created[i];
  const info = await probe(resolveSrc(base.src));
  const start = at;
  const fz = plan.freeze;
  const part = (a, b, extra) => {
    const it = { ...base, in: a, out: b, start: r3(at), gain_db: 0, ...(plan.muted ? { muted: true } : {}), ...extra };
    at += b - a;
    video.push(it);
    return it;
  };
  const item = part(plan.in, fz ? fz.src : plan.out, { rank_label: plan.label });
  if (fz) {
    // a short hold on the key moment, with a quick push-in when the clip fills the area (never on one shown whole)
    let view;
    if (fz.push && M.fitMode(base, info, area) !== 'contain') {
      const full = M.coverRect(info.width, info.height, area.w, area.h);
      const w = full[2] * fz.push.zoom;
      const h = full[3] * fz.push.zoom;
      const x = Math.max(0, Math.min(info.width - w, fz.push.center[0] - w / 2));
      const y = Math.max(0, Math.min(info.height - h, fz.push.center[1] - h / 2));
      view = { from: full.map(r3), to: [x, y, w, h].map(r3) };
    }
    video.push({ id: `${base.id}_hold`, type: 'freeze', src: base.src, at: fz.src, dur: fz.dur, start: r3(at), ...(base.fit ? { fit: base.fit } : {}), ...(view ? { view } : {}) });
    at += fz.dur;
    // after a push-in the clip eases back out from the same framing, so the picture does not snap
    part(fz.src, plan.out, { id: `${base.id}b`, entry: false, label: `${base.label} (after the hold)`, ...(view ? { view: { from: view.to, to: view.from } } : {}) });
  }
  const reel = (src) => r3(start + (src - plan.in) + (fz && src >= fz.src ? fz.dur : 0));
  item.label_at = r3(reel(plan.label_src) - start);
  entries.push({ plan, item, start, end: at, reel });
}
// our line sits just under the rank list, inside the area viewers watch (above y 1248) when the list is short
const rl = { y0: 790, gap: 125, size: 72, y_last_max: 1290, ...(layout.rank_list || {}) };
const lineY = Math.min(1430, Math.round(rl.y0 + (entries.length - 1) * rl.gap + rl.size * 0.65 + 30 + 40));
for (const [i, e] of entries.entries()) {
  const from = e.reel(e.plan.joke.src);
  text.push({ id: `t_joke${i + 1}`, type: 'text', start: from, dur: r3(e.plan.joke.dur ?? e.end - from), text: e.plan.joke.text, style: 'label', y: lineY });
}
p.ranking = { title: 'Worst *kitchen fails*, ranked', style: 'list', count: 'down' };
const sfx = p.tracks.find((t) => t.id === 'sfx').items;
const music = p.tracks.find((t) => t.id === 'music').items;
const tagsIn = (s, when) => (s.when || []).filter((t) => when.some((w) => w.toLowerCase() === t.toLowerCase()));

/** The best sound of a kind for a moment by his rule (all tags read together, then score), with runners-up. */
function chooseSound(kind, when, moment) {
  const ranked = rankAlternatives({ sounds, kind, slot: { when, alts: [] }, current: null }).filter((x) => x.tier === 'fits');
  const fitting = ranked.map((x) => sounds.find((s) => s.file === x.file)).filter((s) => tagsIn(s, when).length >= Math.min(2, when.length, (s.when || []).length));
  if (!fitting.length) throw new Error(`No ${kind} fits ${when.join(', ')}`);
  const [best, ...rest] = fitting;
  return { best, slot: { when, moment, alts: rest.slice(0, 4).map((s) => ({ sound: s.file, why: `Shares ${tagsIn(s, when).join(', ')}` })), picked_by: 'claude' } };
}
function soundItem(s, { start, gain_db, slot, ...more }) {
  const cut = cuts[s.file];
  const lead = s.lead && s.lead < s.seconds - 0.1 ? s.lead : 0; // music too: skip a quiet fade-in
  return { id: M.newId('a'), type: 'audio', sound: s.file, src: `sfx:${s.file}`, srcDur: s.seconds, start: r3(start), in: cut ? cut.in : lead, out: cut ? cut.out : s.seconds, ...(cut ? { max_out: cut.out } : {}), gain_db: s.level_db ?? gain_db, slot, ...more };
}

// music under the whole reel: his default track (QKTHR, the go-to on most competitor Shorts, 28 Nov 2026), else a
// fun-fails track
{
  let pick;
  try {
    pick = chooseSound('music', ['Default background music', 'Default track', 'Slow background music'], 'His default track under the whole ranking');
  } catch {
    pick = chooseSound('music', ['Fun fails', 'Fun time', 'Medium paced background music'], 'Music under the whole ranking: light, funny, medium pace');
  }
  // it starts where the track is really playing (QKThr fades in for 0.69 s), and stops clean so the loop does not dip
  music.push(soundItem(pick.best, { start: 0, gain_db: -15, slot: pick.slot, fit_video: true, fade_out: 0.06 }));
}
// into each next entry: the metallic riser, ending on the cut (his transition between entries, 28 Nov 2026)
{
  const { best, slot } = chooseSound('sfx', ['Build-up', 'Transition'], 'A riser that builds into the next entry and ends on the cut');
  // its last 1.6 s (the rise peaks at its end), so it does not run over the payoff before the cut
  const out = cuts[best.file]?.out ?? best.seconds;
  const len = Math.min(1.6, out);
  for (const e of entries.slice(1)) sfx.push({ ...soundItem(best, { start: Math.max(0, e.start - len), gain_db: -10, slot, anchor: 'cut', fade_out: 0.05 }), in: r3(out - len), out });
}
// a hit where each thing lands (the reviews: the payoffs were nearly silent)
for (const e of entries) {
  const { best, slot } = chooseSound('sfx', e.plan.hit.when, e.plan.hit.moment);
  sfx.push(soundItem(best, { start: e.reel(e.plan.hit.src), gain_db: -11, slot, fade_out: 0.15 })); // -6 dB made the mix -11.6 LUFS
}

// one full-screen punchline after #1, picked by the reaction library's rules (README: all tags together, place must
// allow the slot, then score). No reaction over the pancake: her own scream is the reaction.
const picked = [];
{
  const when = ['Fail aftermath', 'Laugh', 'Funny fail aftermath'];
  const found = pickReactions({ reactions, when, place: 'after' });
  if (!found.length) throw new Error('No punchline fits');
  const [best, ...rest] = found;
  const isClip = best.kind === 'clip';
  const hasAudio = isClip && best.has_sound !== 'mute';
  const it = {
    id: M.newId('r'), type: 'reaction', reaction: best.id, kind: best.kind, src: best.src, ...(best.alpha ? { alpha: best.alpha } : {}), still: best.still,
    mw: best.width || 1920, mh: best.height || 1080, ...(isClip ? { media_dur: best.seconds, media_has_audio: hasAudio } : {}),
    start: r3(at - 0.01), in: 0, dur: r3(isClip ? Math.min(best.seconds, 1.5) : 0.8), place: 'over', // the hits' cutaway lengths
    sound: isClip && hasAudio && (best.audio === 'keep' || (best.audio === 'either' && best.has_sound === 'sound')), gain_db: -3,
    slot: { when, moment: 'Punchline after the last clip: dinner is on the oven door', alts: rest.slice(0, 4).map((r) => ({ reaction: r.id, why: `Shares ${tagsIn(r, when).join(', ')}` })), picked_by: 'claude' },
  };
  M.overlayTrack(p).items.push(it);
  M.switchPlace(p, it.id, 'after');
  if (!it.sound) {
    const s = pickPairSound({ sounds, when, reactionWhen: best.when });
    if (s) {
      const item = soundItem(s, { start: it.start, gain_db: -8, slot: { when, moment: `The sound for ${best.name}`, alts: [], picked_by: 'claude' }, pair_of: it.id, fade_out: 0.15 });
      sfx.push(item);
      it.pair = item.id;
    }
  }
  picked.push({ moment: it.slot.moment, reaction: best, it });
}

// the arrow: on the dish in #1 just before it tips, from the right so it stays clear of the band. The dish sinks
// as she pulls it out, so the arrow ends before its tip would reach the rank list (Aura's arrows show 0.4 to 1 s).
const one = entries[2];
const arrowStart = one.reel(8.0); // the dish tips at about 8.57 s in the source: in 0.5 s before, out as it goes (review v3)
const arrow = { id: 'g_arrow', type: 'arrow', start: arrowStart, dur: r3(one.reel(8.6) - arrowStart), size: 1, keys: [{ t: 0, x: 600, y: 700, angle: 160 }] };
M.graphicsTrack(p).items.push(arrow);
saveProject(ID, p);
try {
  const r = await trackArrow(p, 'g_arrow', arrowStart);
  arrow.keys = r.keys;
  console.log(`arrow: ${arrow.start} s for ${arrow.dur} s, ${arrow.keys.length} positions${r.lost ? `, lost at ${r.lost.toFixed(2)} s` : ''}`);
} catch (err) {
  console.log(`arrow tracking failed: ${err.message}`);
}
saveProject(ID, p);
writeJson(path.join(dir, 'baseline.json'), p);
for (const e of entries) console.log(`${e.plan.label}: ${e.item.src} ${e.plan.in}-${e.plan.out}, reel ${e.start.toFixed(2)}-${e.end.toFixed(2)}, label at ${e.reel(e.plan.label_src)}${e.item.fit ? ` (${e.item.fit}: possible mark)` : ''}${e.item.muted ? ', own sound off' : ''}`);
for (const s of sfx) console.log(`  sound ${s.sound} at ${s.start} (${s.slot?.moment || ''})`);
for (const x of picked) console.log(`${x.moment}\n  -> ${x.reaction.id} ${x.reaction.name} [${x.reaction.kind}] score ${x.reaction.score}, own sound ${x.it.sound ? 'on' : 'off'}`);
console.log(`music: ${music.map((m) => m.sound).join(', ')}`);
console.log(`total ${M.totalDuration(p).toFixed(2)} s  ->  http://127.0.0.1:${cfg.port}/editor/?p=${ID}`);
