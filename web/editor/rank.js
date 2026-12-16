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
// The owner's rules: read all of an item's `when` tags together as one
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

// ---- swap lists: what the editor offers when he clicks a sound, a piece of music or a reaction ----
//
// Three buckets, never mixed: sound effects, music (a sound filed as music, or with "background music" in a tag),
// and reactions (clips and pictures together). His tags are free text: one idea is written many ways ("Slow paced
// background music", "slow background music") and most tags are used once, so a swap list compares words, not whole
// tags: lower case, punctuation off, common endings trimmed ("falling" = "fall"). A word nearly every item in the
// bucket has ("background", "music") counts for almost nothing; a rare one ("whoosh", "slip") counts most (inverse
// document frequency, worked out from the library as it is now, so new items and tags count at once). A tag that
// matches whole counts a little extra.
// Order: the picker's own runners-up first (alts), then every item that shares a real word with the moment, by how
// well it matches with his score as the tie-breaker; then the rest by his score; untagged sounds last.

// Small words, pronouns, and modifiers that say how much but not what ("big crash" is about the crash). Kept on
// purpose: slow, medium, fast, pre, post, mock and what, which carry meaning in his tags.
const STOP = new Set([
  ...['a', 'an', 'the', 'of', 'and', 'or', 'in', 'on', 'at', 'to', 'for', 'with', 'from', 'by', 'is', 'it', 'its', 'my', 'your'],
  ...['i', 'you', 'me', 'we', 'he', 'she', 'they', 'who', 'are', 'am', 'was', 'be', 'that', 'this'],
  ...['big', 'extreme', 'very', 'super', 'sudden', 'after', 'act'],
]);

/**
 * A word without its common ending, so "falls", "falling" and "fall" meet, and "confusion", "confused" and
 * "confusing", "disappointment" and "disappointed", "winning" and "win", "scared" and "scary". Crude on purpose:
 * the same on both sides.
 */
export function stem(word) {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3).replace(/([bdgmnprt])\1$/, '$1'); // winning = win
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2).replace(/([bdgmnprt])\1$/, '$1');
  else if (w.length > 4 && w.endsWith('es') && !/(ss|us)es$/.test(w)) w = w.slice(0, -1);
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 7 && w.endsWith('ment')) w = w.slice(0, -4);
  else if (w.length > 6 && /[st]ion$/.test(w)) w = w.slice(0, -3);
  if (w.length > 4 && (w.endsWith('e') || /[^aeiou]y$/.test(w))) w = w.slice(0, -1); // scare, scary = scar
  return w;
}

// letters, their marks (Hindi vowel signs) and numbers; NFC so an accent typed separately meets the accented letter
const tagKey = (t) => String(t).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** What tags say, as features: each whole tag ("#fail aftermath") and each of its words ("fail", "aftermath"). */
export function tagFeatures(tags) {
  const out = new Set();
  for (const t of tags || []) {
    const k = tagKey(t);
    if (!k) continue;
    out.add(`#${k}`);
    for (const w of k.split(' ')) if (w && !STOP.has(w)) out.add(stem(w));
  }
  return out;
}

export const SWAP = {
  phrase: 1.5, // a tag matching whole counts this much more than one of its words
  meaningful: 0.02, // below this an item shares only words nearly every item has: it does not "fit"
  named: 0.5, // a shared word must weigh this much for a tag to be named as a match, and an item fits only then
  score: 0.3, // how much his score (and what he has taught) moves an item among those that fit: a tie-breaker
};

/**
 * The swap list for one place: pool (the bucket, the current item left out), the moment's tags, the current item's
 * tags, his picker's alts (keys, in order) and each item's points (his score plus what he has taught).
 * Returns [{key, tier: 'next'|'fits'|'other'|'untagged', match: 0..1, points, hits: [its tags that matched]}].
 */
export function rankSwaps({ pool, keyOf, slotWhen = [], currentWhen = [], alts = [], pointsOf }) {
  // how rare each feature is in this bucket
  const df = new Map();
  for (const it of pool) for (const f of tagFeatures(it.when)) df.set(f, (df.get(f) || 0) + 1);
  const N = pool.length;
  const weight = (f) => Math.log((N + 1) / ((df.get(f) || 0) + 0.5)) * (f.startsWith('#') ? SWAP.phrase : 1);
  // the moment: its own tags count fully, the tags of the item there now half (fully when there is no moment). Only
  // words some item in the bucket has: a word nothing else has ("default track") cannot be matched, and would only
  // make every real match look small
  const query = new Map();
  const hasMoment = (slotWhen || []).length > 0;
  for (const f of tagFeatures(currentWhen)) if (df.has(f)) query.set(f, (hasMoment ? 0.5 : 1) * weight(f));
  for (const f of tagFeatures(slotWhen)) if (df.has(f)) query.set(f, weight(f));
  let qq = 0;
  for (const v of query.values()) qq += v * v;
  // match, 0..1: the mean of cosine (how much of both descriptions overlaps) and coverage, used for the line between
  // "fits" and the rest. cover, 0..1: how much of the moment the item covers, used for the order among those that
  // fit, so items matching the same tags tie and his score decides (not how few other tags they have)
  const matchOf = (tags) => {
    const c = tagFeatures(tags);
    if (!c.size || !qq) return { match: 0, cover: 0 };
    let dot = 0;
    let covered = 0;
    let cc = 0;
    for (const f of c) {
      const u = weight(f);
      cc += u * u;
      const v = query.get(f);
      if (v) {
        dot += v * u;
        covered += v * v;
      }
    }
    return dot ? { match: (dot / Math.sqrt(qq * cc) + covered / qq) / 2, cover: covered / qq } : { match: 0, cover: 0 };
  };
  const hitsOf = (tags) => (tags || []).filter((t) => [...tagFeatures([t])].some((f) => query.has(f) && weight(f) >= SWAP.named));

  const byKey = new Map(pool.map((it) => [keyOf(it), it]));
  const out = [];
  const used = new Set();
  for (const k of alts) {
    const it = byKey.get(k);
    if (!it || used.has(k)) continue;
    used.add(k);
    out.push({ key: k, tier: 'next', match: matchOf(it.when).match, points: pointsOf(it), hits: hitsOf(it.when) });
  }
  const rest = pool
    .filter((it) => !used.has(keyOf(it)))
    .map((it) => {
      const { match, cover } = matchOf(it.when);
      const hits = hitsOf(it.when);
      // it fits only when it shares a real word and can say which of its tags match
      const tier = !(it.when || []).length ? 'untagged' : match >= SWAP.meaningful && hits.length ? 'fits' : 'other';
      return { key: keyOf(it), tier, match, cover, points: pointsOf(it), hits: tier === 'fits' ? hits : [] };
    });
  // among the items that fit: how much of the moment each covers (against the best), his points as the tie-breaker
  const fits = rest.filter((r) => r.tier === 'fits');
  const best = Math.max(0, ...fits.map((r) => r.cover));
  const lo = Math.min(...rest.map((r) => r.points));
  const hi = Math.max(...rest.map((r) => r.points));
  for (const r of fits) r.rank = r.cover / best + SWAP.score * (hi > lo ? (r.points - lo) / (hi - lo) : 0);
  const order = { fits: 0, other: 1, untagged: 2 };
  rest.sort((a, b) => order[a.tier] - order[b.tier] || (a.tier === 'fits' ? b.rank - a.rank : b.points - a.points) || String(a.key).localeCompare(String(b.key)));
  for (const r of rest) {
    delete r.rank;
    delete r.cover;
  }
  return out.concat(rest);
}

/** The swap list for a sound or a piece of music: its own bucket only (kind), ranked as rankSwaps says. */
export function rankSoundSwaps({ sounds, kind, slot, current, learned }) {
  const cur = sounds.find((s) => s.file === current) || null;
  const pool = sounds.filter((s) => s.kind === kind && s.file !== current);
  return rankSwaps({
    pool,
    keyOf: (s) => s.file,
    slotWhen: slot?.when || [],
    currentWhen: cur?.when || [],
    alts: (slot?.alts || []).map((a) => a.sound),
    pointsOf: (s) => (s.score || 0) + learnedBoost(s.file, slot, learned),
  }).map((r) => ({ file: r.key, tier: r.tier, why: r.tier === 'next' ? slot?.alts?.find((a) => a.sound === r.key)?.why || '' : '', match: r.match, points: r.points, hits: r.hits }));
}

/**
 * The swap list for a placed reaction: clips and pictures together, only usable items (not removed, tagged) whose
 * place allows the slot, ranked as rankSwaps says.
 */
export function rankReactionSwaps({ reactions, slot, current, place, learned }) {
  const cur = reactions.find((r) => r.id === current) || null;
  // removed and untagged items never come back, even when given the raw library file
  const pool = reactions.filter((r) => !r.removed && r.when?.length && r.id !== current && placeAllows(r, place));
  return rankSwaps({
    pool,
    keyOf: (r) => r.id,
    slotWhen: slot?.when || [],
    currentWhen: cur?.when || [],
    alts: (slot?.alts || []).map((a) => a.reaction),
    pointsOf: (r) => r.score + learnedReactionBoost(r.id, slot, learned),
  }).map((r) => ({ id: r.key, tier: r.tier, why: r.tier === 'next' ? slot?.alts?.find((a) => a.reaction === r.key)?.why || '' : '', match: r.match, points: r.points, shared: r.hits.length, hits: r.hits }));
}
