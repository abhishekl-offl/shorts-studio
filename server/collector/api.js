// The collector half of Shorts Studio: the clip browser, the save panel's messages, the download queue,
// and the clip library's web API.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/config.js';
import { HttpError } from '../lib/http.js';
import { readJson } from '../lib/store.js';
import { ClipBrowser } from './browser.js';
import { DownloadQueue } from './download.js';
import { MediaStore, permalink, shortcodeFromUrl } from './instagram.js';
import { cleanScore, cleanTags, clipId, Library } from './library.js';
import { resolveLink } from './ytdlp.js';

/** Everything the collector keeps in memory. Filled by register(); exported so tests and scripts can drive it. */
export const collector = { cfg: null, store: null, library: null, queue: null, browser: null };

const categoriesFile = () => path.join(collector.cfg.dataDir, 'categories.json');
const categories = () => readJson(categoriesFile(), { max: 20, score_max: 10, categories: [] });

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

/** Look a link up: first in what the browser has captured, then with yt-dlp. */
async function resolveUrl(url) {
  if (!/^https?:\/\//i.test(String(url))) throw new HttpError(400, 'That is not a web link.');
  const code = shortcodeFromUrl(url);
  const seen = code && collector.store.get(code);
  if (seen?.complete) return instagramMedia(seen);
  return resolveLink(collector.cfg, url);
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

/** Messages from the save panel inside the clip browser. The reply goes back to the panel that asked. */
async function onPanel(msg, page) {
  const { store, library, queue } = collector;
  switch (msg.type) {
    case 'hello': {
      const cats = categories();
      return { categories: cats.categories, score_max: cats.score_max || 10, tags: library.tags().slice(0, 300), jobs: queue.list() };
    }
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
      // the panel read these JSON blobs out of the page it is on (data the page already had)
      for (const blob of Array.isArray(msg.blobs) ? msg.blobs : []) store.ingestBody(String(blob));
      const m = store.get(msg.shortcode);
      return { ...withSaved(m ? instagramMedia(m) : null), complete: !!m?.complete };
    }
    case 'resolve':
      return withSaved(await resolveUrl(msg.url));
    case 'save':
      return saveClips(msg.payload || {});
    case 'tags':
      return { tags: library.tags().slice(0, 300) };
    default:
      throw new Error(`Unknown message: ${msg.type}`);
  }
}

export async function register(app, cfg) {
  collector.cfg = cfg;
  collector.store = new MediaStore();
  collector.library = new Library(cfg.clipLibrary);
  collector.queue = new DownloadQueue({ cfg, library: collector.library });
  const env = process.env; // test switches only; a normal start uses none of them
  collector.browser = new ClipBrowser({
    chrome: cfg.chrome,
    profileDir: env.SS_BROWSER_PROFILE || path.join(cfg.localDir, 'browser_profile'),
    startUrls: env.SS_BROWSER_NO_START ? [] : [`http://127.0.0.1:${cfg.port}/`, 'https://www.instagram.com/'],
    headless: !!env.SS_BROWSER_HEADLESS,
    userAgent: env.SS_BROWSER_UA || null,
    windowSize: env.SS_BROWSER_HEADLESS ? '1440,900' : null,
    panelSource: () => fs.readFileSync(path.join(ROOT, 'web/collector/panel.js'), 'utf8'),
    store: collector.store,
    onPanel,
  });
  // tell every open panel when a download starts, ends or fails
  collector.queue.on('change', (job) => collector.browser.broadcast({ type: 'queue', job, jobs: collector.queue.list() }));

  const clipOut = (c) => ({ ...c, media_url: `/clips/${c.file}`, thumb_url: c.thumb ? `/clips/${c.thumb}` : null });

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
    const clip = collector.library.patch(ctx.params.id, changes);
    if (!clip) throw new HttpError(404, 'No such clip.');
    return { clip: clipOut(clip) };
  });

  app.post('/api/clips/:id/trash', (req, res, ctx) => {
    const clip = collector.library.trash(ctx.params.id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    return { ok: true };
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

  app.post('/api/browser/open', async () => {
    try {
      return await collector.browser.open();
    } catch (err) {
      throw new HttpError(500, err.message);
    }
  });
  app.get('/api/browser/status', () => collector.browser.status());

  // Only the two folders a page needs: the library's index and trash are not served.
  collector.library.ensureDirs();
  app.static('/clips/media/', path.join(cfg.clipLibrary, 'media'));
  app.static('/clips/thumbs/', path.join(cfg.clipLibrary, 'thumbs'));
}
