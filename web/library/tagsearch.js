// The tag filter's two questions: which tags match what is typed, and does a clip carry the picked tags.
// No DOM, so the tests can run it.
import { stem } from '../editor/rank.js';

const wordsOf = (s) => String(s).toLowerCase().split(/[\s#]+/).filter(Boolean);

/**
 * The tags that match what is typed, best first: the whole tag, then its start, then the start of any word in it,
 * then anywhere inside or another form of the word ("falling" finds "fall"). Every typed word has to match, in any
 * order. Equally good tags keep the order they came in. With nothing typed, every tag matches.
 */
export function searchTags(tags, typed, picked = []) {
  const words = wordsOf(typed);
  const whole = words.join(' ');
  const rank = (tag) => {
    const own = wordsOf(tag);
    const text = own.join(' ');
    if (text === whole) return 0;
    if (text.startsWith(whole)) return 1;
    if (words.every((w) => own.some((o) => o.startsWith(w)))) return 2;
    if (words.every((w) => own.some((o) => o.includes(w) || stem(o) === stem(w)))) return 3;
    return null;
  };
  return tags
    .filter((t) => !picked.includes(t.tag))
    .map((t) => ({ t, r: rank(t.tag) }))
    .filter((x) => x.r !== null)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.t);
}

/** Does a clip with these tags pass? 'all': it has every picked tag. 'any': it has at least one. */
export function hasTags(own, picked, mode) {
  if (!picked.length) return true;
  const has = (t) => (own || []).includes(t);
  return mode === 'any' ? picked.some(has) : picked.every(has);
}
