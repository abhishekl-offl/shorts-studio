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
