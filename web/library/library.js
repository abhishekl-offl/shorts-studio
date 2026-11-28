// Clip library page: browse saved clips, change their labels, and add a clip from a pasted link.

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

const S = { clips: [], cats: [], scoreMax: 10, tags: [], f: { cat: '', tag: '', min: 0, q: '', sort: 'new' } };
const catName = (id) => S.cats.find((c) => c.id === id)?.name || 'No category';

let toastTimer;
function toast(text, kind = 'good') {
  document.querySelector('.toast')?.remove();
  document.body.append(h('div', { class: `toast ${kind}`, text }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => document.querySelector('.toast')?.remove(), kind === 'bad' ? 6000 : 2600);
}

// ---------------------------------------------------------------- the label form (category, tags, score, note)
function labelForm(start, { note = false } = {}) {
  const v = { category: start.category || null, tags: [...(start.tags || [])], score: start.score || null, note: start.note || '' };
  const catsHead = h('h3', { text: 'Category' });
  const catsEl = h('div', { class: 'cats' });
  const input = h('input', { type: 'text', placeholder: 'Type a tag, then Enter', autocomplete: 'off', spellcheck: 'false' });
  const tagBox = h('div', { class: 'tagbox', onclick: () => input.focus() }, input);
  const sugg = h('div', { class: 'sugg' });
  const scoreHead = h('h3', { text: 'Score' });
  const scoresEl = h('div', { class: 'scores' });
  const noteEl = note ? h('textarea', { class: 'input', rows: '2', placeholder: 'A note for yourself' }) : null;
  if (noteEl) noteEl.value = v.note;

  const drawCats = () =>
    catsEl.replaceChildren(
      ...S.cats.map((c) =>
        h('button', { type: 'button', class: `chip${v.category === c.id ? ' on' : ''}`, title: c.hint || '', onclick: () => ((v.category = c.id), catsHead.classList.remove('miss'), drawCats()) }, c.name),
      ),
    );
  const drawScores = () => {
    scoresEl.style.gridTemplateColumns = `repeat(${S.scoreMax}, 1fr)`;
    scoresEl.replaceChildren(
      ...Array.from({ length: S.scoreMax }, (_, i) =>
        h('button', { type: 'button', class: `btn${v.score === i + 1 ? ' on' : ''}`, text: String(i + 1), onclick: () => ((v.score = i + 1), scoreHead.classList.remove('miss'), drawScores()) }),
      ),
    );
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
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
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

// ---------------------------------------------------------------- filters and grid
function shown() {
  const { cat, tag, min, q, sort } = S.f;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = S.clips.filter((c) => {
    if (cat && c.category !== cat) return false;
    if (tag && !(c.tags || []).includes(tag)) return false;
    if (min && (c.score || 0) < min) return false;
    if (!words.length) return true;
    const hay = [c.source?.username, c.source?.caption, c.note, catName(c.category), ...(c.tags || [])].join(' ').toLowerCase();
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
  fill($('#f-tag'), [['', 'All tags'], ...S.tags.map((t) => [t.tag, `${t.tag} (${t.count})`])], S.f.tag);
  fill($('#f-min'), [['', 'Any score'], ...Array.from({ length: S.scoreMax - 1 }, (_, i) => S.scoreMax - i).map((n) => [String(n), n === S.scoreMax ? `${n} only` : `${n} and up`])], S.f.min || '');
}

function drawGrid() {
  const list = shown();
  $('#count').textContent = list.length === S.clips.length ? `${list.length} ${list.length === 1 ? 'clip' : 'clips'}` : `${list.length} of ${S.clips.length} clips`;
  $('#grid').replaceChildren(
    ...list.map((c) =>
      h(
        'button',
        { class: 'clip', onclick: () => openClip(c) },
        h(
          'div',
          { class: 'pic' },
          c.thumb_url ? h('img', { src: c.thumb_url, alt: '', loading: 'lazy' }) : null,
          c.score ? h('span', { class: 'badge score', text: String(c.score) }) : null,
          c.media?.duration ? h('span', { class: 'badge len', text: clock(c.media.duration) }) : null,
        ),
        h('div', { class: 'meta' }, h('div', { class: 'cat', text: catName(c.category) }), h('div', { class: 'who', text: c.source?.username ? `@${c.source.username}` : c.source?.site || '' }), h('div', { class: 'tags', text: (c.tags || []).join(', ') })),
      ),
    ),
  );
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.textContent = S.clips.length ? 'No clips match these filters.' : 'No clips yet. Open the clip browser from the home page, find a clip and press S. Or paste a link above.';
}

async function load() {
  const [cats, clips, tags] = await Promise.all([api('GET', '/api/categories'), api('GET', '/api/clips'), api('GET', '/api/tags')]);
  S.cats = cats.categories || [];
  S.scoreMax = cats.score_max || 10;
  S.clips = clips.clips || [];
  S.tags = tags.tags || [];
  drawFilters();
  drawGrid();
}

// ---------------------------------------------------------------- windows on top of the page
const modal = $('#modal');
function closeModal() {
  modal.hidden = true;
  modal.replaceChildren();
}
modal.addEventListener('click', (e) => {
  if (e.target === modal) closeModal();
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modal.hidden) closeModal();
});

function openClip(c) {
  const form = labelForm(c, { note: true });
  const src = c.source || {};
  const m = c.media || {};
  const isImage = /\.jpe?g$/i.test(c.file);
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
      isImage ? h('img', { src: c.media_url, alt: '', style: 'width:100%;border-radius:8px' }) : h('video', { src: c.media_url, controls: true, loop: true, autoplay: true, playsinline: true }),
      h(
        'div',
        { class: 'side' },
        h('h2', { text: src.username ? `@${src.username}` : src.site || c.id }),
        h('div', { class: 'facts', text: [src.site, src.of > 1 ? `item ${src.item} of ${src.of}` : '', clock(m.duration), m.width ? `${m.width} x ${m.height}` : '', m.bytes ? `${(m.bytes / 1048576).toFixed(1)} MB` : '', `saved ${day(c.saved_at)}`].filter(Boolean).join(' · ') }),
        src.url ? h('div', { class: 'facts' }, h('a', { href: src.url, target: '_blank', rel: 'noreferrer', text: 'Open the original post' })) : null,
        src.caption ? h('div', { class: 'facts', text: src.caption.replace(/\s+/g, ' ').slice(0, 220) }) : null,
        form.el,
        h(
          'div',
          { class: 'buttons row wrap' },
          h('button', {
            class: 'btn primary',
            text: 'Save changes',
            onclick: async () => {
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
            },
          }),
          h('button', { class: 'btn', text: 'Show in Finder', onclick: () => api('POST', '/api/reveal', { id: c.id }).catch((err) => toast(err.message, 'bad')) }),
          trashBtn,
          h('button', { class: 'btn ghost', text: 'Close', onclick: closeModal }),
        ),
      ),
    ),
  );
  modal.hidden = false;
}

/** What a pasted link turned out to hold: pick items, label them, download. */
function openFound({ media, saved }) {
  const items = media.items;
  const videos = items.filter((it) => it.kind === 'video');
  const picked = new Set(videos.length === 1 ? [videos[0].index] : []);
  const firstSaved = Object.values(saved || {})[0];
  const form = labelForm(firstSaved || {});
  const picksHead = h('h3', { text: 'Pick the ones you want' });
  const picks = h('div', { class: 'picks' });
  const drawPicks = () =>
    picks.replaceChildren(
      ...items.map((it) =>
        h(
          'button',
          { type: 'button', class: `pick${picked.has(it.index) ? ' on' : ''}${it.kind === 'image' ? ' photo' : ''}`, onclick: () => ((picked.has(it.index) ? picked.delete(it.index) : picked.add(it.index)), picksHead.classList.remove('miss'), drawPicks()) },
          it.thumb ? h('img', { src: it.thumb, alt: '', referrerpolicy: 'no-referrer' }) : null,
          h('span', { class: 'n', text: String(it.index) }),
          h('span', { class: 'd', text: it.kind === 'image' ? 'Photo' : `▶ ${clock(it.duration)}`.trim() }),
          saved?.[it.index] ? h('span', { class: 'sv', text: 'Saved' }) : null,
        ),
      ),
    );
  drawPicks();
  const many = items.length > 1 || items[0]?.kind === 'image';
  modal.replaceChildren(
    h(
      'div',
      { class: 'sheet narrow' },
      h(
        'div',
        { class: 'side' },
        h('h2', { text: media.username ? `@${media.username}` : media.site }),
        h('div', { class: 'facts', text: [media.site, items.length > 1 ? `${items.length} items` : clock(items[0]?.duration), Object.keys(saved || {}).length ? 'already saved' : ''].filter(Boolean).join(' · ') }),
        media.caption ? h('div', { class: 'facts', text: media.caption.replace(/\s+/g, ' ').slice(0, 220) }) : null,
        many ? picksHead : null,
        many ? picks : null,
        form.el,
        h(
          'div',
          { class: 'buttons row wrap' },
          h('button', {
            class: 'btn primary',
            text: 'Download',
            onclick: async () => {
              const labels = form.read();
              picksHead.classList.toggle('miss', !picked.size);
              if (!picked.size) return toast('Tick at least one item.', 'bad');
              if (!labels) return toast('Pick a category and a score first.', 'bad');
              try {
                await api('POST', '/api/save', {
                  site: media.site,
                  key: media.key,
                  url: media.url,
                  username: media.username,
                  caption: media.caption,
                  taken_at: media.taken_at,
                  of: items.length,
                  items: items.filter((it) => picked.has(it.index)).map((it) => ({ index: it.index, kind: it.kind, url: it.url, via: it.via })),
                  meta: labels,
                });
                closeModal();
                $('#link').value = '';
                toast('Saved. Downloading now.');
                watchQueue();
              } catch (err) {
                toast(err.message, 'bad');
              }
            },
          }),
          h('button', { class: 'btn ghost', text: 'Cancel', onclick: closeModal }),
        ),
      ),
    ),
  );
  modal.hidden = false;
}

// ---------------------------------------------------------------- paste a link
$('#paste').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#link').value.trim();
  const msg = $('#paste-msg');
  if (!url) return;
  msg.className = 'muted small';
  msg.textContent = 'Looking for the video. It can take a few seconds.';
  try {
    const found = await api('POST', '/api/resolve', { url });
    msg.textContent = '';
    if (!found.media) throw new Error('No video was found at that link.');
    openFound(found);
  } catch (err) {
    msg.className = 'small bad';
    msg.textContent = err.message;
  }
});

// ---------------------------------------------------------------- downloads in progress
let watching = false;
let lastDone = 0;
async function watchQueue() {
  if (watching) return;
  watching = true;
  try {
    for (;;) {
      const { jobs } = await api('GET', '/api/queue');
      const active = jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
      const failed = jobs.filter((j) => j.state === 'failed');
      const done = jobs.filter((j) => j.state === 'done').length;
      $('#queue').textContent = [active ? `Downloading ${active}` : '', failed.length ? `${failed.length} failed: ${failed.at(-1).error}` : ''].filter(Boolean).join(' · ');
      if (done !== lastDone) {
        lastDone = done;
        await load();
      }
      if (!active) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally {
    watching = false;
  }
}

for (const [id, key, num] of [['#f-cat', 'cat'], ['#f-tag', 'tag'], ['#f-min', 'min', true], ['#f-sort', 'sort']]) {
  $(id).addEventListener('change', (e) => ((S.f[key] = num ? Number(e.target.value) || 0 : e.target.value), drawGrid()));
}
$('#f-q').addEventListener('input', (e) => ((S.f.q = e.target.value), drawGrid()));

load()
  .then(watchQueue)
  .catch((err) => toast(err.message, 'bad'));
