// Live checks of the collector. Not a unit test: `node --test` runs every file in test/, and without a mode
// this file does nothing.
//
//   node test/collector_live.js dry                                  panel on a neutral page, our own pages, server off
//   node test/collector_live.js save <instagram link> <category key> <score> <tag,tag>
//   node test/collector_live.js multi <instagram link>               a made-up post with several items
//   node test/collector_live.js library                              pictures of the real library page
//   node test/collector_live.js home                                 picture of the home card
//   node test/collector_live.js visible                              ONE visible plain Chrome (no debugger): navigator.webdriver
//
// Every mode but "visible" uses a hidden throwaway Chrome with its own temp profile. That Chrome is driven with a
// debugger, which is fine for a test and is exactly what the owner's clip browser never gets. The clip saver is
// loaded from a temp copy of extension/ with the port changed to the test port (4787); the real manifest is not
// touched. Clips go to a throwaway library unless the mode only looks at the real one. It never logs in anywhere.
const [, , mode, ...rest] = process.argv;
if (!mode) process.exit(0);

const { spawn } = await import('node:child_process');
const fs = (await import('node:fs')).default;
const os = (await import('node:os')).default;
const path = (await import('node:path')).default;

process.env.PORT = process.env.PORT || '4787';
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-live-${name}-`));
process.env.SS_BROWSER_PROFILE ||= tmp('plain-profile'); // only the "visible" mode starts a Chrome on it

const { cfg: realCfg, ROOT } = await import('../server/lib/config.js');
const { createApp } = await import('../server/lib/http.js');
const { register, collector, browserStatus } = await import('../server/collector/api.js');
const { shortcodeFromUrl } = await import('../server/collector/instagram.js');
const { Cdp } = await import('../tools/cdp.js');

const realLibrary = mode === 'library' || mode === 'home'; // these two only look
// Looking at the real library must not change it: no folder sync and no watermark checks writing to it.
if (realLibrary) process.env.SS_NO_SYNC = '1';
const cfg = { ...realCfg, localDir: tmp('local'), clipLibrary: realLibrary ? realCfg.clipLibrary : tmp('library') };
const SAVER = `chrome-extension://${cfg.extensionId}`;
const app = createApp({ port: cfg.port, extraOrigins: [SAVER] });
await register(app, cfg);
if (mode === 'home') {
  // the home page shows both halves; load the editor half too so its card is real
  try {
    await (await import('../server/editor/api.js')).register(app, cfg);
  } catch (err) {
    console.log('editor half not loaded:', err.message);
  }
}
app.static('/', path.join(ROOT, 'web'));
await app.listen();
const base = `http://127.0.0.1:${cfg.port}`;
const shots = path.join(realCfg.localDir, 'demo');
fs.mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
let failed = false;
const check = (name, ok, detail = '') => {
  if (!ok) failed = true;
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};
async function until(what, fn, ms = 20000, step = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(step);
  }
}

/** A copy of extension/ that talks to the test port. */
function testExtension() {
  const dir = tmp('extension');
  for (const f of fs.readdirSync(path.join(ROOT, 'extension'))) {
    const from = path.join(ROOT, 'extension', f);
    if (f === 'manifest.json' || f === 'config.js') fs.writeFileSync(path.join(dir, f), fs.readFileSync(from, 'utf8').replaceAll(':4777', `:${cfg.port}`));
    else fs.copyFileSync(from, path.join(dir, f)); // the icons are pictures: copied as they are
  }
  return dir;
}
const EXT_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8')).version;

/**
 * Press the clip saver's toolbar button (test only: the same message its background part sends on a click).
 * The saver has no "tabs" permission, so it cannot pick a tab by address: the message goes to every tab, and only
 * pages with the panel answer. Returns how many tabs answered.
 */
async function toolbar() {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const worker = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`${SAVER}/`));
  if (!worker) throw new Error('the clip saver background part is not running');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  const expression = `chrome.tabs.query({}).then((tabs) => Promise.all(tabs.map((t) => new Promise((ok) => chrome.tabs.sendMessage(t.id, { type: 'toggle-panel' }, () => ok(chrome.runtime.lastError ? 0 : 1)))))).then((a) => a.reduce((n, x) => n + x, 0))`;
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
  return r.result?.value;
}

// ---------------------------------------------------------------- the hidden test Chrome
let chrome = null;
let cdp = null;
const pages = new Map(); // sessionId -> {sessionId, targetId, contexts: Map}
async function startHiddenChrome() {
  chrome = spawn(
    cfg.chrome,
    ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', `--user-data-dir=${tmp('profile')}`, '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', '--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  cdp = new Cdp(chrome.stdio[3], chrome.stdio[4]);
  cdp.on('event', (method, params, sessionId) => {
    const page = pages.get(sessionId);
    if (!page) return;
    if (method === 'Runtime.executionContextCreated') page.contexts.set(params.context.id, params.context);
    else if (method === 'Runtime.executionContextDestroyed') page.contexts.delete(params.executionContextId);
    else if (method === 'Runtime.executionContextsCleared') page.contexts.clear();
  });
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: testExtension() });
  check('the test copy of the clip saver loads, with the id the server accepts', id === cfg.extensionId, id);
}
async function openTab(url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const page = { sessionId, targetId, contexts: new Map() };
  pages.set(sessionId, page);
  await cdp.send('Runtime.enable', {}, sessionId); // test only: lets us find the extension's script world
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Page.bringToFront', {}, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  return page;
}
const saverWorld = (page) => [...page.contexts.values()].reverse().find((c) => c.auxData?.type === 'isolated' && (c.origin === SAVER || /clip saver/i.test(c.name)));
const inPage = async (page, expression) => (await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, page.sessionId)).result.value;
async function inPanel(page, expression) {
  const world = saverWorld(page);
  if (!world) return null;
  const r = await cdp.send('Runtime.evaluate', { contextId: world.id, expression, returnByValue: true }, page.sessionId).catch(() => null);
  return r?.result?.value ?? null;
}
const debug = (page) => inPanel(page, 'globalThis.__ssDebug ? __ssDebug() : null');
async function shot(page, name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, page.sessionId);
  fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64'));
  log('screenshot', path.join(shots, name));
}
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
/** A logged-out visitor gets a sign-up window over the post. Close it the way a visitor would. */
async function closeSignUpWindow(page) {
  const at = await inPage(page, `(() => { const b = document.querySelector('div[role="dialog"] [aria-label="Close"]'); if (!b) return null; const r = (b.closest('[role="button"]') || b).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (at) await click(page, at[0], at[1]);
  await sleep(400);
}
const panelReady = (page) => until('panel ready', async () => (await debug(page))?.cats > 0, 25000);

try {
  if (mode === 'dry') {
    await startHiddenChrome();
    const page = await openTab('https://example.com/');
    // not a video site: the clip saver stays out of the way (no panel drawn, S does nothing) until its button is pressed
    await until('panel script in the page', async () => !!saverWorld(page), 15000);
    await sleep(800);
    check('on other sites nothing is drawn until the button is pressed', (await inPage(page, `!document.getElementById('shorts-studio-panel')`)) === true);
    await press(page, 's');
    await sleep(300);
    check('on other sites S does nothing', (await inPage(page, `!document.getElementById('shorts-studio-panel')`)) === true);
    check('the toolbar button reaches the tab', (await toolbar()) >= 1);
    await panelReady(page);
    await until('panel open', async () => (await debug(page)).open);
    await until('lookup finished', async () => (await debug(page)).clip?.status !== 'loading', 80000, 500);
    let d = await debug(page);
    check('a page with no video says so', d.clip.note === 'No video found on this page.', d.clip.note);
    await press(page, 'l');
    await press(page, '7');
    await press(page, '/');
    await type(page, 'test tag');
    await press(page, 'Enter');
    d = await debug(page);
    check('category, score and tag keys work', d.category === 'fail' && d.score === 7 && d.tags.join() === 'test tag');
    await press(page, 'Escape');
    check('Esc closes', (await debug(page)).open === false);

    const home = await openTab(`${base}/`);
    await until('home card', () => inPage(home, `!!document.querySelector('#home-collector button')`), 10000);
    await sleep(800);
    check('no panel on Shorts Studio’s own pages', (await inPage(home, `!document.getElementById('shorts-studio-panel')`)) === true && (await inPanel(home, 'typeof __ssDebug')) === 'undefined');
    check('the home page is marked by the clip saver', !!(await inPage(home, 'document.documentElement.dataset.clipSaver')), await inPage(home, 'document.documentElement.dataset.clipSaver'));
    const st = browserStatus();
    check('the server has heard from the clip saver', !!st.extension.seen_at && st.extension.version === EXT_VERSION, `seen ${st.extension.seconds_ago}s ago, version ${st.extension.version}`);
    check('it is not asked to reload (same version as the folder)', st.extension.needs_reload === false);
    log(`note: navigator.webdriver reported by this hidden test Chrome = ${st.extension.webdriver} (a hidden Chrome always says true; the "visible" mode checks a plain window)`);
    check('home card shows the clip saver as on', /Clip saver: on/.test(await inPage(home, `document.querySelector('#home-collector').innerText`)));

    // Shorts Studio off: the panel must say so plainly
    await new Promise((r) => app.server.close(r));
    app.server.closeAllConnections?.();
    const off = await openTab('https://example.com/?second');
    await until('panel script in the page', async () => !!saverWorld(off), 15000);
    await sleep(500);
    await toolbar(); // opens the panel in both example.com tabs; the second one is checked
    await until('panel open', async () => (await debug(off))?.open);
    await until('offline note', async () => /not running/.test((await debug(off)).clip?.note || ''), 15000).catch(() => {});
    d = await debug(off);
    check('with Shorts Studio off the panel says so', d.clip?.note === 'Shorts Studio is not running. Start it, then press S again.', d.clip?.note);
    await shot(off, 'collector_13_studio_off.png');
  }

  if (mode === 'save' || mode === 'multi') {
    const link = rest[0];
    const code = shortcodeFromUrl(link);
    if (!code) throw new Error('give an Instagram post or reel link');
    await startHiddenChrome();
    const page = await openTab(link);
    const media = await until('post data handed over by the clip saver', () => collector.store.get(code));
    check('post captured from the page by the clip saver', !!media.complete, `@${media.username}, ${media.items.length} item(s), ${media.items[0].kind} ${media.items[0].width}x${media.items[0].height}`);
    await panelReady(page);
    await sleep(2500); // let the page finish its own requests, to see what capture.js hands over
    log('page data handed over:', JSON.stringify(collector.captures));
    check('capture.js is in place in the page world', /realFetch/.test(await inPage(page, 'String(window.fetch)')) && /realOpen/.test(await inPage(page, 'String(XMLHttpRequest.prototype.open)')));
    // The hand-over from the page world to the panel world, without asking Instagram for anything: fire the same
    // DOM event capture.js fires, with a made-up post, and see it arrive in Shorts Studio.
    const fake = { url: '/graphql/query', body: JSON.stringify({ data: { items: [{ code: 'HandOverTest1', user: { username: 'handover' }, video_versions: [{ width: 2, height: 2, url: 'https://example.com/x.mp4' }] }] } }) };
    await inPage(page, `document.dispatchEvent(new CustomEvent('shorts-studio-capture', { detail: ${JSON.stringify(JSON.stringify(fake))} })), true`);
    const handed = await until('hand-over arrives', () => collector.store.get('HandOverTest1'), 6000).catch(() => null);
    check('data handed over in the page world reaches Shorts Studio (page world, panel, background, server)', handed?.username === 'handover', JSON.stringify(collector.captures.by_path));
    check('panel knows the clip on screen', (await debug(page)).ident?.key === code);
    await until('tab shows the clip is ready', async () => /ready|saved/.test((await debug(page)).tab), 6000).catch(() => {});
    check('tab marks the clip as ready', /ready|saved/.test((await debug(page)).tab), (await debug(page)).tab);

    if (mode === 'save') {
      const [, catKey = 'f', score = '6', tagList = ''] = rest;
      await press(page, 's'); // first with Instagram's sign-up window still open (it holds on to keyboard focus)
      await until('clip shown in the panel', async () => (await debug(page)).clip?.status === 'ready');
      let d = await debug(page);
      check('S opens the panel with the clip', d.open && d.clip.username === media.username, JSON.stringify(d.clip));
      check('a single video is ticked by itself', d.picked.join() === '1');
      await shot(page, 'collector_00_panel_over_signup_window.png');
      await press(page, 'Escape');
      check('Esc closes the panel', (await debug(page)).open === false);
      await closeSignUpWindow(page);
      await press(page, 's');
      await until('panel open again', async () => (await debug(page)).open);
      await shot(page, 'collector_01_panel.png');
      await press(page, catKey);
      await press(page, score === '10' ? '0' : score);
      d = await debug(page);
      check('letter key picks the category', !!d.category, d.category);
      check('digit key picks the score', d.score === Number(score), String(d.score));
      const focusBefore = await inPage(page, 'document.activeElement && document.activeElement.tagName');
      await press(page, '/');
      const tags = tagList.split(',').map((t) => t.trim()).filter(Boolean);
      for (const t of tags) {
        await type(page, t);
        await press(page, 'Enter');
      }
      d = await debug(page);
      check('tags typed in the panel', d.tags.join() === tags.join(), d.tags.join());
      check('keys in the panel did not reach the page', (await inPage(page, 'document.activeElement && document.activeElement.tagName')) === focusBefore);
      await shot(page, 'collector_02_filled.png');
      await press(page, 'Enter'); // empty tags box: Enter downloads
      await until('save accepted', async () => (await debug(page)).open === false, 8000);
      d = await debug(page);
      check('panel closes with a "Saved" note', /Saved|Updated/.test(d.toast), d.toast);
      await shot(page, 'collector_02b_saved_note.png');
      const job = await until('download finished', () => collector.queue.list().find((j) => j.state === 'done' || j.state === 'failed'), 120000, 500);
      check('download finished', job.state === 'done', job.error || job.id);
      const rec = collector.library.get(job.id);
      check('record written to clips.json', !!rec, rec ? `${rec.id}  ${rec.category}  score ${rec.score}  [${rec.tags.join(', ')}]` : '');
      if (rec) {
        check('video file saved', fs.existsSync(path.join(cfg.clipLibrary, rec.file)), `${rec.file}  ${(rec.media.bytes / 1048576).toFixed(2)} MB  ${rec.media.width}x${rec.media.height}  ${rec.media.duration}s  audio=${rec.media.has_audio}`);
        check('thumbnail saved', !!rec.thumb && fs.existsSync(path.join(cfg.clipLibrary, rec.thumb)), rec.thumb || '');
      }
      await until('panel saw the download finish', async () => (await debug(page)).jobs.some((j) => j.endsWith(':done')), 8000).catch(() => {});
      check('the panel learns the download finished (by asking, while it has downloads)', (await debug(page)).jobs.some((j) => j.endsWith(':done')), (await debug(page)).jobs.join());
      await until('tab shows Saved', async () => /saved/.test((await debug(page)).tab), 4000).catch(() => {});
      check('tab now shows the clip is saved', /saved/.test((await debug(page)).tab));
      await press(page, 's');
      await until('panel shows saved clip', async () => (await debug(page)).clip?.status === 'ready');
      d = await debug(page);
      check('pressing S again shows it as already saved, labels filled in', d.button === 'Update' && d.category === rec?.category && d.score === rec?.score, `${d.button} ${d.category} ${d.score}`);
      await shot(page, 'collector_04_already_saved.png');
      await press(page, 'Escape');
      log('library used for this run (throwaway):', cfg.clipLibrary);
    } else {
      // A post with several items, made up from the real post on the page (same file link, four times, one as a photo)
      const one = media.items[0];
      collector.store.put({ ...media, product: 'post', items: [1, 2, 3, 4].map((i) => ({ ...one, index: i, ...(i === 2 ? { kind: 'image', url: one.thumb, duration: null } : {}) })) });
      await closeSignUpWindow(page);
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
      await click(page, d.items_at[0][0], d.items_at[0][1]);
      await click(page, d.items_at[2][0], d.items_at[2][1]);
      d = await debug(page);
      check('clicking pictures ticks items 1 and 3', d.picked.sort().join() === '1,3', d.picked.join());
      check('button counts the clips', d.button === 'Download 2 clips', d.button);
      await shot(page, 'collector_08_two_ticked.png');
      await press(page, 'Enter');
      await until('save accepted', async () => (await debug(page)).open === false, 8000);
      await until('both downloads finished', () => collector.queue.list().filter((j) => j.state === 'done' || j.state === 'failed').length === 2, 120000, 500);
      const ids = collector.library.all().map((c) => c.id).sort();
      check('each item saved under its own id', ids.join() === `ig_${code}_1,ig_${code}_3`, ids.join());
      check('both files exist', ids.every((id) => fs.existsSync(path.join(cfg.clipLibrary, 'media', `${id}.mp4`))));
      await press(page, 's');
      await until('panel reopened', async () => (await debug(page)).clip?.status === 'ready');
      d = await debug(page);
      check('reopening shows which items are saved', d.clip.saved.sort().join() === '1,3', d.clip.saved.join());
      await shot(page, 'collector_09_some_saved.png');
    }
  }

  if (mode === 'library') {
    await startHiddenChrome();
    const lib = await openTab(`${base}/library/`);
    await until('library grid', () => inPage(lib, `document.querySelectorAll('#grid .clip').length > 0`), 10000);
    await sleep(600);
    await shot(lib, 'collector_03_library.png');
    const at = await inPage(lib, `(() => { const r = document.querySelector('#grid .clip').getBoundingClientRect(); return [r.x + r.width / 2, r.y + 60]; })()`);
    await click(lib, at[0], at[1]);
    await until('clip window', () => inPage(lib, `!document.querySelector('#modal').hidden`), 5000);
    await sleep(900);
    await shot(lib, 'collector_06_library_clip.png');
    check('library page lists the clip and opens it', true);
  }

  if (mode === 'home') {
    // a browser without the clip saver, as the owner sees the card before setup
    chrome = spawn(cfg.chrome, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${tmp('profile')}`, '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    cdp = new Cdp(chrome.stdio[3], chrome.stdio[4]);
    cdp.on('event', () => {});
    const home = await openTab(`${base}/`);
    await until('home card', () => inPage(home, `!!document.querySelector('#home-collector ol')`), 10000);
    await sleep(900);
    await shot(home, 'collector_12_home_setup.png');
    log('card text:\n' + (await inPage(home, `document.querySelector('#home-collector').innerText`)));
  }

  if (mode === 'visible') {
    // ONE visible, plain Chrome: no debugger, no automation switch, throwaway profile, no Instagram. Shows a window.
    // (If SS_BROWSER_PROFILE names a test window that is still open, its window is used again: no second launch.)
    const already = collector.browser.running() !== null;
    const first = collector.browser.open(already ? [`${base}/`] : ['about:blank', `${base}/`]);
    check(already ? 'the test window that was still open got the page as a new tab' : 'launcher started a new window', first.was_running === already);
    const pid = await until('Chrome holds the profile lock', () => collector.browser.running(), 20000);
    try {
      check('status says the clip browser is open', browserStatus().state === 'open', `pid ${pid}`);
      const hello = await until('the home page in that window reports in', () => collector.homePage, 30000);
      log(`RESULT navigator.webdriver in a plain launch = ${hello.webdriver}   (clip saver present in that profile: ${hello.clip_saver ? 'yes' : 'no'})`);
      check('navigator.webdriver is false in the plain window', hello.webdriver === false, String(hello.webdriver));
      const cmd = (await import('node:child_process')).execFileSync('ps', ['-p', String(pid), '-o', 'args=']).toString();
      check('that Chrome was started without any debugging or automation switch', !/remote-debugging|enable-automation|AutomationControlled|load-extension|headless/.test(cmd), cmd.replace(/^.*?Google Chrome\s*/, '').trim().slice(0, 200));
    } finally {
      process.kill(pid, 'SIGTERM'); // quit that Chrome, whatever happened above
      await until('that Chrome has quit', () => collector.browser.running() === null, 15000).catch(() => {});
      check('the test window is closed again', collector.browser.running() === null);
    }
  }
} catch (err) {
  failed = true;
  log('ERROR', err.message);
} finally {
  if (cdp) await cdp.send('Browser.close').catch(() => {});
  if (chrome) {
    await Promise.race([new Promise((r) => (chrome.exitCode !== null ? r() : chrome.once('exit', r))), sleep(4000)]);
    if (chrome.exitCode === null) chrome.kill('SIGKILL');
  }
  log(failed ? 'RESULT: some checks failed' : 'RESULT: all checks passed');
  process.exit(failed ? 1 : 0);
}
