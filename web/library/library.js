// Clip library page: browse the clips, change their labels, give details to new ones, see which clips carry someone
// else's watermark, which are made with AI and which videos already use them, and pick clips to copy their ids for
// Claude or to start a reel.
import { hasTags, searchTags } from './tagsearch.js';

const $ = (s) => document.querySelector(s);

function h(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
}

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).catch(() => {
    throw new Error('Shorts Studio is not running. Start it again.');
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `That did not work (${res.status}).`);
  return data;
}

const clock = (s) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const tidyTag = (t) => String(t).trim().replace(/^#+/, '').replace(/\s+/g, ' ').toLowerCase().slice(0, 40);
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const fileName = (rel) => String(rel || '').split('/').pop();

const S = { clips: [], cats: [], scoreMax: 10, tags: [], projects: null, usedBy: new Map(), selecting: false, picked: [], f: { cat: '', tags: [], tagMode: 'all', min: 0, mark: '', q: '', sort: 'new' } };
const catName = (id) => S.cats.find((c) => c.id === id)?.name || 'No category';
const byId = (id) => S.clips.find((c) => c.id === id);

let toastTimer;
function toast(text, kind = 'good') {
  document.querySelector('.toast')?.remove();
  document.body.append(h('div', { class: `toast ${kind}`, text }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => document.querySelector('.toast')?.remove(), kind === 'bad' ? 6000 : 2600);
}
async function copyText(text, said) {
  try {
    await navigator.clipboard.writeText(text);
    return toast(said || 'Copied.');
  } catch {
    // where the clipboard API is not allowed, the older way still copies during the click
    const box = h('textarea', { style: 'position:fixed;left:0;top:0;opacity:0' });
    box.value = text;
    document.body.append(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    if (ok) return toast(said || 'Copied.');
  }
  toast(`Could not copy. Copy it by hand: ${text}`, 'bad');
}

// ---------------------------------------------------------------- watermark labels
/** {state, short, long} for a clip's watermark check. state: none, found, unsure, checking, unchecked. */
function markLabel(c) {
  const wm = c.watermark;
  const what = (wm?.items || [])
    .filter((i) => i.kind !== 'caption')
    .map((i) => (i.kind === 'logo' ? 'a small logo' : i.text))
    .filter(Boolean);
  const mine = wm?.by === 'owner';
  if (!wm || wm.status === 'unchecked') return { state: 'unchecked', short: 'Not checked', long: wm?.error ? `Not checked yet (the last try failed: ${wm.error})` : 'Not checked yet. It is checked in the background.' };
  if (wm.status === 'checking') return { state: 'checking', short: 'Checking', long: 'Checking for watermarks now.' };
  if (wm.status === 'none') return { state: 'none', short: mine ? 'No watermark (you said)' : 'No watermark', long: mine ? 'You said it has no watermark.' : 'No watermark found.' };
  if (wm.status === 'found') {
    const list = what.length ? what.join(', ') : '';
    return { state: 'found', short: mine ? 'Watermark (you said)' : `Watermark${list ? `: ${list}` : ''}`, long: mine ? `You said it has a watermark.${list ? ` The check saw: ${list}.` : ''}` : `Watermark: ${(wm.items || []).filter((i) => i.kind !== 'caption').map((i) => (i.kind === 'logo' ? `a small logo (${i.where})` : `${i.text} (${i.where})`)).join('; ')}` };
  }
  return { state: 'unsure', short: 'Maybe a watermark', long: `Maybe a watermark: ${(wm.items || []).map((i) => (i.kind === 'logo' ? `a small logo (${i.where})` : `${i.text} (${i.where})`)).join('; ')}. Have a look and tell it yes or no.` };
}
const markGroup = (c) => {
  const s = markLabel(c).state;
  return s === 'checking' ? 'unchecked' : s;
};

// ---------------------------------------------------------------- AI labels
/**
 * {state, short, long} for whether a clip is made with AI. state: ai, real, maybe, unchecked. Claude judges from the
 * frames (node cli.js ai); his word wins.
 */
function aiLabel(c) {
  const a = c.ai;
  const mine = a?.by === 'owner';
  if (a?.status === 'ai') return { state: 'ai', short: 'AI', long: mine ? 'You said it is made with AI.' : `Claude: made with AI. ${a.why}` };
  if (a?.status === 'real') return { state: 'real', short: 'Not AI', long: mine ? 'You said it is not AI.' : `Claude: real footage. ${a.why}` };
  if (a?.status === 'unsure') return { state: 'maybe', short: 'Maybe AI', long: `Claude is not sure. ${a.why}` };
  return { state: 'unchecked', short: 'AI not checked', long: 'Not checked for AI yet. Ask Claude to check it, or answer it yourself.' };
}

// ---------------------------------------------------------------- the videos a clip is in
/** File in the clip library -> the projects that show it, newest first (the order /api/projects gives). */
function usage(projects) {
  const by = new Map();
  for (const p of projects) for (const f of p.clips || []) by.set(f, [...(by.get(f) || []), p]);
  return by;
}

// ---------------------------------------------------------------- the label form (category, tags, score, note)
function labelForm(start, { note = false } = {}) {
  const v = { category: start.category || null, tags: [...(start.tags || [])], score: start.score || null, note: start.note || '' };
  const catsHead = h('h3', { text: 'Category' });
  const catsEl = h('div', { class: 'cats' });
  const input = h('input', { type: 'text', placeholder: 'Type a tag, then Enter', autocomplete: 'off', spellcheck: 'false', 'data-tags': '1' });
  const tagBox = h('div', { class: 'tagbox', onclick: () => input.focus() }, input);
  const sugg = h('div', { class: 'sugg' });
  const scoreHead = h('h3', { text: 'Score' });
  const scoresEl = h('div', { class: 'scores' });
  const noteEl = note ? h('textarea', { class: 'input', rows: '2', placeholder: 'A note for yourself' }) : null;
  if (noteEl) noteEl.value = v.note;

  const setCategory = (id) => {
    v.category = id;
    catsHead.classList.remove('miss');
    drawCats();
  };
  const setScore = (n) => {
    v.score = n;
    scoreHead.classList.remove('miss');
    drawScores();
  };
  const drawCats = () =>
    catsEl.replaceChildren(
      ...S.cats.map((c) => h('button', { type: 'button', class: `chip${v.category === c.id ? ' on' : ''}`, title: c.hint || '', onclick: () => setCategory(c.id) }, c.key ? h('kbd', { text: c.key }) : null, c.name)),
    );
  const drawScores = () => {
    scoresEl.style.gridTemplateColumns = `repeat(${S.scoreMax}, 1fr)`;
    scoresEl.replaceChildren(...Array.from({ length: S.scoreMax }, (_, i) => h('button', { type: 'button', class: `btn${v.score === i + 1 ? ' on' : ''}`, text: String(i + 1), onclick: () => setScore(i + 1) })));
  };
  const drawSugg = () => {
    const typed = tidyTag(input.value);
    const pool = S.tags.map((t) => t.tag).filter((t) => !v.tags.includes(t));
    const list = typed ? [...pool.filter((t) => t.startsWith(typed)), ...pool.filter((t) => !t.startsWith(typed) && t.includes(typed))] : pool;
    sugg.replaceChildren(...list.slice(0, 10).map((t) => h('button', { type: 'button', text: t, onclick: () => add(t) })));
  };
  const drawTags = () => {
    for (const chip of [...tagBox.querySelectorAll('.tag')]) chip.remove();
    for (const t of v.tags) input.before(h('span', { class: 'tag' }, t, h('button', { type: 'button', text: '×', title: 'Remove', onclick: () => ((v.tags = v.tags.filter((x) => x !== t)), drawTags()) })));
    drawSugg();
  };
  function add(raw) {
    for (const part of String(raw).split(',')) {
      const t = tidyTag(part);
      if (t && !v.tags.includes(t) && v.tags.length < 12) v.tags.push(t);
    }
    input.value = '';
    drawTags();
  }
  input.addEventListener('input', drawSugg);
  input.addEventListener('keydown', (e) => {
    if (e.key === ',' || (e.key === 'Enter' && tidyTag(input.value))) {
      e.preventDefault();
      e.stopPropagation(); // Enter with a word adds the tag; Enter on an empty box saves (handled by the window)
      add(input.value);
    } else if (e.key === 'Backspace' && !input.value && v.tags.length) {
      v.tags.pop();
      drawTags();
    }
  });
  drawCats();
  drawTags();
  drawScores();

  return {
    el: h('div', {}, catsHead, catsEl, h('h3', { text: 'Tags' }), tagBox, sugg, scoreHead, scoresEl, noteEl ? h('h3', { text: 'Note' }) : null, noteEl),
    setCategory,
    setScore,
    focusTags: () => input.focus(),
    /** The labels as they stand, unsaved changes included (a tag still being typed too), to carry across a redraw. */
    values() {
      if (tidyTag(input.value)) add(input.value);
      return { category: v.category, tags: [...v.tags], score: v.score, ...(noteEl ? { note: noteEl.value } : {}) };
    },
    /** The labels as they stand, or null (with the missing part marked) if category or score is not set. */
    read() {
      if (tidyTag(input.value)) add(input.value);
      catsHead.classList.toggle('miss', !v.category);
      scoreHead.classList.toggle('miss', !v.score);
      if (!v.category || !v.score) return null;
      return { category: v.category, tags: v.tags, score: v.score, ...(noteEl ? { note: noteEl.value } : {}) };
    },
  };
}

/**
 * Keys while a label form is on screen: a letter picks the category, 1 to 9 and 0 pick the score, / goes to the
 * tags box, Enter saves. Typing in a box is left alone.
 */
let formKeys = null;
function useFormKeys(form, onEnter) {
  formKeys = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    const t = e.target;
    const typing = t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !t.dataset.tags) || t.isContentEditable);
    const inTags = t?.dataset?.tags;
    if (typing) return;
    if (e.key === 'Enter') {
      if (t?.tagName === 'BUTTON' || t?.tagName === 'A') return; // a focused button gets its own click
      e.preventDefault();
      return onEnter();
    }
    if (inTags) return;
    if (e.key === '/') {
      e.preventDefault();
      return form.focusTags();
    }
    if (/^[0-9]$/.test(e.key)) {
      const n = e.key === '0' ? 10 : Number(e.key);
      if (n <= S.scoreMax) {
        e.preventDefault();
        form.setScore(n);
      }
      return;
    }
    const cat = e.key.length === 1 && S.cats.find((c) => c.key === e.key.toLowerCase());
    if (cat) {
      e.preventDefault();
      form.setCategory(cat.id);
    }
  };
}
addEventListener('keydown', (e) => {
  if (!modal.hidden && formKeys) formKeys(e);
});

// ---------------------------------------------------------------- filters and grid
function shown() {
  const { cat, tags, tagMode, min, mark, q, sort } = S.f;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = S.clips.filter((c) => {
    if (cat && c.category !== cat) return false;
    if (!hasTags(c.tags, tags, tagMode)) return false;
    if (min && (c.score || 0) < min) return false;
    if (mark && markGroup(c) !== mark) return false;
    if (!words.length) return true;
    const hay = [c.id, fileName(c.file), c.note, catName(c.category), ...(c.tags || [])].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const by = {
    new: (a, b) => String(b.saved_at).localeCompare(String(a.saved_at)),
    score: (a, b) => (b.score || 0) - (a.score || 0) || String(b.saved_at).localeCompare(String(a.saved_at)),
    short: (a, b) => (a.media?.duration || 0) - (b.media?.duration || 0),
  };
  return list.sort(by[sort]);
}

function drawFilters() {
  const count = (fn) => S.clips.filter(fn).length;
  const fill = (sel, options, value) => {
    sel.replaceChildren(...options.map(([val, text]) => h('option', { value: val, text })));
    sel.value = [...sel.options].some((o) => o.value === String(value)) ? String(value) : '';
  };
  fill($('#f-cat'), [['', `All categories (${S.clips.length})`], ...S.cats.map((c) => [c.id, `${c.name} (${count((x) => x.category === c.id)})`])], S.f.cat);
  drawTagFilter();
  fill($('#f-min'), [['', 'Any score'], ...Array.from({ length: S.scoreMax - 1 }, (_, i) => S.scoreMax - i).map((n) => [String(n), n === S.scoreMax ? `${n} only` : `${n} and up`])], S.f.min || '');
  fill(
    $('#f-mark'),
    [
      ['', 'Any watermark state'],
      ['none', `No watermark (${count((c) => markGroup(c) === 'none')})`],
      ['found', `Has a watermark (${count((c) => markGroup(c) === 'found')})`],
      ['unsure', `Maybe a watermark (${count((c) => markGroup(c) === 'unsure')})`],
      ['unchecked', `Not checked yet (${count((c) => markGroup(c) === 'unchecked')})`],
    ],
    S.f.mark,
  );
}

// ---------------------------------------------------------------- the tag filter: type to search the tags, pick several
const tagInput = $('#f-tag');
const tagList = $('#f-taglist');
let tagAt = -1; // the row of the open list that Enter picks, -1 for none

function setTags(tags) {
  S.f.tags = tags;
  drawTagFilter();
  drawGrid();
}

function drawTagFilter() {
  for (const chip of document.querySelectorAll('#f-tags .tag')) chip.remove();
  for (const t of S.f.tags) tagInput.before(h('span', { class: 'tag' }, t, h('button', { type: 'button', text: '×', title: `Remove ${t}`, onclick: () => setTags(S.f.tags.filter((x) => x !== t)) })));
  tagInput.placeholder = S.f.tags.length ? 'Add another tag' : 'Search tags';
  $('#f-tagmode').hidden = S.f.tags.length < 2;
  if (!tagList.hidden) openTagList();
}

function openTagList() {
  const found = searchTags(S.tags, tagInput.value, S.f.tags);
  tagAt = Math.min(tagAt, found.length - 1);
  tagList.replaceChildren(
    ...found.map((t, i) =>
      // on mouse down, not click, so the box keeps the cursor and the next tag can be typed at once
      h('div', { class: `opt${i === tagAt ? ' on' : ''}`, id: `f-tag-${i}`, role: 'option', 'aria-selected': String(i === tagAt), onmousedown: (e) => (e.preventDefault(), pickTag(t.tag)) }, h('span', { text: t.tag }), h('span', { class: 'n', text: String(t.count) })),
    ),
  );
  if (!found.length) tagList.append(h('div', { class: 'none', text: tagInput.value.trim() ? 'No tag matches that.' : 'No tags to pick.' }));
  tagList.hidden = false;
  tagInput.setAttribute('aria-expanded', 'true');
  tagInput.setAttribute('aria-activedescendant', tagAt < 0 ? '' : `f-tag-${tagAt}`);
  tagList.children[tagAt]?.scrollIntoView({ block: 'nearest' });
  return found;
}

function pickTag(tag) {
  tagInput.value = '';
  tagAt = -1;
  setTags([...S.f.tags, tag]);
}

tagInput.addEventListener('focus', openTagList);
tagInput.addEventListener('input', () => {
  tagAt = tagInput.value.trim() ? 0 : -1; // Enter picks the best match once something is typed
  openTagList();
});
tagInput.addEventListener('blur', () => {
  tagInput.value = ''; // only picked tags filter, so nothing half typed stays behind
  tagAt = -1;
  tagList.hidden = true;
  tagInput.setAttribute('aria-expanded', 'false');
});
tagInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    tagAt = Math.max(0, tagAt + (e.key === 'ArrowDown' ? 1 : -1));
    openTagList();
  } else if (e.key === 'Enter') {
    const t = openTagList()[tagAt];
    if (t) pickTag(t.tag);
  } else if (e.key === 'Backspace' && !tagInput.value && S.f.tags.length) setTags(S.f.tags.slice(0, -1));
  else if (e.key === 'Escape') tagInput.blur();
});

function card(c) {
  const mark = markLabel(c);
  const ai = aiLabel(c);
  const used = S.projects ? S.usedBy.get(c.file) || [] : null; // null: the project list could not be read
  const pickNo = S.picked.indexOf(c.id) + 1;
  const open = () => (S.selecting ? togglePick(c) : openClip(c));
  return h(
    'div',
    {
      class: `clip${pickNo ? ' sel' : ''}${c.missing ? ' gone' : ''}`,
      role: 'button',
      tabindex: '0',
      title: S.selecting ? (pickNo ? 'Click to take it out' : 'Click to add it to the reel') : 'Open',
      onclick: open,
      onkeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          open();
        }
      },
    },
    h(
      'div',
      { class: 'pic' },
      c.thumb_url ? h('img', { src: c.thumb_url, alt: '', loading: 'lazy' }) : null,
      h('div', { class: 'tl' }, c.score ? h('span', { class: 'badge score', text: String(c.score) }) : null, h('span', { class: `badge ai-badge ${ai.state}`, title: ai.long, text: ai.short })),
      c.media?.duration ? h('span', { class: 'badge len', text: clock(c.media.duration) }) : null,
      h('span', { class: `badge mark ${mark.state}`, title: mark.long, text: mark.short }),
      pickNo ? h('span', { class: 'pickno', text: String(pickNo) }) : S.selecting ? h('span', { class: 'pickno empty' }) : null,
      c.needs_details ? h('span', { class: 'flag', text: 'Needs details' }) : null,
      c.missing ? h('span', { class: 'flag gone', text: 'File missing' }) : null,
    ),
    h(
      'div',
      { class: 'meta' },
      h('div', { class: 'cat', text: c.category ? catName(c.category) : 'No category yet' }),
      h('div', { class: 'who', text: fileName(c.file) }),
      h('div', { class: 'tags', text: (c.tags || []).join(', ') }),
      h(
        'div',
        { class: 'used', title: used?.length ? 'The videos this clip is in' : '' },
        !used
          ? null
          : used.length
            ? used.map((p) => h('span', { class: 'u', title: p.channel_name ? `${p.short} (${p.channel_name})` : p.name }, p.mark ? h('img', { src: p.mark, alt: '', class: p.channel || '' }) : null, h('span', { class: 't', text: p.short })))
            : h('span', { class: 'none', text: 'Not used yet' }),
      ),
      h(
        'div',
        { class: 'idrow' },
        h('code', { text: c.id, title: 'The clip id. Use it when you ask Claude for a reel.' }),
        h('button', {
          type: 'button',
          class: 'copy',
          text: 'Copy',
          title: 'Copy the clip id',
          onclick: (e) => {
            e.stopPropagation();
            copyText(c.id, `Copied ${c.id}`);
          },
        }),
      ),
    ),
  );
}

function drawGrid() {
  const list = shown();
  $('#count').textContent = list.length === S.clips.length ? `${list.length} ${list.length === 1 ? 'clip' : 'clips'}` : `${list.length} of ${S.clips.length} clips`;
  $('#grid').replaceChildren(...list.map(card));
  $('#grid').classList.toggle('selecting', S.selecting);
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.textContent = S.clips.length ? 'No clips match these filters.' : 'No clips yet. Drop video files into the clip folder and they show up here.';
  drawNeeds();
  drawPickbar();
}

function drawNeeds() {
  const need = S.clips.filter((c) => c.needs_details && !c.missing);
  $('#needs').hidden = !need.length;
  $('#needs-text').textContent = need.length === 1 ? '1 clip needs details: a category and a score.' : `${need.length} clips need details: a category and a score.`;
}

// what the page shows of each clip, and which projects use which files: a change in either redraws the page
const SIG = (list, projects) =>
  list.map((c) => [c.id, c.updated_at, c.watermark?.status, c.watermark?.by, JSON.stringify(c.ai ?? null), c.missing ? 1 : 0, c.needs_details ? 1 : 0].join(':')).join('|') +
  '#' +
  (projects || []).map((p) => [p.id, p.short, p.mark, ...(p.clips || [])].join(':')).join('|');
// The editor half may be missing or stopped, or a project file unreadable: then null, and the page keeps the last
// list it read (or, before any, shows no "used in" row at all rather than a false "Not used yet").
const projectsNow = () => api('GET', '/api/projects').then((list) => (Array.isArray(list) ? list : null), () => null);
let lastSig = '';
async function load() {
  const [cats, clips, tags, projects] = await Promise.all([api('GET', '/api/categories'), api('GET', '/api/clips'), api('GET', '/api/tags'), projectsNow()]);
  S.cats = cats.categories || [];
  S.scoreMax = cats.score_max || 10;
  S.clips = clips.clips || [];
  S.tags = tags.tags || [];
  if (projects) {
    S.projects = projects;
    S.usedBy = usage(projects);
  }
  S.picked = S.picked.filter((id) => byId(id) && !byId(id).missing);
  lastSig = SIG(S.clips, S.projects);
  drawFilters();
  drawGrid();
}

// New files in the folder, finished checks and the like show up by themselves.
async function poll() {
  try {
    const st = await api('GET', '/api/library/status');
    const c = st.checks || {};
    $('#checks').textContent = c.running ? `Checking for watermarks${c.waiting ? ` (${c.waiting + 1} to go)` : ''}.` : '';
    if (!modal.hidden || document.hidden) return;
    const [{ clips }, projects] = await Promise.all([api('GET', '/api/clips'), projectsNow()]);
    if (SIG(clips, projects || S.projects) !== lastSig) await load();
  } catch {
    /* Shorts Studio stopped: the next poll tries again */
  }
}

// ---------------------------------------------------------------- windows on top of the page
const modal = $('#modal');
function closeModal() {
  modal.hidden = true;
  modal.replaceChildren();
  formKeys = null;
}
modal.addEventListener('click', (e) => {
  if (e.target === modal) closeModal();
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.hidden) closeModal();
});

function preview(c) {
  if (c.missing) return h('div', { class: 'gone-box', text: `The file is missing: ${fileName(c.file)} is not in the clip folder any more. Put it back with the same name and it comes back here.` });
  const isImage = /\.(jpe?g|png)$/i.test(c.file);
  return isImage ? h('img', { src: c.media_url, alt: '', style: 'width:100%;border-radius:8px' }) : h('video', { src: c.media_url, controls: true, loop: true, autoplay: true, playsinline: true });
}

function markSection(c, after) {
  const mark = markLabel(c);
  const set = async (answer) => {
    try {
      await api('PATCH', `/api/clips/${encodeURIComponent(c.id)}`, { watermark: answer });
      toast(answer === 'auto' ? 'The check decides again.' : 'Saved.');
      await load();
      after(byId(c.id));
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  const mine = c.watermark?.by === 'owner';
  return h(
    'div',
    { class: 'marks' },
    h('h3', { text: 'Watermark' }),
    h('div', { class: `marktext ${mark.state}`, text: mark.long }),
    c.watermark?.file_changed_at && mine ? h('div', { class: 'facts', text: 'You answered this before the file was changed.' }) : null,
    h(
      'div',
      { class: 'row wrap' },
      h('button', { type: 'button', class: `btn small${mine && c.watermark.status === 'found' ? ' on' : ''}`, text: 'Yes, it has a watermark', onclick: () => set('yes') }),
      h('button', { type: 'button', class: `btn small${mine && c.watermark.status === 'none' ? ' on' : ''}`, text: 'No watermark', onclick: () => set('no') }),
      mine ? h('button', { type: 'button', class: 'btn small ghost', text: 'Let the check decide', onclick: () => set('auto') }) : null,
      c.missing
        ? null
        : h('button', {
            type: 'button',
            class: 'btn small ghost',
            text: 'Check again',
            onclick: async () => {
              try {
                await api('POST', `/api/clips/${encodeURIComponent(c.id)}/check`);
                toast('Checking. It takes a few seconds.');
                setTimeout(async () => {
                  await load();
                  // only if this clip's window is still the one on screen, and from its form as it is now
                  if (openWin?.id === c.id && modal.firstChild === openWin.el) openWin.redraw(byId(c.id));
                }, 6000);
              } catch (err) {
                toast(err.message, 'bad');
              }
            },
          }),
    ),
  );
}

function aiSection(c, after) {
  const ai = aiLabel(c);
  const mine = c.ai?.by === 'owner';
  const said = mine ? c.ai.claude : null;
  const set = async (answer) => {
    try {
      await api('PATCH', `/api/clips/${encodeURIComponent(c.id)}`, { ai: answer });
      toast(answer !== 'auto' ? 'Saved your answer.' : said ? "Claude's answer counts again." : 'Cleared. The clip counts as not checked for AI again.');
      await load();
      after(byId(c.id));
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  return h(
    'div',
    { class: 'marks' },
    h('h3', { text: 'Made with AI?' }),
    h('div', { class: `aitext ${ai.state}`, text: ai.long }),
    said ? h('div', { class: 'facts', text: `Claude said: ${{ ai: 'made with AI', real: 'real footage', unsure: 'not sure' }[said.status] || said.status}. ${said.why}` }) : null,
    h(
      'div',
      { class: 'row wrap' },
      h('button', { type: 'button', class: `btn small${mine && c.ai.status === 'ai' ? ' on' : ''}`, text: 'Yes, made with AI', onclick: () => set('yes') }),
      h('button', { type: 'button', class: `btn small${mine && c.ai.status === 'real' ? ' on' : ''}`, text: 'Not AI', onclick: () => set('no') }),
      mine ? h('button', { type: 'button', class: 'btn small ghost', text: said ? "Use Claude's answer" : 'Clear my answer', onclick: () => set('auto') }) : null,
    ),
  );
}

let openWin = null; // the clip window on screen: {id, el, redraw}
function openClip(c) {
  if (!c) return closeModal();
  const form = labelForm(c, { note: true });
  // after a watermark or AI answer: the window again, with the label changes he has not saved yet kept
  const redraw = (fresh) => openClip(fresh && { ...fresh, ...form.values() });
  const m = c.media || {};
  const save = async () => {
    const labels = form.read();
    if (!labels) return toast('Pick a category and a score first.', 'bad');
    try {
      await api('PATCH', `/api/clips/${encodeURIComponent(c.id)}`, labels);
      closeModal();
      toast('Saved.');
      await load();
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  const trashBtn = h('button', {
    class: 'btn danger',
    text: 'Move to trash',
    onclick: async () => {
      if (!trashBtn.dataset.sure) {
        trashBtn.dataset.sure = '1';
        trashBtn.textContent = 'Click again to move it to trash';
        return;
      }
      try {
        await api('POST', `/api/clips/${encodeURIComponent(c.id)}/trash`);
        closeModal();
        toast('Moved to the trash folder.');
        await load();
      } catch (err) {
        toast(err.message, 'bad');
      }
    },
  });
  modal.replaceChildren(
    h(
      'div',
      { class: 'sheet' },
      preview(c),
      h(
        'div',
        { class: 'side' },
        h('h2', { text: fileName(c.file) }),
        h('div', { class: 'facts' }, h('code', { text: c.id }), ' ', h('button', { type: 'button', class: 'copy', text: 'Copy id', onclick: () => copyText(c.id, `Copied ${c.id}`) })),
        h('div', { class: 'facts', text: [clock(m.duration), m.width ? `${m.width} x ${m.height}` : '', m.bytes ? `${(m.bytes / 1048576).toFixed(1)} MB` : '', `added ${day(c.saved_at)}`, c.file_changed_at ? `file changed ${day(c.file_changed_at)}` : ''].filter(Boolean).join(' · ') }),
        markSection(c, redraw),
        aiSection(c, redraw),
        form.el,
        h(
          'div',
          { class: 'buttons row wrap' },
          h('button', { class: 'btn primary', text: 'Save changes', onclick: save }),
          c.missing ? null : h('button', { class: 'btn', text: 'Show in Finder', onclick: () => api('POST', '/api/reveal', { id: c.id }).catch((err) => toast(err.message, 'bad')) }),
          trashBtn,
          h('button', { class: 'btn ghost', text: 'Close', onclick: closeModal }),
        ),
        h('div', { class: 'hint', text: 'Keys: a letter picks the category, 1 to 9 and 0 pick the score, / goes to tags, Enter saves, Esc closes.' }),
      ),
    ),
  );
  useFormKeys(form, save);
  modal.hidden = false;
  openWin = { id: c.id, el: modal.firstChild, redraw };
}

// ---------------------------------------------------------------- clips that need details (dropped in by hand)
function openDetails(ids, i = 0) {
  const list = ids.filter((id) => byId(id)?.needs_details && !byId(id)?.missing);
  if (!list.length) {
    closeModal();
    return toast('All clips have their details.');
  }
  const k = Math.min(i, list.length - 1);
  const c = byId(list[k]);
  const form = labelForm(c);
  const save = async () => {
    const labels = form.read();
    if (!labels) return toast('Pick a category and a score first.', 'bad');
    try {
      await api('PATCH', `/api/clips/${encodeURIComponent(c.id)}`, labels);
      await load();
      toast('Saved.');
      openDetails(list, k); // the saved one drops out of the list, so the same place is the next clip
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  modal.replaceChildren(
    h(
      'div',
      { class: 'sheet' },
      preview(c),
      h(
        'div',
        { class: 'side' },
        h('h2', { text: `Add details (${k + 1} of ${list.length})` }),
        h('div', { class: 'facts', text: `${fileName(c.file)} · ${clock(c.media?.duration)}${c.media?.width ? ` · ${c.media.width} x ${c.media.height}` : ''}` }),
        h('div', { class: 'facts' }, h('code', { text: c.id }), ' ', h('button', { type: 'button', class: 'copy', text: 'Copy id', onclick: () => copyText(c.id, `Copied ${c.id}`) })),
        h('div', { class: `marktext ${markLabel(c).state}`, text: markLabel(c).long }),
        form.el,
        h(
          'div',
          { class: 'buttons row wrap' },
          h('button', { class: 'btn primary', text: list.length > 1 ? 'Save and next' : 'Save', onclick: save }),
          list.length > 1 ? h('button', { class: 'btn', text: 'Skip', onclick: () => openDetails(list, (k + 1) % list.length) }) : null,
          h('button', { class: 'btn ghost', text: 'Close', onclick: closeModal }),
        ),
        h('div', { class: 'hint', text: 'Keys: a letter picks the category, 1 to 9 and 0 pick the score, / goes to tags, Enter saves, Esc closes.' }),
      ),
    ),
  );
  useFormKeys(form, save);
  modal.hidden = false;
}
$('#needs-go').addEventListener('click', () => openDetails(S.clips.filter((c) => c.needs_details && !c.missing).map((c) => c.id)));

// ---------------------------------------------------------------- picking clips for a reel
function togglePick(c) {
  if (c.missing) return toast('The file for this clip is missing.', 'bad');
  const i = S.picked.indexOf(c.id);
  if (i >= 0) S.picked.splice(i, 1);
  else S.picked.push(c.id);
  drawGrid();
}
function setSelecting(on) {
  S.selecting = on;
  if (!on) S.picked = [];
  $('#select').classList.toggle('on', on);
  $('#select').textContent = on ? 'Selecting: click clips to pick them' : 'Select clips';
  drawGrid();
}
function drawPickbar() {
  const bar = $('#pickbar');
  bar.hidden = !S.selecting;
  const n = S.picked.length;
  $('#pick-text').textContent = n ? `${n} ${n === 1 ? 'clip' : 'clips'} picked (${clock(S.picked.reduce((t, id) => t + (byId(id)?.media?.duration || 0), 0))} in all). The numbers show the order.` : 'Click clips to pick them. Then copy their ids for Claude, or make a reel.';
  $('#pick-copy').disabled = !n;
  $('#pick-make').disabled = !n;
  document.body.classList.toggle('with-pickbar', S.selecting);
}
$('#select').addEventListener('click', () => setSelecting(!S.selecting));
$('#pick-copy').addEventListener('click', () => copyText(S.picked.join(', '), `Copied ${S.picked.length} clip ${S.picked.length === 1 ? 'id' : 'ids'}. Paste ${S.picked.length === 1 ? 'it' : 'them'} into the chat with Claude.`));
$('#pick-clear').addEventListener('click', () => ((S.picked = []), drawGrid()));
$('#pick-done').addEventListener('click', () => setSelecting(false));
$('#pick-make').addEventListener('click', () => openMakeReel());

const CHANNELS = [
  ['unreal', 'Unreal Shorts TV', 'ranking'],
  ['oops', 'Oops Diary', 'oops_diary'],
];
const FORMATS = [
  ['ranking', 'Ranking'],
  ['oops_diary', 'Narrated diary'],
];

function openMakeReel() {
  const v = { name: '', channel: 'unreal', format: 'ranking' };
  const name = h('input', { class: 'input', type: 'text', placeholder: 'For example: Wildest cooking fails', maxlength: '80' });
  const chans = h('div', { class: 'row wrap' });
  const forms = h('div', { class: 'row wrap' });
  const order = h('div', { class: 'order' });
  const draw = () => {
    chans.replaceChildren(...CHANNELS.map(([id, label, fmt]) => h('button', { type: 'button', class: `chip${v.channel === id ? ' on' : ''}`, text: label, onclick: () => ((v.channel = id), (v.format = fmt), draw()) })));
    forms.replaceChildren(...FORMATS.map(([id, label]) => h('button', { type: 'button', class: `chip${v.format === id ? ' on' : ''}`, text: label, onclick: () => ((v.format = id), draw()) })));
    order.replaceChildren(
      ...S.picked.map((id, i) => {
        const c = byId(id);
        return h(
          'div',
          { class: 'orow' },
          h('span', { class: 'n', text: String(i + 1) }),
          c?.thumb_url ? h('img', { src: c.thumb_url, alt: '' }) : null,
          h('span', { class: 'what', text: `${c ? (c.category ? catName(c.category) : 'No category') : ''} · ${id} · ${clock(c?.media?.duration)}` }),
          h('button', { type: 'button', class: 'btn small ghost', text: '↑', title: 'Earlier', disabled: i === 0, onclick: () => (S.picked.splice(i - 1, 0, S.picked.splice(i, 1)[0]), draw(), drawGrid()) }),
          h('button', { type: 'button', class: 'btn small ghost', text: '↓', title: 'Later', disabled: i === S.picked.length - 1, onclick: () => (S.picked.splice(i + 1, 0, S.picked.splice(i, 1)[0]), draw(), drawGrid()) }),
          h('button', { type: 'button', class: 'btn small ghost', text: '×', title: 'Take it out', onclick: () => (S.picked.splice(i, 1), drawGrid(), S.picked.length ? draw() : closeModal()) }),
        );
      }),
    );
  };
  draw();
  const go = h('button', {
    class: 'btn primary',
    text: 'Make the reel',
    onclick: async () => {
      go.disabled = true;
      try {
        const r = await api('POST', '/api/projects', { name: name.value.trim() || 'New reel', channel: v.channel, format: v.format, clips: [...S.picked] });
        const ids = [...S.picked];
        setSelecting(false);
        showMade(r, ids);
      } catch (err) {
        toast(err.message, 'bad');
        go.disabled = false;
      }
    },
  });
  modal.replaceChildren(
    h(
      'div',
      { class: 'sheet narrow' },
      h(
        'div',
        { class: 'side' },
        h('h2', { text: 'Make a reel' }),
        h('label', { class: 'field' }, h('span', { text: 'Name' }), name),
        h('h3', { text: 'Channel' }),
        chans,
        h('h3', { text: 'Format' }),
        forms,
        h('h3', { text: 'Clips, in this order' }),
        order,
        h('div', { class: 'buttons row wrap' }, go, h('button', { class: 'btn ghost', text: 'Cancel', onclick: closeModal })),
      ),
    ),
  );
  formKeys = null;
  modal.hidden = false;
  name.focus();
}

function showMade(r, ids) {
  const ask = `Build the first cut of ${r.id} (clips: ${ids.join(', ')})`;
  modal.replaceChildren(
    h(
      'div',
      { class: 'sheet narrow' },
      h(
        'div',
        { class: 'side' },
        h('h2', { text: 'Reel started' }),
        h('p', { class: 'facts', text: `${r.id}: ${ids.length} ${ids.length === 1 ? 'clip' : 'clips'}, ${clock(r.seconds)} before trimming.` }),
        h('h3', { text: 'Next: ask Claude in the chat to build the first cut' }),
        h('p', { class: 'small muted', text: 'Claude picks the reactions, sounds, text and arrows, then you change what you like in the editor. Copy this and paste it into the chat:' }),
        h('div', { class: 'askbox' }, h('code', { text: ask }), h('button', { type: 'button', class: 'btn small primary', text: 'Copy', onclick: () => copyText(ask, 'Copied. Paste it into the chat with Claude.') })),
        // no editor link yet: opening the bare clips would be taken as the first cut Claude handed over
        h('p', { class: 'small muted', text: 'Claude sends you the editor link when the first cut is ready.' }),
        h('div', { class: 'buttons row wrap' }, h('button', { class: 'btn ghost', text: 'Close', onclick: closeModal })),
      ),
    ),
  );
  formKeys = null;
  modal.hidden = false;
}

// ---------------------------------------------------------------- the clip folder
$('#open-folder').addEventListener('click', async () => {
  try {
    await api('POST', '/api/library/open-folder');
    toast('The clip folder is open in Finder. Drop a video in and it shows up here.');
  } catch (err) {
    toast(err.message, 'bad');
  }
});

for (const [id, key, num] of [['#f-cat', 'cat'], ['#f-tagmode', 'tagMode'], ['#f-min', 'min', true], ['#f-mark', 'mark'], ['#f-sort', 'sort']]) {
  $(id).addEventListener('change', (e) => ((S.f[key] = num ? Number(e.target.value) || 0 : e.target.value), drawGrid()));
}
$('#f-q').addEventListener('input', (e) => ((S.f.q = e.target.value), drawGrid()));

load()
  .then(() => {
    setInterval(poll, 4000);
    poll();
  })
  .catch((err) => toast(err.message, 'bad'));
