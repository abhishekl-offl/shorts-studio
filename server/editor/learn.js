// What the owner's edits teach. Every judgment he makes in the editor is appended to data/taste/judgments.jsonl
// (the full record, never rewritten), and data/taste/learned.json is rebuilt from it: a short summary that the
// sound ranking and the next first cut both read.
//
// Judgment types (see web/editor/main.js for where each is sent):
//   replace     he swapped one sound for another            {role, from, to, to_tier, to_rank, slot}
//   remove      he deleted a sound                          {role, sound, slot, placed_by, with_clip?}
//               (with_clip: it went with a clip he deleted, so it says nothing about the sound)
//   add         he added a sound himself                    {role, sound, at, slot}
//   gain        he changed a level                          {role, sound|src|reaction, from_db, to_db}
//   cut         he trimmed a sound                          {role, sound, in, out, remembered}
//   move        he slid a sound in time                     {role, sound, delta}
//   text        he rewrote words on screen                  {before, after, style}
//   clip_trim   he shortened or lengthened a clip           {src, before: [in, out], after: [in, out]}
//   length      he changed a hold or a text screen          {kind, before, after}
//   reorder     he changed the clip order                   {from, to}
//   export      the final cut compared with the first cut   {file, summary}
//   reaction_add, reaction_replace, reaction_remove, reaction_place, reaction_sound, reaction_box, reaction_time
//               the same kinds of choice for reactions        {reaction | from, to, place, slot, ...}
//   undo, redo  he took an edit back, or redid it           {ref: the jid of the judgments it covers}
// Judgments made by one edit share a `jid`. Judgments that end up undone are left out of learned.json.
import path from 'node:path';
import { cfg } from '../lib/config.js';
import { appendJsonl, readJsonl, writeJson, readJson } from '../lib/store.js';
import { anchorOf, punchlinesOf, reactionAudio, videoTrack } from '../../web/editor/model.js';

const logFile = () => path.join(cfg.dataDir, 'taste', 'judgments.jsonl');
const learnedFile = () => path.join(cfg.dataDir, 'taste', 'learned.json');
const norm = (s) => String(s).trim().toLowerCase();
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

export function addJudgments(projectId, events) {
  const ts = new Date().toISOString();
  for (const e of events) appendJsonl(logFile(), { ts, project: projectId, ...e });
  return rebuildLearned();
}

export function loadLearned() {
  return readJson(learnedFile(), { events: 0, sounds: {}, when: {}, swaps: [], levels: {} });
}

export function rebuildLearned() {
  const learned = summarise(readJsonl(logFile()));
  writeJson(learnedFile(), learned);
  return learned;
}

/** The whole judgment log reduced to what ranking and the next first cut need. Pure: no files touched. */
export function summarise(all) {
  const undone = new Set();
  for (const e of all) {
    if (e.type === 'undo') undone.add(e.ref);
    else if (e.type === 'redo') undone.delete(e.ref);
  }
  // Only the latest export of a project counts: exporting the same reel again must not count its sounds twice.
  const lastExport = new Map();
  all.forEach((e, i) => {
    if (e.type === 'export') lastExport.set(e.project, i);
  });
  const events = all.filter((e, i) => e.type !== 'undo' && e.type !== 'redo' && !(e.jid && undone.has(e.jid)) && !(e.type === 'export' && lastExport.get(e.project) !== i));
  const sounds = {}; // file -> counts
  const when = {}; // tag -> file -> net count (picked +1, replaced or removed -1)
  const swaps = new Map(); // "from>to" -> n
  const finalLevels = {}; // role -> [dB] from exports
  const soundLevels = {}; // file -> [dB] from exports
  const reactionLevels = []; // [dB] of the reactions that played their own sound, from exports
  const S = (f) => (sounds[f] ||= { picked: 0, replaced: 0, removed: 0, added: 0, kept: 0 });
  const rx = { items: {}, when: {}, place: { over: 0, after: 0 }, sound: { on: 0, off: 0 } };
  const RI = (id) => (rx.items[id] ||= { picked: 0, replaced: 0, removed: 0, added: 0, kept: 0 });
  const RW = (tags, id, n) => {
    for (const t of tags || []) {
      const k = norm(t);
      (rx.when[k] ||= {})[id] = (rx.when[k][id] || 0) + n;
    }
  };
  // what each of his own placings of a sound counted as, per project, latest last (so a delete can take it back)
  const placed = new Map();
  const place = (e, file, count) => {
    const k = `${e.project}|${file}`;
    placed.set(k, [...(placed.get(k) || []), { count, when: e.slot?.when }]);
  };
  const W = (tags, f, n) => {
    for (const t of tags || []) {
      const k = norm(t);
      (when[k] ||= {})[f] = (when[k][f] || 0) + n;
    }
  };

  for (const e of events) {
    if (e.type === 'replace') {
      S(e.to).picked++;
      S(e.from).replaced++;
      place(e, e.to, 'picked');
      W(e.slot?.when, e.to, 1);
      W(e.slot?.when, e.from, -1);
      const k = `${e.from}>${e.to}`;
      swaps.set(k, (swaps.get(k) || 0) + 1);
    } else if (e.type === 'remove' && e.sound && e.with_clip) {
      // it went with the clip he deleted: no judgment of the sound
    } else if (e.type === 'remove' && e.sound && e.placed_by === 'claude') {
      S(e.sound).removed++;
      W(e.slot?.when, e.sound, -1);
    } else if (e.type === 'remove' && e.sound) {
      // he put it there himself and took it out again: that add or swap no longer counts in its favour
      const mine = placed.get(`${e.project}|${e.sound}`)?.pop();
      if (mine) {
        S(e.sound)[mine.count]--;
        W(mine.when, e.sound, -1);
      }
    } else if (e.type === 'add' && e.sound) {
      S(e.sound).added++;
      W(e.slot?.when, e.sound, 1);
      place(e, e.sound, 'added');
    } else if (e.type === 'reaction_replace') {
      RI(e.to).picked++;
      RI(e.from).replaced++;
      RW(e.slot?.when, e.to, 1);
      RW(e.slot?.when, e.from, -1);
      place(e, `rx:${e.to}`, 'picked');
    } else if (e.type === 'reaction_add' && e.reaction) {
      RI(e.reaction).added++;
      RW(e.slot?.when, e.reaction, 1);
      place(e, `rx:${e.reaction}`, 'added');
    } else if (e.type === 'reaction_remove' && e.reaction && e.placed_by === 'claude') {
      RI(e.reaction).removed++;
      RW(e.slot?.when, e.reaction, -1);
    } else if (e.type === 'reaction_remove' && e.reaction) {
      const mine = placed.get(`${e.project}|rx:${e.reaction}`)?.pop();
      if (mine) {
        RI(e.reaction)[mine.count]--;
        RW(mine.when, e.reaction, -1);
      }
    } else if (e.type === 'reaction_place' && e.to) {
      rx.place[e.to] = (rx.place[e.to] || 0) + 1;
    } else if (e.type === 'reaction_sound') {
      rx.sound[e.on ? 'on' : 'off']++;
    } else if (e.type === 'export' && e.summary) {
      for (const k of e.summary.kept || []) S(k).kept++;
      for (const k of e.summary.reactions?.kept || []) RI(k).kept++;
      for (const [role, list] of Object.entries(e.summary.levels || {})) (finalLevels[role] ||= []).push(...list);
      for (const [file, db] of Object.entries(e.summary.sound_levels || {})) (soundLevels[file] ||= []).push(db);
      reactionLevels.push(...(e.summary.reactions?.levels || []));
    }
  }

  for (const [file, list] of Object.entries(soundLevels)) S(file).level_db = median(list);
  if (reactionLevels.length) rx.levels = { median_db: median(reactionLevels), n: reactionLevels.length }; // where a new reaction starts
  const learned = {
    updated: new Date().toISOString(),
    events: events.length,
    sounds,
    when,
    swaps: [...swaps].map(([k, n]) => ({ from: k.split('>')[0], to: k.split('>')[1], n })).sort((a, b) => b.n - a.n),
    levels: Object.fromEntries(Object.entries(finalLevels).map(([role, list]) => [role, { median_db: median(list), n: list.length }])),
    reactions: rx,
  };
  return learned;
}

/** What changed between the first cut and the cut being exported. Stored with the export judgment. */
export function diffAgainstBaseline(baseline, project) {
  const audio = (p) => p.tracks.filter((t) => t.type === 'audio').flatMap((t) => t.items.map((it) => ({ ...it, role: t.role, silent: !!(t.muted || it.muted) })));
  const before = new Map(audio(baseline).map((it) => [it.id, it]));
  const after = audio(project);
  const afterIds = new Set(after.map((it) => it.id));
  const summary = { kept: [], swapped: [], removed: [], added: [], muted: [], levels: {}, sound_levels: {}, cuts: [], moved: [] };
  // where a sound sits against the video: on which item, and at which moment of it (for a clip, of its footage)
  const where = (p, it) => {
    const v = videoTrack(p)?.items || [];
    const a = anchorOf(v, it);
    if (!a) return null;
    const host = v.find((x) => x.id === a.host);
    return { host: a.host, at: a.offset + (host && host.type === 'clip' && !a.cut ? host.in : 0) };
  };
  for (const it of after) {
    if (it.silent) {
      if (it.sound) summary.muted.push(it.sound); // switched off: it is not in the exported video, so it teaches nothing
      continue;
    }
    (summary.levels[it.role] ||= []).push(it.gain_db ?? 0);
    if (it.sound) summary.sound_levels[it.sound] = it.gain_db ?? 0;
    const b = before.get(it.id);
    if (!b) {
      if (it.sound) summary.added.push(it.sound);
      continue;
    }
    if (it.sound && b.sound === it.sound) summary.kept.push(it.sound);
    else if (it.sound && b.sound) summary.swapped.push({ from: b.sound, to: it.sound });
    // music that runs to the end of the video changes length with the video: that is not a cut he made
    if (it.sound && !it.fit_video && b.sound === it.sound && (Math.abs(b.in - it.in) > 0.01 || Math.abs(b.out - it.out) > 0.01)) summary.cuts.push({ sound: it.sound, from: [b.in, b.out], to: [it.in, it.out] });
    // moved means moved against the picture: a sound that rode along with its clip has not moved
    const was = where(baseline, b);
    const now = where(project, it);
    const delta = was && now && was.host === now.host ? now.at - was.at : it.start - b.start;
    if (it.sound && !it.fit_video && Math.abs(delta) > 0.03) summary.moved.push({ sound: it.sound, delta: Math.round(delta * 1000) / 1000 });
  }
  // reactions: over the picture (reactions track) or after a clip (video track)
  const reactions = (p) => p.tracks.flatMap((t) => t.items.filter((it) => it.type === 'reaction'));
  const rb = new Map(reactions(baseline).map((it) => [it.id, it]));
  const ra = reactions(project);
  const raIds = new Set(ra.map((it) => it.id));
  // Gone with a clip or a reaction he deleted (it sat on it, or was its punchline or its paired sound), or a paired
  // sound dropped because its reaction now plays its own sound: that is not his judgment of the item itself.
  const bv = videoTrack(baseline)?.items || [];
  const vNow = new Set((videoTrack(project)?.items || []).map((x) => x.id));
  const rNow = new Map(ra.map((it) => [it.id, it]));
  const punchGone = new Set(bv.filter((x) => !vNow.has(x.id)).flatMap((x) => punchlinesOf(bv, x).map((r) => r.id)));
  const goneWith = (b) => {
    if (b.pair_of) return !rNow.has(b.pair_of) || !!rNow.get(b.pair_of).sound;
    if (b.type === 'reaction' && b.place === 'after') return punchGone.has(b.id);
    if (b.fit_video || b.anchor === 'cut') return false;
    const host = anchorOf(bv, b)?.host;
    return !!host && !vNow.has(host);
  };
  summary.gone_with_clip = [];
  for (const [id, b] of before) if (!afterIds.has(id) && b.sound) (goneWith(b) ? summary.gone_with_clip : summary.removed).push(b.sound);
  summary.reactions = { kept: [], swapped: [], removed: [], gone_with_clip: [], added: [], moved_place: [] };
  for (const it of ra) {
    const b = rb.get(it.id);
    if (!b) summary.reactions.added.push(it.reaction);
    else if (b.reaction === it.reaction) summary.reactions.kept.push(it.reaction);
    else summary.reactions.swapped.push({ from: b.reaction, to: it.reaction });
    if (b && b.place !== it.place) summary.reactions.moved_place.push({ reaction: it.reaction, from: b.place, to: it.place });
  }
  for (const [id, b] of rb) if (!raIds.has(id)) (goneWith(b) ? summary.reactions.gone_with_clip : summary.reactions.removed).push(b.reaction);
  // the levels of the reactions whose own sound is in the video, learned like the sounds' levels
  summary.reactions.levels = project.tracks.flatMap((t) => (t.type === 'overlay' && t.muted ? [] : t.items.filter((it) => it.type === 'reaction' && reactionAudio(it)).map((it) => it.gain_db ?? 0)));
  const vid = (p) => p.tracks.find((t) => t.type === 'video')?.items || [];
  const len = (p) => vid(p).reduce((n, it) => n + (it.type === 'clip' ? it.out - it.in : it.dur), 0);
  summary.length = { first_cut: Math.round(len(baseline) * 100) / 100, final: Math.round(len(project) * 100) / 100 };
  return summary;
}
