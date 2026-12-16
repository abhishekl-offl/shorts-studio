// The sound library as the editor sees it. The library itself (libraries/sfx: sounds.json and sounds/) is read only
// here: the scores and tags in sounds.json are written by a person, and this app never changes them. What it learns
// about sounds (saved cuts, which ones are swapped in and out) is kept in data/taste/ instead.
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../lib/config.js';
import { readJson, writeJson } from '../lib/store.js';
import { leadOf, peaks } from './peaks.js';

const cutsFile = () => path.join(cfg.dataDir, 'taste', 'sound_cuts.json');

let cache = null; // {mtimeMs, data}
const tagsOf = (s) => (Array.isArray(s.when) ? s.when : []); // sounds.json is written by hand

/** {how_to_pick, sounds: [{file, name, what, kind, score, when, place, seconds, mean_db, peak_db, risk, verdict}]} */
export function loadSounds() {
  const file = path.join(cfg.sfxLibrary, 'sounds.json');
  if (!fs.existsSync(file)) return { how_to_pick: [], sounds: [] };
  const mtimeMs = fs.statSync(file).mtimeMs;
  if (cache && cache.mtimeMs === mtimeMs) return cache.data;
  const lib = readJson(file, { how_to_pick: [], sounds: [] });
  const scan = readJson(path.join(cfg.sfxLibrary, 'build', 'scan.json'), {});
  const sounds = lib.sounds
    .filter((s) => fs.existsSync(path.join(cfg.sfxLibrary, 'sounds', s.file)))
    .map((s) => ({
      file: s.file,
      name: s.name || s.file,
      what: s.what || '',
      // anything tagged background music is music, everything else a sound effect
      kind: s.kind === 'music' || tagsOf(s).some((t) => /background\s*music/i.test(t)) ? 'music' : 'sfx',
      score: Number(s.score) || 0,
      when: tagsOf(s),
      place: s.place || '',
      seconds: Number(s.seconds) || 0,
      mean_db: scan[s.file]?.mean_db ?? null,
      peak_db: s.peak_db ?? scan[s.file]?.peak_db ?? null,
      risk: s.risk || '',
      verdict: s.verdict || '',
    }));
  cache = { mtimeMs, data: { how_to_pick: lib.how_to_pick || [], sounds } };
  for (const s of sounds) if (leads.has(s.file)) s.lead = leads.get(s.file);
  return cache.data;
}

const leads = new Map(); // file -> seconds of near silence (or a quiet fade-in) before the sound really starts
let warming = null;

/**
 * Measure every sound's lead-in once (cached on disk by the waveform cache). Safe to call often. Music too: a track
 * that fades in would otherwise leave the first moments of a Short nearly silent.
 */
export function warmLeads() {
  warming ||= (async () => {
    for (const s of loadSounds().sounds) {
      if (leads.has(s.file)) continue;
      try {
        // effects from 10% of their peak (keeps a soft first word), music from 25% (skips a quiet fade-in)
        leads.set(s.file, leadOf(await peaks(path.join(cfg.sfxLibrary, 'sounds', s.file)), s.kind === 'music' ? 0.25 : 0.1));
        s.lead = leads.get(s.file);
      } catch (err) {
        console.warn(`could not measure ${s.file}: ${err.message}`);
      }
    }
  })();
  return warming;
}

/** Saved cuts: {file: {in, out, saved_at, project}}. A sound with a saved cut is always used with that cut. */
export function loadCuts() {
  return readJson(cutsFile(), {});
}

export function saveCut(file, cut) {
  const cuts = loadCuts();
  if (cut) cuts[file] = { in: round3(cut.in), out: round3(cut.out), saved_at: new Date().toISOString(), project: cut.project || null };
  else delete cuts[file];
  writeJson(cutsFile(), cuts);
  return cuts;
}

const round3 = (v) => Math.round(v * 1000) / 1000;

/** The part of a sound to use: its saved cut if there is one, else from where it really starts to its end. */
export function cutFor(sound, cuts = loadCuts()) {
  const c = cuts[sound.file];
  if (c) return { in: c.in, out: c.out, saved: true };
  const lead = sound.lead < sound.seconds - 0.1 ? sound.lead || 0 : 0;
  return { in: lead, out: sound.seconds, saved: false };
}
