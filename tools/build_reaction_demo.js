// Builds the demo project "pancake_reactions_demo": one real fail clip from the clip library with reactions picked
// by the owner's rules (reaction_library/README.md), a picture with its paired sound, a full-screen punchline after
// the clip, an arrow that follows the pancake, a title, a rank number and the channel mark.
//
//   node tools/build_reaction_demo.js        (replaces an earlier demo of the same name)
//
// A normal first cut uses far fewer reactions (the owner's rule: go light). This one shows each kind once.
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../server/lib/config.js';
import { readJson, writeJson } from '../server/lib/store.js';
import { createProject, projectDir, saveProject } from '../server/editor/projects.js';
import { loadReactions, warmReactionLeads } from '../server/editor/reactions.js';
import { loadCuts, loadSounds, warmLeads } from '../server/editor/sounds.js';
import { trackArrow } from '../server/editor/track.js';
import * as M from '../web/editor/model.js';
import { pickPairSound, pickReactions } from '../web/editor/rank.js';

const ID = 'pancake_reactions_demo';
const dir = projectDir(ID);
for (const f of ['project.json', 'baseline.json']) if (fs.existsSync(path.join(dir, f))) fs.renameSync(path.join(dir, f), path.join(dir, `${f}.old`));

const layout = readJson(path.join(cfg.dataDir, 'layout.json'), {});
await warmReactionLeads();
const reactions = loadReactions().items;
await warmLeads();
const sounds = loadSounds().sounds;
const cuts = loadCuts();
const r3 = (v) => Math.round(v * 1000) / 1000;

const p = await createProject({ id: ID, name: 'Pancake flip (reactions demo)', format: 'ranking', channel: 'unreal', clips: ['ig_Dca4OM5smvy'] });
M.normalizeProject(p);
const clip = M.videoTrack(p).items[0];
clip.gain_db = -2; // the clip's own sound (they are talking) stays on

function reactionItem(r, { start, place, dur, slot }) {
  const isClip = r.kind === 'clip';
  const hasAudio = isClip && r.has_sound !== 'mute';
  const sound = isClip && hasAudio && (r.audio === 'keep' || (r.audio === 'either' && r.has_sound === 'sound'));
  const it = {
    id: M.newId('r'),
    type: 'reaction',
    reaction: r.id,
    kind: r.kind,
    src: r.src,
    ...(r.alpha ? { alpha: r.alpha } : {}),
    still: r.still,
    mw: r.width || 1920,
    mh: r.height || 1080,
    ...(isClip ? { media_dur: r.seconds, media_has_audio: hasAudio } : {}),
    start: r3(start),
    in: place === 'over' && r.alpha ? r.lead || 0 : 0, // a see-through clip starts where something shows
    dur: r3(dur ?? (isClip ? Math.min(r.seconds - (place === 'over' && r.alpha ? r.lead || 0 : 0), 3.5) : 1.5)),
    place,
    sound,
    gain_db: -3,
    slot,
  };
  if (place === 'over') {
    const b = M.defaultBox(layout, it.mw, it.mh);
    it.box = r.alpha ? M.refitBox({ ...b, w: Math.round(b.w * 1.25), x: b.x - Math.round(b.w * 0.25) }, it.mw, it.mh) : b;
  }
  return it;
}

function pairSound(it, r) {
  const s = pickPairSound({ sounds, when: it.slot.when, reactionWhen: r.when });
  if (!s) return null;
  const lead = s.lead && s.lead < s.seconds - 0.1 ? s.lead : 0;
  const cut = cuts[s.file];
  const item = {
    id: M.newId('a'), type: 'audio', sound: s.file, src: `sfx:${s.file}`, srcDur: s.seconds, start: it.start,
    in: cut ? cut.in : lead, out: cut ? cut.out : s.seconds, ...(cut ? { max_out: cut.out } : {}), gain_db: -6, fade_out: 0.15,
    pair_of: it.id, slot: { when: it.slot.when, moment: `The sound for ${r.name}`, alts: [], picked_by: 'claude' },
  };
  p.tracks.find((t) => t.id === 'sfx').items.push(item);
  it.pair = item.id;
  return s;
}

const why = (r, when) => {
  const tags = r.when.filter((t) => when.some((w) => w.toLowerCase() === t.toLowerCase()));
  return tags.length ? `Shares ${tags.join(', ')}` : '';
};
function choose({ when, place, kind, preferSeeThrough = false, exclude = [] }) {
  let found = pickReactions({ reactions, when, place, kind, exclude });
  if (preferSeeThrough && found.some((r) => r.alpha)) found = [...found.filter((r) => r.alpha), ...found.filter((r) => !r.alpha)];
  if (!found.length) throw new Error(`Nothing fits ${when.join(', ')} (${place})`);
  const [best, ...rest] = found;
  return { best, alts: rest.slice(0, 4).map((r) => ({ reaction: r.id, why: why(r, when) })) };
}

const picked = [];
// 1. over the build-up: he is about to flip, sure of himself (a see-through green-screen cut-out)
{
  const when = ['Overconfidence', 'Pre-Fail', 'Build-up'];
  const { best, alts } = choose({ when, place: 'over', kind: 'clip', preferSeeThrough: true });
  const it = reactionItem(best, { start: 2.2, place: 'over', dur: Math.min(best.seconds - (best.alpha ? best.lead || 0 : 0), 2.4), slot: { when, moment: 'He is about to flip the pancake, sure of himself', alts, picked_by: 'claude' } });
  M.overlayTrack(p).items.push(it);
  if (!it.sound) pairSound(it, best);
  picked.push({ moment: it.slot.moment, reaction: best, it });
}
// 2. on the fail: a meme picture over the clip, with a sound picked by the same tags
{
  const when = ['Shock', 'Disappointing Surprise', 'Fail aftermath'];
  const { best, alts } = choose({ when, place: 'over', kind: 'image', exclude: picked.map((x) => x.reaction.id) });
  const it = reactionItem(best, { start: 5.5, place: 'over', dur: 1.4, slot: { when, moment: 'The pancake lands on the floor', alts, picked_by: 'claude' } });
  it.box = M.defaultBox(layout, it.mw, it.mh, 'top-left');
  M.overlayTrack(p).items.push(it);
  const s = pairSound(it, best);
  picked.push({ moment: it.slot.moment, reaction: best, it, sound: s });
}
// 3. after the clip: a full-screen punchline
{
  const when = ['Fail aftermath', 'Laugh', 'Funny fail aftermath'];
  const { best, alts } = choose({ when, place: 'after', exclude: picked.map((x) => x.reaction.id) });
  const it = reactionItem(best, { start: M.end(clip) - 0.01, place: 'over', dur: best.kind === 'clip' ? Math.min(best.seconds, 3) : 1.8, slot: { when, moment: 'Punchline after the clip: she loses it, so does the viewer', alts, picked_by: 'claude' } });
  M.overlayTrack(p).items.push(it);
  M.switchPlace(p, it.id, 'after');
  if (!it.sound) pairSound(it, best);
  picked.push({ moment: it.slot.moment, reaction: best, it });
}
// title and rank number
p.tracks.find((t) => t.id === 'text').items.push(
  { id: 't_title', type: 'text', start: 0, dur: r3(M.totalDuration(p)), text: 'Worst kitchen fails, ranked', style: 'title', anim: 'none' },
  { id: 't_rank', type: 'text', start: 0, dur: r3(M.end(clip)), text: '#1', style: 'rank' },
);
// an arrow on the pancake through the build-up; the tracker follows it
const arrow = { id: 'g_arrow', type: 'arrow', start: 2.0, dur: 2.6, size: 0.8, keys: [{ t: 0, x: 762, y: 1342, angle: 45 }] };
M.graphicsTrack(p).items.push(arrow);
saveProject(ID, p);
try {
  const r = await trackArrow(p, 'g_arrow', 2.0);
  arrow.keys = r.keys;
  console.log(`arrow: ${r.keys.length} positions${r.lost ? `, lost at ${r.lost.toFixed(2)} s` : ''}`);
} catch (err) {
  console.log(`arrow tracking failed: ${err.message}`);
}
saveProject(ID, p);
writeJson(path.join(dir, 'baseline.json'), p);
for (const x of picked) console.log(`${x.moment}\n  -> ${x.reaction.id} ${x.reaction.name} [${x.reaction.kind}${x.reaction.alpha ? ', see-through' : ''}] score ${x.reaction.score}, place ${x.it.place}, sound ${x.it.sound ? 'own' : 'off'}${x.it.pair ? `, paired: ${p.tracks.find((t) => t.id === 'sfx').items.find((s) => s.id === x.it.pair)?.sound}` : ''}\n  next best: ${x.it.slot.alts.map((a) => a.reaction).join(', ')}`);
console.log(`total ${M.totalDuration(p).toFixed(2)} s  ->  http://127.0.0.1:${cfg.port}/editor/?p=${ID}`);
