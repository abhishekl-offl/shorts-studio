// The collector half of Shorts Studio: messages from the clip saver extension, the download queue, the clip
// library's web API, and the launcher for the clip browser window.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/config.js';
import { HttpError } from '../lib/http.js';
import { readJson, writeJson } from '../lib/store.js';
import { ClipBrowser } from './browser.js';
import { DownloadQueue } from './download.js';
import { MediaStore, permalink, shortcodeFromUrl } from './instagram.js';
import { cleanScore, cleanTags, clipId, Library } from './library.js';
import { FolderSync, MarkQueue } from './sync.js';
import { resolveLink } from './ytdlp.js';

const EXTENSION_DIR = path.join(ROOT, 'extension');

/** "0.2.0" vs "0.10.1": negative when a is older. */
export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}
const folderVersion = () => readJson(path.join(EXTENSION_DIR, 'manifest.json'), {}).version || null;

/** Everything the collector keeps in memory. Filled by register(); exported so tests and scripts can read it. */
export const collector = {
  cfg: null,
  store: null,
  library: null,
  queue: null,
  browser: null,
  marks: null, // watermark checks, one at a time
  sync: null, // keeps the library in step with its media/ folder
  // what we have heard from the clip saver extension since this server started
  ext: { seen_at: null, version: null, webdriver: null, install: null, where: null },
  // the last time a Shorts Studio home page reported in, from whatever browser it was open in
  homePage: null,
  // page data handed over by the extension: how many pieces, how many posts found in them, by where they came from
  captures: { pieces: 0, posts: 0, by_path: {} },
};

const categoriesFile = () => path.join(collector.cfg.dataDir, 'categories.json');
const categories = () => readJson(categoriesFile(), { max: 20, score_max: 10, categories: [] });
// written the first time the clip saver ever checks in, so later starts know it has been added to the profile
const saverFile = () => path.join(collector.cfg.localDir, 'clip_saver.json');

/** A captured Instagram post, in the shape the panel and the library page use. */
function instagramMedia(m) {
  return { ...m, site: 'instagram', key: m.shortcode, url: permalink(m.shortcode, m.product) };
}

/** Which items of a post are already in the library: {itemIndex: {id, category, tags, score, note}}. */
function savedItems(media) {
  const out = {};
  for (const c of collector.library.fromSource({ site: media.site, key: media.key })) {
    out[c.source?.item || 1] = { id: c.id, category: c.category, tags: c.tags || [], score: c.score, note: c.note || '' };
  }
  return out;
}

const withSaved = (media) => (media ? { media, saved: savedItems(media) } : { media: null, saved: {} });

/** Look a link up: first in what the browser has handed over, then with yt-dlp. */
async function resolveUrl(url) {
  if (!/^https?:\/\//i.test(String(url))) throw new HttpError(400, 'That is not a web link.');
  const code = shortcodeFromUrl(url);
  const seen = code && collector.store.get(code);
  if (seen?.complete) return instagramMedia(seen);
  try {
    return await resolveLink(collector.cfg, url);
  } catch (err) {
    throw new HttpError(404, err.message); // an expected answer ("no video at that link"), not a server fault
  }
}

/**
 * Save the chosen items of one post: queue a download for each new one, update the labels of ones already saved.
 * payload: {site, key, url, username, caption, taken_at, of, items: [{index, kind, url, via}], meta: {category, tags, score, note}}
 */
export function saveClips(payload) {
  const cats = categories();
  const meta = payload.meta || {};
  const category = cats.categories.some((c) => c.id === meta.category) ? meta.category : null;
  const score = cleanScore(meta.score, cats.score_max || 10);
  if (!category) throw new HttpError(400, 'Pick a category first.');
  if (!score) throw new HttpError(400, 'Pick a score first.');
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (!items.length) throw new HttpError(400, 'Tick at least one item.');
  if (!payload.site || !payload.key) throw new HttpError(400, 'This clip has no source to save from.');
  if (payload.url && !/^https?:\/\//i.test(payload.url)) throw new HttpError(400, 'That is not a web link.');
  const tags = cleanTags(meta.tags);
  const of = Number(payload.of) || items.length;
  const results = [];

  for (const it of items) {
    const item = Number(it.index) || 1;
    const id = clipId({ site: payload.site, key: payload.key, item, of });
    const labels = { category, tags, score, ...(meta.note !== undefined ? { note: meta.note } : {}) };
    const existing = collector.library.get(id);
    if (existing && fs.existsSync(path.join(collector.cfg.clipLibrary, existing.file))) {
      collector.library.patch(id, labels);
      results.push({ id, state: 'updated' });
      continue;
    }
    if (it.url && !/^https?:\/\//i.test(it.url)) throw new HttpError(400, 'That file link is not a web link.');
    const job = collector.queue.add({
      id,
      title: `${payload.username ? '@' + payload.username : payload.site}${of > 1 ? ` (${item} of ${of})` : ''}`,
      kind: it.kind === 'image' ? 'image' : 'video',
      site: payload.site,
      url: it.via === 'ytdlp' ? null : it.url || null,
      pageUrl: payload.url || null,
      item,
      of,
      record: {
        category,
        tags,
        score,
        note: String(meta.note || ''),
        source: {
          site: payload.site,
          url: payload.url || null,
          shortcode: payload.key,
          item,
          of,
          username: payload.username || null,
          caption: String(payload.caption || '').slice(0, 2200),
          taken_at: payload.taken_at || null,
        },
      },
    });
    results.push({ id, state: 'queued', job: job.job });
  }
  return { ok: true, results };
}

/** Page data the extension handed over: JSON the page received or carried. Returns how many posts were found. */
function takeCapture(msg) {
  let { url, body } = msg;
  if (typeof msg.packed === 'string') {
    try {
      ({ url, body } = JSON.parse(msg.packed));
    } catch {
      return { captured: 0 };
    }
  }
  if (typeof body !== 'string') return { captured: 0 };
  const n = collector.store.ingestBody(body);
  const c = collector.captures;
  c.pieces += 1;
  c.posts += n;
  const where = String(url || '').split('?')[0].slice(0, 60);
  if (where in c.by_path || Object.keys(c.by_path).length < 40) c.by_path[where] = (c.by_path[where] || 0) + 1;
  return { captured: n };
}

/** Messages from the clip saver: the Save clip panel in a page, or the extension's background part. */
export async function onPanel(msg) {
  const { store, library, queue } = collector;
  switch (msg.type) {
    case 'hello': {
      const cats = categories();
      return { categories: cats.categories, score_max: cats.score_max || 10, tags: library.tags().slice(0, 300), jobs: queue.list() };
    }
    case 'capture':
      return takeCapture(msg);
    case 'peek': {
      // cheap check while the owner scrolls: do we know this clip, is it saved already?
      const m = msg.shortcode && store.get(msg.shortcode);
      const saved = msg.shortcode ? library.fromSource({ site: 'instagram', key: msg.shortcode }) : library.fromSource({ url: msg.url });
      return { captured: !!m?.complete, saved: saved.length };
    }
    case 'clip': {
      const m = store.get(msg.shortcode);
      return { ...withSaved(m ? instagramMedia(m) : null), complete: !!m?.complete };
    }
    case 'scripts': {
      // JSON blobs the panel read out of the page it is on (data the page already had)
      for (const blob of Array.isArray(msg.blobs) ? msg.blobs : []) store.ingestBody(String(blob));
      const m = store.get(msg.shortcode);
      return { ...withSaved(m ? instagramMedia(m) : null), complete: !!m?.complete };
    }
    case 'resolve':
      return withSaved(await resolveUrl(msg.url));
    case 'save':
      return saveClips(msg.payload || {});
    case 'queue':
      return { jobs: queue.list() };
    case 'tags':
      return { tags: library.tags().slice(0, 300) };
    default:
      throw new HttpError(400, `Unknown message: ${msg.type}`);
  }
}

/**
 * Remember that the clip saver spoke to us, and what it said about its browser.
 * Each Chrome profile the saver is added to has its own install id (made by the saver itself). The first time an
 * id is heard: if the separate clip browser window is not running, it is his own Chrome; if that window was started
 * a moment ago, it is the window's. Otherwise we cannot tell.
 */
function noteSaver(msg) {
  const e = collector.ext;
  const now = Date.now();
  e.seen_at = now;
  if (msg.type !== 'hello') return;
  if (msg.version) e.version = String(msg.version).slice(0, 20);
  if (typeof msg.webdriver === 'boolean') e.webdriver = msg.webdriver; // false in a normal window: the page does not see automation
  const saved = readJson(saverFile(), null) || { first_seen_at: new Date(now).toISOString(), version: e.version };
  saved.version = e.version || saved.version;
  const install = typeof msg.install === 'string' && /^[a-z0-9]{8,40}$/i.test(msg.install) ? msg.install : null;
  if (install) {
    saved.installs ||= {};
    let rec = saved.installs[install];
    if (!rec) {
      const windowOpen = collector.browser.running() != null;
      const justStarted = collector.browser.launchedAt != null && now - collector.browser.launchedAt < 90000;
      const where = !windowOpen ? 'own' : justStarted && !Object.values(saved.installs).some((r) => r.where === 'separate') ? 'separate' : null;
      rec = saved.installs[install] = { where, first_seen_at: new Date(now).toISOString() };
    }
    rec.last_seen_at = new Date(now).toISOString();
    rec.version = e.version;
    e.install = install;
    e.where = rec.where;
    writeJson(saverFile(), saved);
  } else if (!fs.existsSync(saverFile())) writeJson(saverFile(), saved);
}

/** Is the clip browser open, and has the clip saver in it been heard from? */
export function browserStatus() {
  const { cfg, browser, ext } = collector;
  const b = browser.status();
  const now = Date.now();
  const open = b.state === 'open';
  const saved = readJson(saverFile(), null);
  const installs = Object.values(saved?.installs || {});
  const latest = folderVersion();
  return {
    state: b.state,
    launched_at: b.launched_at,
    extension: {
      id: cfg.extensionId,
      dir: EXTENSION_DIR,
      version: ext.version,
      folder_version: latest,
      // the saver in a browser is older than the one in the folder: it needs a reload on chrome://extensions
      needs_reload: !!(ext.version && latest && compareVersions(ext.version, latest) < 0),
      added_before: !!saved, // it has checked in at least once, ever
      seen_at: ext.seen_at ? new Date(ext.seen_at).toISOString() : null,
      seconds_ago: ext.seen_at ? Math.round((now - ext.seen_at) / 1000) : null,
      // heard from in the last 45 seconds (a Shorts Studio page with the saver says hello every 30)
      connected: ext.seen_at != null && now - ext.seen_at < 45000,
      // heard from since this window was started (or, for a window that was already open, since the server started)
      seen_this_session: open && ext.seen_at != null && (browser.launchedAt == null || ext.seen_at >= browser.launchedAt),
      webdriver: ext.webdriver,
      // which browser it was last heard from: 'own' (his usual Chrome), 'separate' (the clip browser window) or null
      where: ext.where,
      in_own_chrome: installs.some((r) => r.where === 'own'),
      in_window: installs.some((r) => r.where === 'separate'),
    },
    home_page: collector.homePage,
  };
}

export async function register(app, cfg) {
  collector.cfg = cfg;
  collector.store = new MediaStore();
  collector.library = new Library(cfg.clipLibrary);
  collector.queue = new DownloadQueue({ cfg, library: collector.library });
  collector.browser = new ClipBrowser({
    chrome: cfg.chrome,
    profileDir: process.env.SS_BROWSER_PROFILE || path.join(cfg.localDir, 'browser_profile'), // the override is for tests
  });
  const saverOrigin = `chrome-extension://${cfg.extensionId}`;
  const home = `http://127.0.0.1:${cfg.port}/`;

  // watermark checks and the media/ folder (tests that only need the message route can turn these off)
  collector.marks = new MarkQueue({ library: collector.library, dir: cfg.clipLibrary });
  collector.sync = new FolderSync({ library: collector.library, dir: cfg.clipLibrary, busy: () => new Set(collector.queue.activeIds()), marks: collector.marks });
  collector.queue.on('saved', (id) => collector.marks.add(id));
  if (!process.env.SS_NO_SYNC) {
    collector.library.ensureDirs();
    collector.sync.start();
    collector.marks.addAllDue();
  }

  // a file name may hold spaces or #: each part of the path is encoded for the address
  const url = (rel) => `/clips/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
  const clipOut = (c) => ({ ...c, media_url: url(c.file), thumb_url: c.thumb ? url(c.thumb) : null });

  // ---- the clip saver extension
  app.post('/api/ext', async (req, res, ctx) => {
    const body = await ctx.json();
    const msg = body?.msg;
    if (!msg || typeof msg.type !== 'string') throw new HttpError(400, 'Bad message.');
    if (req.headers.origin === saverOrigin) noteSaver(msg);
    return (await onPanel(msg)) || {};
  });

  // ---- the clip library
  app.get('/api/categories', () => categories());
  app.get('/api/tags', () => ({ tags: collector.library.tags() }));
  app.get('/api/clips', () => ({ clips: collector.library.all().map(clipOut) }));

  app.patch('/api/clips/:id', async (req, res, ctx) => {
    const body = await ctx.json();
    const cats = categories();
    const changes = {};
    if ('category' in body) {
      if (!cats.categories.some((c) => c.id === body.category)) throw new HttpError(400, 'Unknown category.');
      changes.category = body.category;
    }
    if ('tags' in body) changes.tags = body.tags;
    if ('score' in body) {
      changes.score = cleanScore(body.score, cats.score_max || 10);
      if (!changes.score) throw new HttpError(400, `Score must be 1 to ${cats.score_max || 10}.`);
    }
    if ('note' in body) changes.note = body.note;
    if ('watermark' in body && !['yes', 'no', 'auto'].includes(body.watermark)) throw new HttpError(400, 'Watermark must be yes, no or auto.');
    if (!collector.library.get(ctx.params.id)) throw new HttpError(404, 'No such clip.');
    let clip = Object.keys(changes).length ? collector.library.patch(ctx.params.id, changes) : collector.library.get(ctx.params.id);
    if ('watermark' in body) {
      clip = collector.library.setWatermarkByOwner(ctx.params.id, body.watermark);
      if (body.watermark === 'auto' && clip.watermark.status === 'unchecked') collector.marks.add(clip.id, { front: true });
    }
    return { clip: clipOut(clip) };
  });

  app.post('/api/clips/:id/trash', (req, res, ctx) => {
    const clip = collector.library.trash(ctx.params.id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    return { ok: true };
  });

  // run the watermark check again now (also when he has given his own answer: the result is kept beside it)
  app.post('/api/clips/:id/check', (req, res, ctx) => {
    const clip = collector.library.get(ctx.params.id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    if (clip.missing) throw new HttpError(409, 'The file for this clip is missing.');
    collector.marks.add(clip.id, { front: true, force: true });
    return { ok: true, checks: collector.marks.status() };
  });

  // the folder and how the library is doing
  app.post('/api/library/open-folder', () => {
    const dir = path.join(cfg.clipLibrary, 'media');
    fs.mkdirSync(dir, { recursive: true });
    spawn('open', [dir], { stdio: 'ignore' }).unref();
    return { ok: true, dir };
  });
  app.post('/api/library/rescan', async () => {
    await collector.sync.scan();
    return { ok: true };
  });
  app.get('/api/library/status', () => {
    const all = collector.library.all();
    return {
      clips: all.length,
      needs_details: all.filter((c) => c.needs_details).length,
      missing: all.filter((c) => c.missing).length,
      checks: collector.marks.status(),
      folder: path.join(cfg.clipLibrary, 'media'),
    };
  });

  app.post('/api/save', async (req, res, ctx) => saveClips(await ctx.json()));
  app.get('/api/queue', () => ({ jobs: collector.queue.list() }));
  app.post('/api/resolve', async (req, res, ctx) => withSaved(await resolveUrl((await ctx.json()).url)));

  app.post('/api/reveal', async (req, res, ctx) => {
    const clip = collector.library.get((await ctx.json()).id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    spawn('open', ['-R', path.join(cfg.clipLibrary, clip.file)], { stdio: 'ignore' }).unref();
    return { ok: true };
  });

  // ---- the clip browser window (a plain Chrome with its own profile; see browser.js)
  const openBrowser = (urls) => {
    try {
      collector.browser.open(urls);
    } catch (err) {
      throw new HttpError(500, err.message);
    }
    return browserStatus();
  };
  app.post('/api/browser/open', () => {
    // Once the clip saver has been added, Instagram opens too. Before that only this home page opens: he adds
    // the saver on Chrome's Extensions page, which he has to open himself (Chrome ignores chrome:// addresses
    // given at launch; checked on Chrome 158).
    const pages = fs.existsSync(saverFile()) ? ['https://www.instagram.com/'] : [];
    return openBrowser(collector.browser.running() ? (pages.length ? pages : [home]) : [home, ...pages]);
  });
  app.get('/api/browser/status', () => browserStatus());
  // a Shorts Studio home page says which browser it is in (the home card sends this)
  app.post('/api/browser/hello', async (req, res, ctx) => {
    const body = await ctx.json();
    collector.homePage = { at: new Date().toISOString(), webdriver: typeof body.webdriver === 'boolean' ? body.webdriver : null, clip_saver: body.clip_saver ? String(body.clip_saver).slice(0, 20) : null };
    return browserStatus();
  });
  app.post('/api/extension/reveal', () => {
    spawn('open', ['-R', EXTENSION_DIR], { stdio: 'ignore' }).unref();
    return { ok: true };
  });

  // Only the two folders a page needs: the library's index and trash are not served.
  collector.library.ensureDirs();
  app.static('/clips/media/', path.join(cfg.clipLibrary, 'media'));
  app.static('/clips/thumbs/', path.join(cfg.clipLibrary, 'thumbs'));
}
