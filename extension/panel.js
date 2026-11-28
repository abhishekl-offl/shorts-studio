// The "Save clip" panel. The clip saver extension puts this script into every page, in the extension's own script
// world, so the page's code cannot see or change it. It never clicks, scrolls or loads anything on the page: it
// reads the address and what is on screen, and talks only to Shorts Studio on this computer (through the
// extension's background part).
//
// Keys: S opens the panel (on video sites: Instagram, TikTok, YouTube, X, Facebook, Reddit). On any other site the
// panel stays out of the way and the clip saver's toolbar button opens it. Inside it: a letter picks the category,
// 1 to 9 and 0 pick the score, / goes to the tags box, Enter downloads, Esc closes. While the panel has focus no key
// reaches the page.
(() => {
  'use strict';
  if (window.top !== window || globalThis.__ssPanel) return;
  if (!/^https?:$/.test(location.protocol)) return;
  // Shorts Studio's own pages get no panel (the manifest leaves them out too)
  if (typeof SS_SERVER === 'string' && (location.origin === SS_SERVER || location.origin === SS_SERVER.replace('127.0.0.1', 'localhost'))) return;
  globalThis.__ssPanel = true;

  const IS_IG = /(^|\.)instagram\.com$/.test(location.hostname);
  // On video sites the S key and the small tab are on. Elsewhere nothing is drawn and nothing is sent to Shorts
  // Studio until the toolbar button is pressed.
  const ON_VIDEO_SITE = typeof SS_VIDEO_SITES === 'object' && SS_VIDEO_SITES.test(location.hostname);
  const MENTIONS_MEDIA = /"(video_versions|image_versions2|carousel_media|video_url|display_url|edge_sidecar_to_children)"/;

  // ---------------------------------------------------------------- talking to Shorts Studio
  const OFFLINE = 'Shorts Studio is not running. Start it, then press S again.';
  const RELOADED = 'The clip saver was updated. Reload this page, then press S again.';

  /** Ask Shorts Studio something and wait for the answer. The extension's background part carries the message. */
  function rpc(type, payload = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => finish(reject, new Error(OFFLINE)), timeoutMs);
      try {
        chrome.runtime.sendMessage({ msg: { type, ...payload }, title: document.title }, (reply) => {
          if (chrome.runtime.lastError || !reply) return finish(reject, new Error(OFFLINE));
          if (reply.error) return finish(reject, new Error(reply.error));
          finish(resolve, reply);
        });
      } catch {
        finish(reject, new Error(RELOADED)); // the extension was reloaded while this page stayed open
      }
    });
  }

  /** Pass something along without waiting for an answer. */
  function tell(type, payload) {
    try {
      chrome.runtime.sendMessage({ msg: { type, ...payload } }, () => void chrome.runtime.lastError);
    } catch {
      /* reloaded: nothing to do until the page is loaded again */
    }
  }

  // ---------------------------------------------------------------- page data, passed along (Instagram only)
  // Shorts Studio learns each post's video file link from data the page already has. Two sources, both passive:
  // copies of the answers the page got to its own requests (capture.js hands them over as a DOM event), and the
  // JSON a page carries in its own <script> tags when it loads.
  if (location.hostname === 'www.instagram.com') {
    document.addEventListener('shorts-studio-capture', (e) => {
      if (typeof e.detail === 'string' && e.detail.length < 32e6) tell('capture', { packed: e.detail });
    });
  }
  function passEmbeddedData() {
    let total = 0;
    for (const s of document.scripts) {
      if (s.type !== 'application/json') continue;
      const text = s.textContent || '';
      if (text.length < 200 || text.length > 6e6 || !MENTIONS_MEDIA.test(text)) continue;
      total += text.length;
      if (total > 16e6) break;
      tell('capture', { url: location.pathname, body: text });
    }
  }

  // ---------------------------------------------------------------- state
  const S = {
    open: false,
    ready: false, // Shorts Studio has answered our hello (categories and tags are loaded)
    cats: [],
    scoreMax: 10,
    allTags: [], // tags used before, most used first
    ident: null, // the clip on screen right now
    clip: null, // the clip the open panel is about: {ident, key, status: loading|ready|none, media, saved, note}
    picked: new Set(),
    category: null,
    tags: [],
    score: null,
    busy: false,
    peek: null, // {captured, saved} for the clip on screen
    jobs: [],
    failed: null,
    msg: '',
    msgKind: '',
    missing: [],
  };

  // ---------------------------------------------------------------- which clip is on screen
  const POST_RX = /^\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/;
  const igIdent = (code, kind, scope) => ({
    site: 'instagram',
    key: code,
    code,
    kind,
    scope,
    url: `https://www.instagram.com/${kind === 'reel' || kind === 'reels' ? 'reel' : 'p'}/${code}/`,
  });

  function identify() {
    if (!IS_IG) {
      const url = location.href.split('#')[0];
      return { site: 'web', key: url, url };
    }
    const m = POST_RX.exec(location.pathname);
    if (m && m[2] !== 'audio') return igIdent(m[2], m[1], null);
    // Home feed: the post that fills most of the window.
    let best = null;
    let most = 0;
    for (const a of document.querySelectorAll('article')) {
      const r = a.getBoundingClientRect();
      const seen = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      if (seen > most) {
        most = seen;
        best = a;
      }
    }
    if (!best) return null;
    const dated = best.querySelector('a[href] time');
    const links = [...(dated ? [dated.closest('a')] : []), ...best.querySelectorAll('a[href]')];
    for (const link of links) {
      const mm = /\/(p|reel|tv)\/([A-Za-z0-9_-]{5,})/.exec(link.getAttribute('href') || '');
      if (mm) return igIdent(mm[2], mm[1], best);
    }
    return null;
  }
  const keyOf = (id) => (id ? `${id.site}:${id.key}` : null);

  /** JSON the page carries in its own <script> tags that mentions this post (data the page already has). */
  function pageBlobs(code) {
    const out = [];
    let total = 0;
    for (const s of document.scripts) {
      if (s.type !== 'application/json') continue;
      const t = s.textContent || '';
      if (t.length > 6e6 || !t.includes(code) || !/video_versions|image_versions2|video_url|display_url/.test(t)) continue;
      total += t.length;
      if (total > 12e6) break;
      out.push(t);
    }
    return out;
  }

  const baseName = (u) => {
    try {
      return new URL(u, location.href).pathname.split('/').pop() || '';
    } catch {
      return '';
    }
  };

  /** In a post with several items: which one is showing now? 1-based, or 0 if we cannot tell. */
  function itemOnScreen(clip) {
    const items = clip.media.items;
    const q = Number(new URLSearchParams(location.search).get('img_index'));
    if (q >= 1 && q <= items.length && POST_RX.test(location.pathname)) return q;
    const names = items.map((it) => [baseName(it.thumb), baseName(it.url)].filter(Boolean));
    let best = 0;
    let most = 0;
    for (const node of (clip.ident.scope || document).querySelectorAll('img, video')) {
      const name = baseName(node.currentSrc || node.src || node.poster || '');
      if (!name) continue;
      const i = names.findIndex((n) => n.includes(name));
      if (i < 0) continue;
      const r = node.getBoundingClientRect();
      const seen = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      if (seen > most) {
        most = seen;
        best = i + 1;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- small helpers
  function el(tag, props = {}, ...kids) {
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
  const clock = (s) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
  const tidyTag = (t) => String(t).trim().replace(/^#+/, '').replace(/\s+/g, ' ').toLowerCase().slice(0, 40);

  // ---------------------------------------------------------------- the panel
  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif; }
.hidden { display: none !important; }
.tab { position: fixed; right: 0; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 7px; background: #14141d; color: #ececf4; border: 1px solid #2b2b3c; border-right: 0; border-radius: 10px 0 0 10px; cursor: pointer; font-size: 12px; font-weight: 600; box-shadow: -4px 6px 22px rgba(0,0,0,.45); }
.tab:hover { border-color: #00e5ff; }
.tab .label { writing-mode: vertical-rl; letter-spacing: .02em; }
.tab .dot { width: 8px; height: 8px; border-radius: 50%; background: #55556b; }
.tab.ready .dot { background: #00e5ff; }
.tab.saved .dot { background: #3ddc84; }
.tab.failed .dot { background: #ff5470; }
.tab .count { font-size: 10px; color: #9a9ab0; }
.panel { position: fixed; right: 12px; top: 50%; transform: translateY(-50%); width: 348px; max-height: calc(100vh - 24px); overflow-y: auto; overscroll-behavior: contain; background: #14141d; color: #ececf4; border: 1px solid #2b2b3c; border-radius: 10px; box-shadow: 0 18px 50px rgba(0,0,0,.6); padding: 12px 12px 10px; outline: none; font-size: 13px; line-height: 1.35; }
.head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.head b { font-size: 14px; }
.x { background: none; border: 0; color: #9a9ab0; font-size: 18px; cursor: pointer; padding: 0 4px; line-height: 1; }
.lock { margin-bottom: 8px; padding: 6px 8px; border: 1px solid #3a3a50; border-radius: 7px; font-size: 12px; color: #9a9ab0; }
.lock button { background: none; border: 0; color: #00e5ff; cursor: pointer; padding: 0; font-size: 12px; }
.who { display: flex; gap: 10px; align-items: center; min-height: 40px; }
.who img { width: 36px; height: 48px; object-fit: cover; border-radius: 6px; background: #0b0b12; flex: none; }
.who .name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 250px; }
.sub { color: #9a9ab0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 270px; }
.was { color: #3ddc84; }
.items { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-top: 8px; }
.item { position: relative; aspect-ratio: 3 / 4; border-radius: 6px; overflow: hidden; border: 2px solid #2b2b3c; background: #0b0b12; cursor: pointer; padding: 0; }
.item img { width: 100%; height: 100%; object-fit: cover; display: block; }
.item.on { border-color: #00e5ff; }
.item.photo { opacity: .5; }
.item.photo.on { opacity: 1; }
.item span { position: absolute; background: rgba(0,0,0,.72); color: #fff; font-size: 10px; padding: 1px 4px; border-radius: 4px; }
.item .n { left: 3px; top: 3px; }
.item .d { right: 3px; bottom: 3px; }
.item .sv { left: 3px; bottom: 3px; background: #3ddc84; color: #002a12; font-weight: 700; }
.item .tick { right: 3px; top: 3px; background: #00e5ff; color: #001318; font-weight: 700; display: none; }
.item.on .tick { display: block; }
h4 { margin: 11px 0 5px; font-size: 11px; font-weight: 600; color: #9a9ab0; text-transform: uppercase; letter-spacing: .06em; }
h4.miss { color: #ffb020; }
.cats { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
.chip { display: flex; align-items: center; gap: 6px; padding: 4px 7px; border: 1px solid #2b2b3c; border-radius: 7px; background: #1c1c28; color: #ececf4; cursor: pointer; font-size: 12.5px; text-align: left; white-space: nowrap; overflow: hidden; }
.chip:hover { border-color: #44445c; }
.chip.on { border-color: #00e5ff; background: rgba(0,229,255,.14); color: #00e5ff; }
kbd { font: 10px/1 ui-monospace, Menlo, monospace; padding: 2px 4px; border: 1px solid #3a3a50; border-radius: 4px; color: #9a9ab0; min-width: 17px; text-align: center; flex: none; text-transform: uppercase; }
.tagbox { display: flex; flex-wrap: wrap; gap: 4px; padding: 5px; border: 1px solid #2b2b3c; border-radius: 7px; background: #0f0f18; cursor: text; }
.tagbox:focus-within { border-color: #00e5ff; }
.tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 6px; background: #26263a; font-size: 12px; }
.tag button { background: none; border: 0; color: #9a9ab0; cursor: pointer; padding: 0; font-size: 13px; line-height: 1; }
.tagbox input { flex: 1; min-width: 90px; background: none; border: 0; outline: none; color: #ececf4; font-size: 13px; padding: 2px; }
.sugg { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; min-height: 22px; }
.sugg button { padding: 2px 7px; border: 1px dashed #3a3a50; border-radius: 6px; background: none; color: #9a9ab0; cursor: pointer; font-size: 12px; }
.sugg button.top { border-style: solid; color: #ececf4; }
.scores { display: grid; grid-template-columns: repeat(10, 1fr); gap: 3px; }
.scores button { padding: 6px 0; border: 1px solid #2b2b3c; border-radius: 6px; background: #1c1c28; color: #ececf4; cursor: pointer; font-size: 12.5px; }
.scores button.on { border-color: #ffb020; background: rgba(255,176,32,.16); color: #ffb020; font-weight: 700; }
.go { width: 100%; margin-top: 12px; padding: 10px; border: 0; border-radius: 8px; background: #00e5ff; color: #001318; font-size: 14px; font-weight: 700; cursor: pointer; }
.go:disabled { opacity: .45; cursor: default; }
.msg { min-height: 16px; margin-top: 6px; font-size: 12px; color: #9a9ab0; }
.msg.warn { color: #ffb020; }
.msg.bad { color: #ff5470; }
.jobs { font-size: 12px; color: #9a9ab0; }
.jobs .bad { color: #ff5470; margin-top: 4px; }
.jobs button { background: none; border: 0; color: #00e5ff; cursor: pointer; padding: 0 0 0 6px; font-size: 12px; }
.hint { margin-top: 8px; font-size: 11px; color: #6d6d85; }
.toast { position: fixed; right: 52px; top: 50%; transform: translateY(-50%); background: #1c1c28; color: #ececf4; border: 1px solid #3ddc84; border-radius: 8px; padding: 9px 12px; font-size: 13px; box-shadow: 0 10px 30px rgba(0,0,0,.5); max-width: 300px; }
.toast.bad { border-color: #ff5470; }
`;

  let hostEl, root, tabEl, tabLabel, tabCount, panelEl, lockEl, whoEl, itemsEl, itemsHead, catsHead, catsEl, tagBox, tagsInput, suggEl, scoreHead, scoresEl, goBtn, msgEl, jobsEl, toastEl;
  let toastTimer = null;
  let topSuggestion = null;

  function build() {
    hostEl = document.createElement('div');
    hostEl.id = 'shorts-studio-panel';
    Object.assign(hostEl.style, { position: 'fixed', top: '0', right: '0', width: '0', height: '0', zIndex: '2147483647' });
    root = hostEl.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

    tabEl = el('button', { class: 'tab', title: 'Save this clip (S)', onclick: openPanel }, el('span', { class: 'dot' }), (tabLabel = el('span', { class: 'label', text: 'Save clip' })), el('kbd', { text: 'S' }), (tabCount = el('span', { class: 'count hidden' })));

    tagsInput = el('input', { type: 'text', placeholder: 'Type a tag, then Enter', 'aria-label': 'Tags', autocomplete: 'off', spellcheck: 'false', oninput: renderSuggestions });
    panelEl = el(
      'div',
      { class: 'panel hidden', tabindex: '-1', role: 'dialog', 'aria-label': 'Save clip' },
      el('div', { class: 'head' }, el('b', { text: 'Save clip' }), el('button', { class: 'x', title: 'Close (Esc)', text: '×', onclick: closePanel })),
      (lockEl = el('div', { class: 'lock hidden' })),
      (whoEl = el('div', { class: 'who' })),
      (itemsHead = el('h4', { class: 'hidden', text: 'Pick the ones you want' })),
      (itemsEl = el('div', { class: 'items hidden' })),
      (catsHead = el('h4', { text: 'Category' })),
      (catsEl = el('div', { class: 'cats' })),
      el('h4', { text: 'Tags' }),
      (tagBox = el('div', { class: 'tagbox', onclick: () => tagsInput.focus() }, tagsInput)),
      (suggEl = el('div', { class: 'sugg' })),
      (scoreHead = el('h4', { text: 'Score' })),
      (scoresEl = el('div', { class: 'scores' })),
      (goBtn = el('button', { class: 'go', text: 'Download', onclick: download })),
      (msgEl = el('div', { class: 'msg' })),
      (jobsEl = el('div', { class: 'jobs' })),
      el('div', { class: 'hint', text: 'Keys: a letter picks the category, 1 to 9 and 0 pick the score, / goes to tags, Enter downloads, Esc closes.' }),
    );
    toastEl = el('div', { class: 'toast hidden', role: 'status' });
    root.append(tabEl, panelEl, toastEl);

    // Clicks and scrolling inside the panel stay inside it (keys are handled further down, before the page sees them).
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'wheel', 'touchstart', 'touchend']) {
      hostEl.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    }
    document.documentElement.append(hostEl);
  }

  // ---------------------------------------------------------------- drawing
  function renderTab() {
    const active = S.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
    const saved = S.peek?.saved > 0;
    tabEl.className = `tab${S.open || !ON_VIDEO_SITE ? ' hidden' : ''}${S.failed ? ' failed' : saved ? ' saved' : S.peek?.captured ? ' ready' : ''}`;
    tabLabel.textContent = saved ? 'Saved' : IS_IG ? 'Save clip' : 'Save video';
    tabCount.textContent = active ? `${active} ↓` : '';
    tabCount.classList.toggle('hidden', !active);
  }

  function renderLock() {
    lockEl.replaceChildren();
    const moved = S.open && S.clip && S.clip.key && keyOf(S.ident) !== S.clip.key;
    lockEl.classList.toggle('hidden', !moved);
    if (moved) {
      lockEl.append('This is still the clip you opened the panel for. ');
      if (S.ident) lockEl.append(el('button', { text: 'Switch to the one on screen', onclick: () => loadClip(S.ident) }));
    }
  }

  function renderWho() {
    whoEl.replaceChildren();
    const clip = S.clip;
    if (!clip || clip.status !== 'ready') {
      whoEl.append(el('div', { class: 'sub', style: null, text: clip?.note || (clip?.status === 'loading' ? 'Looking for the video.' : 'Open a post or reel, then press S.') }));
      whoEl.firstChild.style.whiteSpace = 'normal';
      return;
    }
    const m = clip.media;
    const one = m.items.length === 1 ? m.items[0] : null;
    if (one?.thumb) whoEl.append(el('img', { src: one.thumb, alt: '' }));
    const kind = m.items.length > 1 ? `Post, ${m.items.length} items` : m.site !== 'instagram' ? m.site : m.product === 'reel' || /reel/.test(clip.ident.kind || '') ? 'Reel' : one?.kind === 'image' ? 'Photo' : 'Post';
    const savedCount = Object.keys(clip.saved).length;
    whoEl.append(
      el(
        'div',
        {},
        el('div', { class: 'name', text: m.username ? `@${m.username}` : 'Unknown account' }),
        el('div', { class: 'sub', text: [kind, one?.duration ? clock(one.duration) : '', one?.width ? `${one.width} x ${one.height}` : ''].filter(Boolean).join(' · ') }),
        savedCount ? el('div', { class: 'sub was', text: m.items.length > 1 ? `Already saved: ${savedCount} of ${m.items.length}` : 'Already saved' }) : m.caption ? el('div', { class: 'sub', text: m.caption.replace(/\s+/g, ' ').slice(0, 80) }) : null,
      ),
    );
  }

  function renderItems() {
    const clip = S.clip;
    const items = clip?.status === 'ready' ? clip.media.items : [];
    const show = items.length > 1 || (items.length === 1 && items[0].kind === 'image');
    itemsEl.classList.toggle('hidden', !show);
    itemsHead.classList.toggle('hidden', !show);
    itemsHead.classList.toggle('miss', S.missing.includes('item'));
    itemsEl.replaceChildren();
    if (!show) return;
    for (const it of items) {
      itemsEl.append(
        el(
          'button',
          {
            class: `item${S.picked.has(it.index) ? ' on' : ''}${it.kind === 'image' ? ' photo' : ''}`,
            title: it.kind === 'image' ? 'Photo' : 'Video',
            onclick: () => {
              if (S.picked.has(it.index)) S.picked.delete(it.index);
              else S.picked.add(it.index);
              fillFromSaved();
              clearMissing('item');
              render();
              panelEl.focus({ preventScroll: true });
            },
          },
          it.thumb ? el('img', { src: it.thumb, alt: '' }) : null,
          el('span', { class: 'n', text: String(it.index) }),
          el('span', { class: 'd', text: it.kind === 'image' ? 'Photo' : `▶ ${clock(it.duration)}`.trim() }),
          clip.saved[it.index] ? el('span', { class: 'sv', text: 'Saved' }) : null,
          el('span', { class: 'tick', text: '✓' }),
        ),
      );
    }
  }

  function renderCats() {
    catsHead.classList.toggle('miss', S.missing.includes('cat'));
    catsEl.replaceChildren(
      ...S.cats.map((c) =>
        el('button', { class: `chip${S.category === c.id ? ' on' : ''}`, title: c.hint || '', onclick: () => setCategory(c.id) }, el('kbd', { text: c.key || '' }), c.name),
      ),
    );
  }

  function renderTags() {
    for (const chip of [...tagBox.querySelectorAll('.tag')]) chip.remove();
    for (const t of S.tags) tagsInput.before(el('span', { class: 'tag' }, t, el('button', { title: 'Remove', text: '×', onclick: () => removeTag(t) })));
    renderSuggestions();
  }

  function renderSuggestions() {
    const typed = tidyTag(tagsInput.value);
    const fromPost = S.clip?.media?.caption ? [...S.clip.media.caption.matchAll(/#([\p{L}\p{N}_]{2,30})/gu)].map((m) => m[1].toLowerCase()) : [];
    const pool = [...new Set([...S.allTags, ...fromPost])].filter((t) => !S.tags.includes(t));
    const list = typed
      ? [...pool.filter((t) => t.startsWith(typed)).sort((a, b) => a.length - b.length), ...pool.filter((t) => !t.startsWith(typed) && t.includes(typed))]
      : [...new Set([...S.allTags.slice(0, 6), ...fromPost])].filter((t) => !S.tags.includes(t));
    topSuggestion = typed && list.length ? list[0] : null;
    suggEl.replaceChildren(...list.slice(0, 9).map((t, i) => el('button', { class: typed && i === 0 ? 'top' : '', title: typed && i === 0 ? 'Tab adds this' : 'Add this tag', text: t, onclick: () => addTag(t) })));
  }

  function renderScores() {
    scoreHead.classList.toggle('miss', S.missing.includes('score'));
    scoresEl.style.gridTemplateColumns = `repeat(${S.scoreMax}, 1fr)`;
    scoresEl.replaceChildren(...Array.from({ length: S.scoreMax }, (_, i) => el('button', { class: S.score === i + 1 ? 'on' : '', text: String(i + 1), onclick: () => setScore(i + 1) })));
  }

  function renderGo() {
    const clip = S.clip;
    const ready = clip?.status === 'ready';
    const picked = ready ? clip.media.items.filter((it) => S.picked.has(it.index)) : [];
    const fresh = picked.filter((it) => !clip.saved[it.index]).length;
    goBtn.disabled = !ready || S.busy;
    goBtn.textContent = S.busy ? 'Saving' : picked.length && !fresh ? 'Update' : fresh > 1 ? `Download ${fresh} clips` : 'Download';
    msgEl.textContent = S.msg;
    msgEl.className = `msg ${S.msgKind}`;
  }

  function renderJobs() {
    jobsEl.replaceChildren();
    const active = S.jobs.filter((j) => j.state === 'waiting' || j.state === 'downloading').length;
    if (active) jobsEl.append(el('div', { text: active === 1 ? 'Downloading 1 clip.' : `Downloading ${active} clips.` }));
    if (S.failed) {
      jobsEl.append(el('div', { class: 'bad' }, `A download failed (${S.failed.title}): ${S.failed.error}`, el('button', { text: 'Hide', onclick: () => ((S.failed = null), renderJobs(), renderTab()) })));
    }
  }

  function render() {
    renderLock();
    renderWho();
    renderItems();
    renderCats();
    renderTags();
    renderScores();
    renderGo();
    renderJobs();
    renderTab();
  }

  function setMsg(text, kind = '') {
    S.msg = text;
    S.msgKind = kind;
  }
  function clearMissing(what) {
    S.missing = S.missing.filter((m) => m !== what);
    if (!S.missing.length && S.msgKind === 'warn') setMsg('');
  }
  function toast(text, kind = '') {
    toastEl.textContent = text;
    toastEl.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), kind === 'bad' ? 7000 : 2600);
  }

  // ---------------------------------------------------------------- actions
  function setCategory(id) {
    S.category = id;
    clearMissing('cat');
    renderCats();
    renderGo();
    panelEl.focus({ preventScroll: true });
  }
  function setScore(n) {
    S.score = n;
    clearMissing('score');
    renderScores();
    renderGo();
    panelEl.focus({ preventScroll: true });
  }
  function addTag(raw) {
    for (const part of String(raw).split(',')) {
      const t = tidyTag(part);
      if (t && !S.tags.includes(t) && S.tags.length < 12) S.tags.push(t);
    }
    tagsInput.value = '';
    renderTags();
  }
  function removeTag(t) {
    S.tags = S.tags.filter((x) => x !== t);
    renderTags();
  }

  /** If a ticked item is already in the library and the form is still empty, show its labels. */
  function fillFromSaved() {
    if (S.category || S.score || S.tags.length || !S.clip) return;
    const was = [...S.picked].map((i) => S.clip.saved[i]).find(Boolean);
    if (!was) return;
    S.category = was.category;
    S.tags = [...(was.tags || [])];
    S.score = was.score;
  }

  function openPanel() {
    S.open = true;
    S.ident = identify();
    toastEl.classList.add('hidden');
    panelEl.classList.remove('hidden');
    if (!S.ready) {
      // Shorts Studio did not answer when this page loaded: try again now, and say so plainly if it is still off
      S.clip = { ident: null, key: null, status: 'none', media: null, saved: {}, note: 'Connecting to Shorts Studio.' };
      render();
      hello().then(
        () => S.open && loadClip(S.ident),
        (err) => {
          S.clip.note = err.message;
          render();
        },
      );
    } else if (!S.clip || S.clip.status === 'none' || S.clip.key !== keyOf(S.ident)) loadClip(S.ident);
    else render();
    panelEl.focus({ preventScroll: true });
  }

  function closePanel() {
    S.open = false;
    panelEl.classList.add('hidden');
    root.activeElement?.blur();
    renderTab();
  }

  async function loadClip(ident) {
    const clip = { ident, key: keyOf(ident), status: ident ? 'loading' : 'none', media: null, saved: {}, note: '' };
    S.clip = clip;
    S.picked = new Set();
    S.category = null;
    S.tags = [];
    S.score = null;
    S.missing = [];
    tagsInput.value = '';
    setMsg('');
    render();
    if (!ident) return;
    const still = () => S.clip === clip;
    try {
      let r;
      if (ident.site === 'instagram') {
        r = await rpc('clip', { shortcode: ident.code });
        if (!still()) return;
        if (!r.media || !r.complete) {
          // not seen on the wire: the page may still carry the data in its own script tags
          const blobs = pageBlobs(ident.code);
          if (blobs.length) {
            r = await rpc('scripts', { shortcode: ident.code, blobs }, 30000);
            if (!still()) return;
          }
        }
        if (!r.media || !r.complete) {
          clip.note = 'Looking this one up. It can take a few seconds.';
          renderWho();
          r = await rpc('resolve', { url: ident.url }, 75000).catch(() => {
            throw new Error('Could not get this video. Open the post itself, then press S.');
          });
          if (!still()) return;
        }
      } else {
        clip.note = 'Looking for a video on this page. It can take a few seconds.';
        renderWho();
        r = await rpc('resolve', { url: ident.url }, 75000).catch((err) => {
          throw new Error(/no video/i.test(err.message) ? 'No video found on this page.' : err.message);
        });
        if (!still()) return;
      }
      if (!r.media) throw new Error(IS_IG ? 'Could not get this video. Open the post itself, then press S.' : 'No video found on this page.');
      clip.media = r.media;
      clip.saved = r.saved || {};
      clip.status = 'ready';
      clip.note = '';
      const items = r.media.items;
      const videos = items.filter((it) => it.kind === 'video');
      if (videos.length === 1) S.picked.add(videos[0].index);
      else if (videos.length > 1) {
        const showing = itemOnScreen(clip);
        if (showing && items[showing - 1].kind === 'video') S.picked.add(showing);
      }
      fillFromSaved();
    } catch (err) {
      if (!still()) return;
      clip.status = 'none';
      clip.note = err.message;
      if (err.message === OFFLINE) S.ready = false; // the next S says hello again first
    }
    render();
  }

  async function download() {
    const clip = S.clip;
    if (!clip || clip.status !== 'ready' || S.busy) return;
    if (tidyTag(tagsInput.value)) addTag(tagsInput.value); // a tag typed but not yet added still counts
    S.missing = [];
    if (!S.picked.size) S.missing.push('item');
    if (!S.category) S.missing.push('cat');
    if (!S.score) S.missing.push('score');
    if (S.missing.length) {
      setMsg({ item: 'Tick at least one item.', cat: 'Pick a category first.', score: 'Pick a score first.' }[S.missing[0]], 'warn');
      return render();
    }
    S.busy = true;
    setMsg('');
    renderGo();
    const m = clip.media;
    try {
      const r = await rpc('save', {
        payload: {
          site: m.site,
          key: m.key,
          url: m.url,
          username: m.username,
          caption: m.caption,
          taken_at: m.taken_at,
          of: m.items.length,
          items: m.items.filter((it) => S.picked.has(it.index)).map((it) => ({ index: it.index, kind: it.kind, url: it.url, via: it.via })),
          meta: { category: S.category, tags: S.tags, score: S.score },
        },
      });
      const queued = r.results.filter((x) => x.state === 'queued').length;
      toast(queued > 1 ? `Saved ${queued} clips. Downloading in the background.` : queued ? 'Saved. Downloading in the background.' : 'Updated.');
      for (const x of r.results) if (x.state === 'queued' && !S.jobs.some((j) => j.job === x.job)) S.jobs.push({ job: x.job, id: x.id, title: x.id, state: 'waiting', error: null });
      if (queued) watchDownloads();
      S.allTags = [...new Set([...S.tags, ...S.allTags])];
      S.clip = null;
      S.busy = false;
      S.peek = { captured: true, saved: 1 };
      closePanel();
    } catch (err) {
      S.busy = false;
      setMsg(err.message, 'bad');
      renderGo();
    }
  }

  // Downloads run in Shorts Studio. While some of ours are unfinished, ask now and then how they are doing.
  const unfinished = (j) => j.state === 'waiting' || j.state === 'downloading';
  let watchTimer = null;
  function watchDownloads() {
    if (watchTimer) return;
    const look = async () => {
      watchTimer = null;
      try {
        applyJobs((await rpc('queue')).jobs || []);
      } catch {
        return; // Shorts Studio went away: the next save starts the watch again
      }
      if (S.jobs.some(unfinished)) watchTimer = setTimeout(look, 1500);
    };
    watchTimer = setTimeout(look, 1200);
  }
  function applyJobs(jobs) {
    const was = new Map(S.jobs.map((j) => [j.job, j.state]));
    S.jobs = jobs;
    for (const j of jobs) {
      const before = was.get(j.job);
      if (!before || before === j.state) continue;
      if (j.state === 'failed') {
        S.failed = j;
        toast(`A download failed: ${j.error}`, 'bad');
      } else if (j.state === 'done') lastKey = undefined; // look the clip on screen up again: the tab turns to "Saved"
    }
    if (!hostEl) return;
    renderJobs();
    renderTab();
  }

  // ---------------------------------------------------------------- keys and focus
  const inPanel = (e) => !!hostEl && e.composedPath().includes(hostEl);
  function typingInPage(e) {
    const t = e.composedPath()[0];
    if (!t || !t.tagName) return false;
    if (t.isContentEditable || t.closest?.('[contenteditable=""], [contenteditable="true"], [role="textbox"]')) return true;
    if (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
    return t.tagName === 'INPUT' && !/^(button|checkbox|radio|range|submit|reset|file|image|color)$/i.test(t.type);
  }

  function onKeyDown(e) {
    if (!e.isTrusted) return; // only keys a person pressed: a page can make up key events
    const inside = inPanel(e);
    if (inside) e.stopImmediatePropagation(); // the page never hears keys pressed in the panel
    if (!inside) {
      // From the page we take one key only, and only on video sites: S opens the panel.
      if (ON_VIDEO_SITE && (e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && hostEl && !typingInPage(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openPanel();
      }
      return;
    }
    if (!S.open) return;
    const inner = root.activeElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      return closePanel();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return; // copy, paste and the like work as usual
    if (inner === tagsInput) {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (tidyTag(tagsInput.value)) addTag(tagsInput.value); // Enter adds exactly what was typed; Tab takes the suggestion
        else download();
      } else if (e.key === ',') {
        e.preventDefault();
        addTag(tagsInput.value);
      } else if (e.key === 'Tab' && topSuggestion) {
        e.preventDefault();
        addTag(topSuggestion);
      } else if (e.key === 'Backspace' && !tagsInput.value && S.tags.length) {
        removeTag(S.tags[S.tags.length - 1]);
      }
      return;
    }
    if (inner?.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) return; // a focused button gets its own click
    if (e.key === 'Enter') {
      e.preventDefault();
      return void download();
    }
    if (e.key === '/') {
      e.preventDefault();
      return tagsInput.focus();
    }
    if (/^[0-9]$/.test(e.key)) {
      const n = e.key === '0' ? 10 : Number(e.key);
      if (n <= S.scoreMax) {
        e.preventDefault();
        setScore(n);
      }
      return;
    }
    const cat = e.key.length === 1 && S.cats.find((c) => c.key === e.key.toLowerCase());
    if (cat) {
      e.preventDefault();
      setCategory(cat.id);
    }
  }
  const swallow = (e) => {
    if (inPanel(e) || (hostEl && e.relatedTarget === hostEl)) e.stopImmediatePropagation();
  };
  // Registered before any page script runs, so these handlers come first.
  window.addEventListener('keydown', onKeyDown, true);
  for (const type of ['keyup', 'keypress', 'focusin', 'focusout', 'focus', 'blur']) window.addEventListener(type, swallow, true);

  // ---------------------------------------------------------------- start
  let lastKey;
  let peekTimer = null;
  function tick() {
    if (!hostEl.isConnected && document.documentElement) document.documentElement.append(hostEl);
    S.ident = identify();
    const key = keyOf(S.ident);
    if (key === lastKey) return;
    lastKey = key;
    S.peek = null;
    renderTab();
    if (S.open) renderLock();
    clearTimeout(peekTimer);
    const ident = S.ident;
    if (ident && S.ready) {
      peekTimer = setTimeout(() => {
        rpc('peek', ident.site === 'instagram' ? { shortcode: ident.code } : { url: ident.url })
          .then((r) => {
            if (lastKey === key) {
              S.peek = r;
              renderTab();
            }
          })
          .catch(() => {});
      }, 250);
    }
  }

  /** Say hello to Shorts Studio and load what the panel needs: categories, past tags, downloads in progress. */
  function hello() {
    return rpc('hello', { from: 'panel', webdriver: navigator.webdriver }).then((r) => {
      S.ready = true;
      S.cats = r.categories || [];
      S.scoreMax = r.score_max || 10;
      S.allTags = (r.tags || []).map((t) => t.tag);
      S.jobs = r.jobs || [];
      if (S.jobs.some(unfinished)) watchDownloads();
      lastKey = undefined; // look the clip on screen up now that we are connected
    });
  }

  let started = false;
  function start() {
    if (started) return;
    started = true;
    build();
    render();
    hello().then(render, () => {}); // if Shorts Studio is off, pressing S tries again and says so
    if (location.hostname === 'www.instagram.com') passEmbeddedData();
    tick();
    setInterval(tick, 400);
  }

  // The toolbar button (sent by the clip saver's background part): open or close the panel, on any site.
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !m || m.type !== 'toggle-panel') return;
    const go = () => {
      start();
      if (S.open) closePanel();
      else openPanel();
    };
    if (document.readyState === 'loading' || !document.documentElement) document.addEventListener('DOMContentLoaded', go, { once: true });
    else go();
    reply({ ok: true }); // so the button knows this page has the panel
  });

  // What tests and debugging read. Lives in the panel's own script world: the page cannot reach it.
  globalThis.__ssDebug = () => ({
    open: S.open,
    ident: S.ident && { site: S.ident.site, key: S.ident.key },
    clip: S.clip && { key: S.clip.key, status: S.clip.status, note: S.clip.note, items: S.clip.media?.items.length ?? 0, username: S.clip.media?.username ?? null, saved: Object.keys(S.clip.saved) },
    picked: [...S.picked],
    category: S.category,
    tags: [...S.tags],
    score: S.score,
    msg: S.msg,
    cats: S.cats.length,
    tab: tabEl?.className,
    button: goBtn?.textContent,
    toast: toastEl && !toastEl.classList.contains('hidden') ? toastEl.textContent : '',
    jobs: S.jobs.map((j) => `${j.id}:${j.state}`),
    items_at: itemsEl ? [...itemsEl.children].map((b) => ((r) => [r.x + r.width / 2, r.y + r.height / 2])(b.getBoundingClientRect())) : [],
  });

  if (ON_VIDEO_SITE) {
    if (document.readyState === 'loading' || !document.documentElement) document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }
})();
