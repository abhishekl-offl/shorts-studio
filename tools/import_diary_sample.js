// Builds the demo project "waterslides_demo" from the Oops Diary water slides sample (26 Nov 2026):
// the same shots, voice lines and diary captions as the approved sample, plus a first pick of music and
// sound effects from the sound library, each with its runners-up, so the editor has something real to show.
//
//   node tools/import_diary_sample.js            (writes projects/waterslides_demo/, replacing an earlier demo and its baseline)
//
// The sample's footage is a re-upload with another channel's labels on it. It is a private test only.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, YT } from '../server/lib/config.js';
import { probe, run } from '../server/lib/ff.js';
import { writeJson } from '../server/lib/store.js';
import { loadSounds, warmLeads } from '../server/editor/sounds.js';

const SAMPLE = 'research/reaction_channel_2026-11-26/narration_sample_waterslides';
const abs = (p) => path.join(YT, SAMPLE, p);
const timeline = JSON.parse(fs.readFileSync(abs('out/waterslides_ash_v2_timeline.json'), 'utf8'));
const lines = JSON.parse(fs.readFileSync(abs('lines_v2.json'), 'utf8'));
const VIDEO = `yt:${SAMPLE}/src/waterslides.mp4`;
const TEMPO = timeline.tempo;
const r3 = (v) => Math.round(v * 1000) / 1000;

// ---- picture: the sample's shots. Each shows a 780 px wide window of the source, sometimes pushing in. ----
const CW = 780;
const CH = (CW * 16) / 9;
const CY0 = 330;
function rectAt(shot, ue) {
  const x0 = shot.x0[0] + (shot.x0[1] - shot.x0[0]) * ue;
  const z = shot.zoom[0] + (shot.zoom[1] - shot.zoom[0]) * ue;
  const [fx, fy] = shot.focus;
  const cx = x0 + CW / 2 + (fx - (x0 + CW / 2)) * (1 - 1 / z);
  const cy = CY0 + CH / 2 + (fy - (CY0 + CH / 2)) * (1 - 1 / z);
  return [cx - CW / z / 2, cy - CH / z / 2, CW / z, CH / z].map(r3);
}
const video = timeline.shots.map((s, i) => {
  const view = { from: rectAt(s, 0), to: rectAt(s, 1) };
  const base = { id: `v${i + 1}`, src: VIDEO, start: r3(s.t0), view, label: `Clip ${s.clip}`, group: s.clip };
  return s.kind === 'play' ? { ...base, type: 'clip', in: s.src0, out: s.src1 } : { ...base, type: 'freeze', at: s.src0, dur: r3(s.t1 - s.t0) };
});
const shotStart = (pred) => timeline.shots.find(pred).t0;

// ---- voice: one item per line, with the words for the diary page ----
const CLIP_OF = { L01: 1, L02: 1, L03: 1, L04: 2, L05: 2, L06: 3, L07: 3, L08: 3, L09: 4, L10: 4, L11: 4, L12: 4 };
const voiceDir = `${SAMPLE}/lines/ash_a`;
const lineFiles = lines.map((l) => path.join(YT, voiceDir, 'fast', `${l.id}.wav`));
// the sample normalised its voice track to -14 LUFS; find the one gain that does the same for these lines
const measure = await run(cfg.ffmpeg, [...lineFiles.flatMap((f) => ['-i', f]), '-filter_complex', `concat=n=${lineFiles.length}:v=0:a=1,loudnorm=I=-14:print_format=json`, '-f', 'null', '-']);
const inputI = Number(/"input_i"\s*:\s*"(-?[\d.]+)"/.exec(measure.stderr)?.[1]);
const voiceGain = Number.isFinite(inputI) ? Math.round((-14 - inputI) * 10) / 10 : 0;
const voice = [];
const lineEnd = {};
for (const [at, id] of timeline.cues) {
  const file = path.join(YT, voiceDir, 'fast', `${id}.wav`);
  const info = await probe(file);
  const words = JSON.parse(fs.readFileSync(path.join(YT, voiceDir, `${id}.words.json`), 'utf8'));
  lineEnd[id] = at + info.duration;
  voice.push({
    id: `n${id}`,
    type: 'audio',
    src: `yt:${voiceDir}/fast/${id}.wav`,
    label: lines.find((l) => l.id === id).text,
    start: r3(at),
    in: 0,
    out: r3(info.duration),
    gain_db: voiceGain,
    caption: { group: CLIP_OF[id], words: words.map((w) => ({ w: w.w, s: r3(w.start / TEMPO), e: r3(w.end / TEMPO) })) },
  });
}

// ---- sounds: Claude's first pick for each moment, with the runners-up in order ----
await warmLeads(); // so each sound effect is played from where it really starts and lands on its moment
const lib = new Map(loadSounds().sounds.map((s) => [s.file, s]));
const slideEnd = shotStart((s) => s.kind === 'play' && s.src0 === 3.2) + 0.25;
const waveHit = shotStart((s) => s.kind === 'play' && s.src0 === 17.75) + (18.08 - 17.75);
const splash = shotStart((s) => s.kind === 'play' && s.src0 === 26.05) + (27.15 - 26.05);
const clipStart = (n) => shotStart((s) => s.clip === n);
const total = timeline.total;

let n = 0;
/** `length` is how long the sound plays, counted from where it really starts (its silent lead-in is skipped). */
function sound(role, file, start, { length, gain, fadeIn = 0, fadeOut = 0, when, moment, alts, anchor }) {
  const s = lib.get(file);
  if (!s) throw new Error(`Sound not in the library: ${file}`);
  for (const a of alts) if (!lib.get(a.sound)) throw new Error(`Runner-up not in the library: ${a.sound}`);
  const lead = role === 'sfx' && s.lead < s.seconds - 0.1 ? s.lead || 0 : 0;
  return {
    id: `${role === 'music' ? 'm' : 's'}${++n}`,
    type: 'audio',
    sound: file,
    src: `sfx:${file}`,
    start: r3(Math.max(0, start)),
    in: lead,
    out: r3(Math.min(s.seconds, length ? lead + length : s.seconds)),
    gain_db: gain,
    fade_in: fadeIn,
    fade_out: fadeOut,
    ...(anchor ? { anchor } : {}),
    slot: { when, moment, alts, picked_by: 'claude' },
  };
}
const whoosh = (at) =>
  sound('sfx', 'whoosh-wind.mp3', at - 0.14, {
    anchor: 'cut', // it belongs to the change of clip, not to the clip before it
    gain: -12,
    when: ['Transition', 'Scene Change'],
    moment: 'Cut to the next clip',
    alts: [
      { sound: 'tiktok-core.mp3', why: 'A sharper cut sound, tagged for transitions' },
      { sound: 'popular-riser-metallic-sound-effect.mp3', why: 'A riser: start it 2 seconds earlier so it ends on the cut' },
      { sound: 'check-mark_oPG7Xo5.mp3', why: 'A tick, if each clip should feel checked off' },
    ],
  });

const music = [
  sound('music', 'french-meme-song.mp3', 0, {
    length: r3(slideEnd),
    gain: -20,
    fadeIn: 0.3,
    fadeOut: 0.06,
    when: ['Funny Background Music', 'Overconfidence'],
    moment: 'He sets off down the slide, calm and sure of himself, before it goes wrong',
    alts: [{ sound: 'elevator_2jN6tnc.mp3', why: 'Waiting-room music: plays the calm before the fall as an awkward wait' }],
  }),
];
const sfx = [
  sound('sfx', 'faaah.mp3', slideEnd, {
    length: 0.6,
    gain: -8,
    fadeOut: 0.15,
    when: ['Shock', 'Unbelievable', 'Fall'],
    moment: 'The slide runs out and he flies off the end',
    alts: [
      { sound: 'vine-boom.mp3', why: 'Your top-scored shock sound. Used one beat later in this cut, so swap that one if you take it here' },
      { sound: 'metal-gear-alert-sound-effect_XKoHReZ.mp3', why: 'The "noticed it" sting: reads as him realising the slide has ended' },
      { sound: 'yeet-sound-effect.mp3', why: 'For the frame someone is launched' },
      { sound: 'cartoonslip.mp3', why: 'A light slip, for a softer joke' },
    ],
  }),
  sound('sfx', 'vine-boom.mp3', lineEnd.L02 + 0.04, {
    length: 0.55,
    gain: -9,
    fadeOut: 0.2,
    when: ['Shock', 'Disappointment'],
    moment: 'Stinger after the dry line "The brochure had omitted a detail."',
    alts: [
      { sound: 'movie_1.mp3', why: 'Short sting for a dumb, avoidable fail' },
      { sound: 'windows-xp-critical-error-full-version.mp3', why: 'Error chime over the frozen moment' },
      { sound: 'bruh-sound-effect_WstdzdM.mp3', why: 'Only if the fail feels huge. You scored it low' },
    ],
  }),
  whoosh(clipStart(2)),
  whoosh(clipStart(3)),
  sound('sfx', 'classical-music.mp3', clipStart(3), {
    length: r3(waveHit - clipStart(3)),
    gain: -22,
    fadeIn: 0.4,
    fadeOut: 0.05,
    when: ['Mock fancy', 'Build-up'],
    moment: 'He stands with arms open, waiting for the wave. Cut dead when it hits',
    alts: [
      { sound: 'heart-beat-speeds-up.mp3', why: 'Tension instead of comedy before the hit' },
      { sound: 'drum-roll-gaming-sound-effect-hd.mp3', why: 'A drum roll into the hit' },
      { sound: 'i-got-this-sound.mp3', why: 'One second of overconfidence just before it goes wrong' },
      { sound: 'oh-no-no-no-no-laugh.mp3', why: 'The viewer sees it coming' },
    ],
  }),
  sound('sfx', 'punch-gaming-sound-effect-hd_RzlG1GE.mp3', waveHit, {
    length: 0.6,
    gain: -6,
    fadeOut: 0.12,
    when: ['Impact', 'Body Impact'],
    moment: 'The wave knocks him flat',
    alts: [
      { sound: 'slap-soundmaster13-49669815_4L20wGP.mp3', why: 'A flat slap, like a belly flop' },
      { sound: 'capcut-explosion-sound.mp3', why: 'Over the top, for exaggeration' },
      { sound: 'bone-crack.mp3', why: 'For a bad-looking landing' },
      { sound: 'roblox-death-sound_1.mp3', why: 'Lighter, for a harmless bump' },
    ],
  }),
  whoosh(clipStart(4)),
  sound('sfx', 'heavenly-music-gaming-sound-effect-hd-mp3cut.mp3', splash, {
    length: 3.2,
    gain: -14,
    fadeIn: 0.05,
    fadeOut: 0.9,
    when: ['Heavenly', 'Win', 'Stunt Win'],
    moment: 'He lands back in the ring, perfectly, on the word "reunited"',
    alts: [
      { sound: 'anime-wow-sound-effect.mp3', why: 'A "wow" on a clean landing' },
      { sound: 'correct.mp3', why: 'A short ding, the least in the way of the voice' },
      { sound: 'sparkle-ascending-fop-2026.mp3', why: 'A sparkle for a proud result' },
      { sound: 'gta-san-andreas-mission-complete-sound-hq.mp3', why: 'Fits a landed stunt, but it is a game sound and may draw a claim' },
    ],
  }),
];

const project = {
  version: 1,
  id: 'waterslides_demo',
  name: 'Water slides (Oops Diary sample)',
  format: 'oops_diary',
  width: 1080,
  height: 1920,
  fps: 30,
  brief: { kind: 'Narrated fails, diary voice', pacing: 'Footage at normal speed, pauses while the voice finishes', note: 'Built from the approved 26 Nov sample. Music and sound effects are a first pick.' },
  captions: { style: 'diary' },
  tracks: [
    { id: 'video', type: 'video', name: 'Video', muted: true, items: video },
    { id: 'text', type: 'text', name: 'Text', items: [] },
    { id: 'voice', type: 'audio', role: 'voice', name: 'Voice', items: voice },
    { id: 'music', type: 'audio', role: 'music', name: 'Music', items: music },
    { id: 'sfx', type: 'audio', role: 'sfx', name: 'Sound effects', items: sfx },
  ],
};

const dir = path.join(cfg.projectsDir, project.id);
writeJson(path.join(dir, 'project.json'), project);
writeJson(path.join(dir, 'baseline.json'), project);
console.log(`wrote ${path.relative(process.cwd(), dir)}: ${video.length} shots, ${voice.length} voice lines (gain ${voiceGain} dB), ${music.length} music, ${sfx.length} sound effects, ${total.toFixed(2)} s`);
