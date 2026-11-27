// Live check of the collector, with no window on screen and no login:
//   node server/collector/dev/live_demo.js save <instagram link> <category key> <score> <tag,tag,...>
//   node server/collector/dev/live_demo.js library [clip id]
// It starts the collector on port 4787 with a hidden throwaway Chrome (its own temp profile), acts as the owner
// would (keys and clicks through the browser's input channel), and writes screenshots to local/demo/.
// It loads the given Instagram page once. It never logs in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [, , mode = 'save', ...rest] = process.argv;
process.env.PORT = process.env.PORT || '4787';
process.env.SS_BROWSER_HEADLESS = '1';
process.env.SS_BROWSER_NO_START = '1';
process.env.SS_BROWSER_PROFILE = process.env.SS_BROWSER_PROFILE || path.join(os.tmpdir(), 'ss-demo-profile'); // throwaway, reused between runs
process.env.SS_BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

const { cfg: realCfg, ROOT } = await import('../../lib/config.js');
const { createApp } = await import('../../lib/http.js');
const { register, collector } = await import('../api.js');
const { shortcodeFromUrl } = await import('../instagram.js');

// "multi" and "ytdlp" (and any mode with SS_DEMO_TEMP_LIBRARY=1) write into a throwaway library, so test clips
// never reach the real one.
const tempLibrary = mode === 'multi' || mode === 'ytdlp' || !!process.env.SS_DEMO_TEMP_LIBRARY;
const cfg = tempLibrary ? { ...realCfg, clipLibrary: fs.mkdtempSync(path.join(os.tmpdir(), 'ss-demo-library-')) } : realCfg;
const app = createApp({ port: cfg.port });
await register(app, cfg);
app.static('/', path.join(ROOT, 'web'));
await app.listen();
const base = `http://127.0.0.1:${cfg.port}`;
const shots = path.join(cfg.localDir, 'demo');
fs.mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
async function until(what, fn, ms = 20000, step = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(step);
  }
}

await collector.browser.open();
const cdp = collector.browser.cdp;
const pageOf = (targetId) => [...collector.browser.pages.values()].find((p) => p.targetId === targetId);
async function openTab(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url });
  const page = await until(`tab ${url}`, () => pageOf(targetId));
  await cdp.send('Page.bringToFront', {}, page.sessionId);
  return page;
}
async function shot(page, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, page.sessionId);
  const file = path.join(shots, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  log('screenshot', file);
}
const inPage = async (page, expression) => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page.sessionId)).result.value;
const inPanel = async (page, expression) => (await cdp.send('Runtime.evaluate', { contextId: page.contextId, expression, returnByValue: true }, page.sessionId)).result.value;
const debug = (page) => inPanel(page, 'globalThis.__ssDebug ? __ssDebug() : null');

const NAMED = { Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], Tab: ['Tab', 9], '/': ['Slash', 191, '/'], ',': ['Comma', 188, ','], ' ': ['Space', 32, ' '] };
async function press(page, key) {
  const [code, vk, text] = NAMED[key] || (/^[0-9]$/.test(key) ? [`Digit${key}`, key.charCodeAt(0), key] : [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0), key]);
  const common = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...common, ...(text ? { text, unmodifiedText: text } : {}) }, page.sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...common }, page.sessionId);
  await sleep(60);
}
const type = async (page, text) => {
  for (const ch of text) await press(page, ch);
};
async function click(page, x, y) {
  for (const t of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', clickCount: 1 }, page.sessionId);
  await sleep(150);
}

let failed = false;
const check = (name, ok, detail = '') => {
  if (!ok) failed = true;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

try {
  if (mode === 'dry') {
    // any page that is not Instagram: checks the panel itself without touching Instagram
    const page = await openTab(rest[0] || 'https://example.com/');
    await until('panel ready', async () => (await debug(page).catch(() => null))?.cats > 0);
    await press(page, 's');
    await until('panel open', async () => (await debug(page)).open);
    await until('lookup finished', async () => (await debug(page)).clip?.status !== 'loading', 80000, 500);
    log('after lookup:', JSON.stringify(await debug(page)));
    await press(page, 'l');
    await press(page, '7');
    await press(page, '/');
    await type(page, 'test tag');
    await press(page, 'Enter');
    const d = await debug(page);
    log('after keys:', JSON.stringify(d));
    check('category, score and tag keys work', d.category === 'fail' && d.score === 7 && d.tags.join() === 'test tag');
    await shot(page, 'collector_dry.png');
    await press(page, 'Escape');
    check('Esc closes', (await debug(page)).open === false);
  }

  if (mode === 'save') {
    const [link, catKey = 'l', score = '8', tagList = ''] = rest;
    const code = shortcodeFromUrl(link);
    if (!code) throw new Error('give an Instagram post or reel link');
    const before = collector.library.all().length;
    const page = await openTab(link);
    const media = await until('post data captured from the page', () => collector.store.get(code));
    check('post captured while the page loaded', !!media.complete, `@${media.username}, ${media.items.length} item(s), ${media.items[0].kind} ${media.items[0].width}x${media.items[0].height}`);
    await until('panel ready', async () => (await debug(page).catch(() => null))?.cats > 0);
    check('navigator.webdriver is false', (await inPage(page, 'navigator.webdriver')) === false);
    check('panel knows the clip on screen', (await debug(page)).ident?.key === code);
    await until('tab shows the clip is ready', async () => /ready|saved/.test((await debug(page)).tab), 5000).catch(() => {});
    check('tab marks the clip as ready', /ready|saved/.test((await debug(page)).tab), (await debug(page)).tab);

    // A logged-out visitor gets a sign-up window over the post. First try the panel with it still open
    // (it holds on to keyboard focus), then close it like a visitor would, for a clear picture.
    await press(page, 's');
    await until('clip shown in the panel', async () => (await debug(page)).clip?.status === 'ready');
    let d = await debug(page);
    check('S opens the panel with the clip', d.open && d.clip.username === media.username, JSON.stringify(d.clip));
    check('a single video is ticked by itself', d.picked.join() === '1');
    await shot(page, 'collector_00_panel_over_signup_window.png');
    await press(page, 'Escape');
    check('Esc closes the panel', (await debug(page)).open === false);
    const closeAt = await inPage(page, `(() => { const b = document.querySelector('div[role="dialog"] [aria-label="Close"]'); if (!b) return null; const r = (b.closest('[role="button"]') || b).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    if (closeAt) await click(page, closeAt[0], closeAt[1]);
    await sleep(400);

    await press(page, 's');
    await until('panel open again', async () => (await debug(page)).open);
    await shot(page, 'collector_01_panel.png');
    await press(page, catKey);
    await press(page, score === '10' ? '0' : score);
    d = await debug(page);
    check('letter key picks the category', !!d.category, d.category);
    check('digit key picks the score', d.score === Number(score), String(d.score));
    const typedBefore = await inPage(page, 'document.activeElement && document.activeElement.tagName');
    await press(page, '/');
    const tags = tagList.split(',').map((t) => t.trim()).filter(Boolean);
    for (const t of tags) {
      await type(page, t);
      await press(page, 'Enter');
    }
    d = await debug(page);
    check('tags typed in the panel', d.tags.join() === tags.join(), d.tags.join());
    check('keys in the panel did not reach the page', (await inPage(page, 'document.activeElement && document.activeElement.tagName')) === typedBefore);
    await shot(page, 'collector_02_filled.png');
    await press(page, 'Enter'); // empty tags box: Enter downloads
    await until('save accepted', async () => (await debug(page)).open === false, 8000);
    d = await debug(page);
    check('panel closes with a "Saved" note', /Saved|Updated/.test(d.toast), d.toast);
    await shot(page, 'collector_02b_saved_note.png');
    const job = await until('download finished', () => collector.queue.list().find((j) => j.state === 'done' || j.state === 'failed'), 120000, 500);
    check('download finished', job.state === 'done', job.error || job.id);
    const rec = collector.library.get(job.id);
    check('record written to clips.json', !!rec && collector.library.all().length >= before, rec ? `${rec.id}  ${rec.category}  score ${rec.score}  [${rec.tags.join(', ')}]` : '');
    if (rec) {
      const file = path.join(cfg.clipLibrary, rec.file);
      check('video file saved', fs.existsSync(file), `${rec.file}  ${(rec.media.bytes / 1048576).toFixed(2)} MB  ${rec.media.width}x${rec.media.height}  ${rec.media.duration}s  audio=${rec.media.has_audio}`);
      check('thumbnail saved', !!rec.thumb && fs.existsSync(path.join(cfg.clipLibrary, rec.thumb)), rec.thumb || '');
    }
    await sleep(700);
    await until('tab shows Saved', async () => /saved/.test((await debug(page)).tab), 4000).catch(() => {});
    check('tab now shows the clip is saved', /saved/.test((await debug(page)).tab));
    await press(page, 's');
    await until('panel shows saved clip', async () => (await debug(page)).clip?.status === 'ready');
    d = await debug(page);
    check('pressing S again shows it as already saved, labels filled in', d.button === 'Update' && d.category === rec?.category && d.score === rec?.score, `${d.button} ${d.category} ${d.score}`);
    await shot(page, 'collector_04_already_saved.png');
    await press(page, 'Escape');
  }

  if (mode === 'multi') {
    // A post with several items, made up from the real post on the page (same file link, four times, one as a
    // photo): checks the "pick the ones you want" grid and that each item is saved under its own id.
    const [link] = rest;
    const code = shortcodeFromUrl(link);
    const page = await openTab(link);
    const real = await until('post data captured from the page', () => collector.store.get(code));
    const one = real.items[0];
    collector.store.put({ ...real, product: 'post', items: [1, 2, 3, 4].map((i) => ({ ...one, index: i, ...(i === 2 ? { kind: 'image', url: one.thumb, duration: null } : {}) })) });
    await until('panel ready', async () => (await debug(page).catch(() => null))?.cats > 0);
    const closeAt = await inPage(page, `(() => { const b = document.querySelector('div[role="dialog"] [aria-label="Close"]'); if (!b) return null; const r = (b.closest('[role="button"]') || b).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    if (closeAt) await click(page, closeAt[0], closeAt[1]);
    await press(page, 's');
    await until('clip shown in the panel', async () => (await debug(page)).clip?.status === 'ready');
    let d = await debug(page);
    check('a post with several videos starts with nothing ticked', d.clip.items === 4 && d.picked.length === 0, JSON.stringify(d.picked));
    await press(page, 'f');
    await press(page, '5');
    await press(page, 'Enter');
    d = await debug(page);
    check('Download with nothing ticked asks to tick an item', d.open && /Tick at least one/.test(d.msg), d.msg);
    await shot(page, 'collector_07_several_items.png');
    // tick items 1 and 3 with real clicks on their pictures (the grid is 4 across, inside the panel at the right edge)
    const size = await inPage(page, '[innerWidth, innerHeight]');
    // the panel lives in a closed shadow root, so the picture positions come from its debug hook
    const rects = d.items_at;
    if (!rects?.length) throw new Error('item positions not available');
    await click(page, rects[0][0], rects[0][1]);
    await click(page, rects[2][0], rects[2][1]);
    d = await debug(page);
    check('clicking pictures ticks items 1 and 3', d.picked.sort().join() === '1,3', d.picked.join());
    check('button counts the clips', d.button === 'Download 2 clips', d.button);
    await shot(page, 'collector_08_two_ticked.png');
    await press(page, 'Enter');
    await until('save accepted', async () => (await debug(page)).open === false, 8000);
    await until('both downloads finished', () => collector.queue.list().filter((j) => j.state === 'done' || j.state === 'failed').length === 2, 120000, 500);
    const ids = collector.library.all().map((c) => c.id).sort();
    check('each item saved under its own id', ids.join() === `ig_${code}_1,ig_${code}_3`, ids.join());
    check('both files exist', ids.every((id) => fs.existsSync(path.join(cfg.clipLibrary, 'media', `${id}.mp4`))), `in ${cfg.clipLibrary} (size ${size.join('x')})`);
    await press(page, 's');
    await until('panel reopened', async () => (await debug(page)).clip?.status === 'ready');
    d = await debug(page);
    check('reopening shows which items are saved', d.clip.saved.sort().join() === '1,3', d.clip.saved.join());
    await shot(page, 'collector_09_some_saved.png');
  }

  if (mode === 'ytdlp') {
    // the fallback path, without a browser page: ask yt-dlp about the link, then let it download into the throwaway library
    const [link] = rest;
    const res = await fetch(`${base}/api/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: link }) });
    const found = await res.json();
    check('yt-dlp can read the link without a login', res.ok && !!found.media, res.ok ? `${found.media.site} @${found.media.username} ${found.media.items.length} item(s) via ${found.media.items[0].via}` : found.error);
    if (res.ok && found.media) {
      const m = found.media;
      const save = await fetch(`${base}/api/save`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site: m.site, key: m.key, url: m.url, username: m.username, caption: m.caption, of: m.items.length, items: m.items.slice(0, 1), meta: { category: 'fall', tags: ['test'], score: 5 } }) });
      check('save accepted', save.ok, JSON.stringify(await save.json()));
      const job = await until('yt-dlp download finished', () => collector.queue.list().find((j) => j.state === 'done' || j.state === 'failed'), 200000, 500);
      check('yt-dlp download finished', job.state === 'done', job.error || job.id);
      const rec = collector.library.get(job.id);
      if (rec) check('file and record written', fs.existsSync(path.join(cfg.clipLibrary, rec.file)), `${rec.id} ${rec.media.width}x${rec.media.height} ${rec.media.duration}s ${(rec.media.bytes / 1048576).toFixed(2)} MB`);
    }
  }

  if (mode === 'label') {
    // change a saved clip's labels through the library page, the way the owner would
    const [id, catName, score, tagList = ''] = rest;
    const lib = await openTab(`${base}/library/`);
    await until('library grid', () => inPage(lib, `document.querySelectorAll('#grid .clip').length > 0`), 10000);
    const at = (expr) => inPage(lib, `(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const clickAt = async (expr) => {
      const p = await at(expr);
      if (!p) throw new Error(`not found: ${expr}`);
      await click(lib, p[0], p[1]);
    };
    await clickAt(`[...document.querySelectorAll('#grid .clip')].find((c) => c.querySelector('img')?.src.includes(${JSON.stringify(id)}))?.querySelector('.meta')`);
    await until('clip window', () => inPage(lib, `!document.querySelector('#modal').hidden`), 5000);
    await clickAt(`[...document.querySelectorAll('#modal .cats .chip')].find((c) => c.textContent === ${JSON.stringify(catName)})`);
    while (await at(`document.querySelector('#modal .tagbox .tag button')`)) await clickAt(`document.querySelector('#modal .tagbox .tag button')`);
    await clickAt(`document.querySelector('#modal .tagbox input')`);
    for (const t of tagList.split(',').map((x) => x.trim()).filter(Boolean)) {
      await type(lib, t);
      await press(lib, 'Enter');
    }
    await clickAt(`[...document.querySelectorAll('#modal .scores .btn')].find((b) => b.textContent === ${JSON.stringify(String(score))})`);
    await shot(lib, 'collector_10_library_edit.png');
    await clickAt(`[...document.querySelectorAll('#modal .buttons .btn')].find((b) => b.textContent === 'Save changes')`);
    await until('window closed', () => inPage(lib, `document.querySelector('#modal').hidden`), 5000);
    const rec = collector.library.get(id);
    check('labels changed through the library page', rec.score === Number(score) && rec.tags.join() === tagList.split(',').map((x) => x.trim()).join(), `${rec.category}  score ${rec.score}  [${rec.tags.join(', ')}]`);
    await sleep(500);
    await shot(lib, 'collector_03_library.png');
  }

  if (mode === 'home') {
    const home = await openTab(`${base}/`);
    await until('home card', () => inPage(home, `!!document.querySelector('#home-collector button')`), 10000);
    await sleep(500);
    await shot(home, 'collector_11_home_card.png');
    log('card text:', await inPage(home, `document.querySelector('#home-collector').innerText`));
  }

  if ((mode === 'save' && !tempLibrary) || mode === 'library') {
    const lib = await openTab(`${base}/library/`);
    await until('library grid', () => inPage(lib, `document.querySelectorAll('#grid .clip').length > 0`), 10000);
    await sleep(600);
    await shot(lib, 'collector_03_library.png');
    const id = mode === 'library' ? rest[0] : null;
    const at = await inPage(lib, `(() => { const b = document.querySelector('#grid .clip'); const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + 60]; })()`);
    await click(lib, at[0], at[1]);
    await until('clip window', () => inPage(lib, `!document.querySelector('#modal').hidden`), 5000);
    await sleep(900);
    await shot(lib, 'collector_06_library_clip.png');
    check('library page lists the clip and opens it', true, id || '');
  }
} catch (err) {
  failed = true;
  log('ERROR', err.message);
} finally {
  await collector.browser.close();
  log(failed ? 'RESULT: some checks failed' : 'RESULT: all checks passed');
  process.exit(failed ? 1 : 0);
}
