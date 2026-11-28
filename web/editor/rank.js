// Order the sound library for one place in a reel: the next best sounds first, then everything else.
// Shared by the editor page and the server. No DOM, no Node APIs.
//
// Inputs
//   sounds   the library: [{file, name, kind: 'music'|'sfx', score, when: [...], ...}]
//   slot     what the place needs: {when: [tags from the library's own vocabulary], moment, alts: [{sound, why}]}
//            `alts` are the picker's own runners-up, already in order. They always come first.
//   current  the file now in that place (left out of the list)
//   learned  what the owner's past choices say (data/taste/learned.json), may be empty
//
// The owner's rule: his `when` tags describe the moment a sound is for and his `score` is how often to pick it.
// A sound with no tags has not been judged by him yet and goes last, marked as such.

const norm = (s) => String(s).trim().toLowerCase();

/** How much the owner's past choices move a sound up or down for this kind of moment. */
export function learnedBoost(file, slot, learned) {
  if (!learned) return 0;
  let boost = 0;
  const s = learned.sounds?.[file];
  if (s) boost += 5 * Math.min(3, s.picked || 0) - 5 * Math.min(3, s.replaced || 0) - 3 * Math.min(3, s.removed || 0) + 1 * Math.min(5, s.kept || 0);
  for (const tag of slot?.when || []) {
    const n = learned.when?.[norm(tag)]?.[file];
    if (n) boost += 6 * Math.max(-3, Math.min(3, n));
  }
  return boost;
}

/** 0..1: how much of the moment's tags and the sound's tags are shared. */
export function fit(slotWhen, soundWhen) {
  const a = new Set((slotWhen || []).map(norm));
  const b = new Set((soundWhen || []).map(norm));
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const t of a) if (b.has(t)) both++;
  return both / (a.size + b.size - both);
}

export function rankAlternatives({ sounds, kind, slot, current, learned }) {
  const pool = sounds.filter((s) => s.kind === kind && s.file !== current);
  const byFile = new Map(pool.map((s) => [s.file, s]));
  const used = new Set();
  const out = [];

  for (const alt of slot?.alts || []) {
    const s = byFile.get(alt.sound);
    if (!s || used.has(s.file)) continue;
    used.add(s.file);
    out.push({ file: s.file, tier: 'next', why: alt.why || '', fit: fit(slot.when, s.when), points: s.score });
  }

  const rest = pool
    .filter((s) => !used.has(s.file))
    .map((s) => {
      const f = fit(slot?.when, s.when);
      const tagged = (s.when || []).length > 0;
      const points = (s.score || 0) + learnedBoost(s.file, slot, learned);
      return { file: s.file, tier: !tagged ? 'untagged' : f > 0 ? 'fits' : 'other', why: '', fit: f, points };
    });
  const order = { fits: 0, other: 1, untagged: 2 };
  rest.sort((a, b) => order[a.tier] - order[b.tier] || (a.tier === 'fits' ? b.fit * 100 + b.points * 0.5 - (a.fit * 100 + a.points * 0.5) : b.points - a.points) || a.file.localeCompare(b.file));
  return out.concat(rest);
}

// ---- reactions (reaction library) ----
//
// The owner's rules (reaction_library/README.md): read all of an item's `when` tags together as one
// description of the moment, use it only where the moment fits, then weigh `score`. Never removed or untagged
// items (the server leaves those out). Its `place` must allow the slot: over, after, or both.

export const placeAllows = (r, place) => r.place === 'both' || r.place === place;

function shared(a, b) {
  const s = new Set((a || []).map(norm));
  let n = 0;
  for (const t of new Set((b || []).map(norm))) if (s.has(t)) n++;
  return n;
}

/**
 * The owner's rule in both libraries: an item's `when` tags are one description of the moment it is for, and one
 * shared tag is not a match. At least two of its tags must be in the moment; an item with a single tag fits when
 * that tag is. An untagged item never fits.
 */
export function fitsMoment(moment, tags) {
  const k = new Set((tags || []).map(norm)).size;
  return k > 0 && shared(moment, tags) >= Math.min(2, k);
}

/** How much the owner's past reaction choices move one up or down for this kind of moment. */
function learnedReactionBoost(id, slot, learned) {
  const L = learned?.reactions;
  if (!L) return 0;
  let boost = 0;
  const s = L.items?.[id];
  if (s) boost += 5 * Math.min(3, s.picked || 0) - 5 * Math.min(3, s.replaced || 0) - 3 * Math.min(3, s.removed || 0);
  for (const tag of slot?.when || []) {
    const n = L.when?.[norm(tag)]?.[id];
    if (n) boost += 6 * Math.max(-3, Math.min(3, n));
  }
  return boost;
}

/**
 * The ranked list of replacements for a placed reaction (the README's "Replacing a reaction"):
 * the picker's own runners-up first, then every other usable item whose place allows the slot, by how many tags
 * it shares with the moment and with the current item, then by fit, then by score. Clips and images mix.
 */
export function rankReactions({ reactions, slot, current, place, learned }) {
  const cur = reactions.find((r) => r.id === current) || null;
  // removed and untagged items never come back, even when given the raw library file
  const pool = reactions.filter((r) => !r.removed && r.when?.length && r.id !== current && placeAllows(r, place));
  const byId = new Map(pool.map((r) => [r.id, r]));
  const used = new Set();
  const out = [];
  for (const alt of slot?.alts || []) {
    const r = byId.get(alt.reaction);
    if (!r || used.has(r.id)) continue;
    used.add(r.id);
    out.push({ id: r.id, tier: 'next', why: alt.why || '', shared: shared(r.when, slot?.when) + shared(r.when, cur?.when), points: r.score });
  }
  const rest = pool
    .filter((r) => !used.has(r.id))
    .map((r) => {
      const withMoment = shared(r.when, slot?.when);
      const withCurrent = shared(r.when, cur?.when);
      const f = Math.max(fit(slot?.when, r.when), fit(cur?.when, r.when));
      return { id: r.id, tier: withMoment + withCurrent > 0 ? 'fits' : 'other', why: '', shared: withMoment + withCurrent, fit: f, points: r.score + learnedReactionBoost(r.id, slot, learned) };
    });
  rest.sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'fits' ? -1 : 1) || b.shared - a.shared || (b.fit || 0) - (a.fit || 0) || b.points - a.points || a.id.localeCompare(b.id));
  return out.concat(rest);
}

/**
 * Auto-pick for a moment: the usable items whose place allows the slot and whose tags, read together, fit the
 * moment (`fitsMoment`: never on one shared tag). Among those his rule decides: a higher score, plus what he has
 * taught, comes first; then more shared tags, then fit. `minFit` keeps it sparing: an item is only offered when
 * enough of its description matches the moment. Returns [] when nothing fits.
 */
export function pickReactions({ reactions, when, place, kind = null, learned, minFit = 0.2, exclude = [] }) {
  const skip = new Set(exclude);
  return reactions
    .filter((r) => !r.removed && r.when?.length && !skip.has(r.id) && placeAllows(r, place) && (!kind || r.kind === kind))
    .map((r) => ({ r, f: fit(when, r.when), n: shared(when, r.when), points: r.score + learnedReactionBoost(r.id, { when }, learned) }))
    .filter((x) => fitsMoment(when, x.r.when) && x.f >= minFit)
    .sort((a, b) => b.points - a.points || b.n - a.n || b.f - a.f || a.r.id.localeCompare(b.r.id))
    .map((x) => ({ ...x.r, fit: x.f, shared: x.n }));
}

/**
 * The sound to pair with a silent reaction (a picture, or a clip with its sound off): the best sound effect for
 * the moment by the sound library's own rule: only sounds whose tags, read together, fit (`fitsMoment`), in the
 * sound list's order of fit and score. Tries the moment's tags, then the moment and the reaction's own tags
 * together, both held to that rule. Returns the sound, or null when none fits (then nothing is attached).
 */
export function pickPairSound({ sounds, when, reactionWhen = [], learned, exclude = [] }) {
  const skip = new Set(exclude);
  for (const tags of [when, [...(when || []), ...(reactionWhen || [])]]) {
    const fitting = sounds.filter((s) => !skip.has(s.file) && fitsMoment(tags, s.when));
    const ranked = rankAlternatives({ sounds: fitting, kind: 'sfx', slot: { when: tags, alts: [] }, current: null, learned });
    const best = ranked.find((x) => x.tier === 'fits');
    if (best) return sounds.find((s) => s.file === best.file) || null;
  }
  return null;
}
