// The clip library's web API: the clips and their labels, the folder they live in, and the background checks.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../lib/http.js';
import { readJson } from '../lib/store.js';
import { AI_STATUSES, cleanScore, Library } from './library.js';
import { FolderSync, MarkQueue } from './sync.js';

/** What the library half keeps in memory. Filled by register(); exported so tests can reach it. */
export const clipLibrary = {
  library: null,
  marks: null, // watermark checks, one at a time
  sync: null, // keeps the library in step with its media/ folder
};

export async function register(app, cfg) {
  const library = (clipLibrary.library = new Library(cfg.clipLibrary));
  const marks = (clipLibrary.marks = new MarkQueue({ library, dir: cfg.clipLibrary }));
  const sync = (clipLibrary.sync = new FolderSync({ library, dir: cfg.clipLibrary, marks }));
  library.ensureDirs();
  // tests that only need the routes turn the folder sync and the checks off
  if (!process.env.SS_NO_SYNC) {
    sync.start();
    marks.addAllDue();
  }

  const categories = () => readJson(path.join(cfg.dataDir, 'categories.json'), { max: 20, score_max: 10, categories: [] });
  // a file name may hold spaces or #: each part of the path is encoded for the address
  const url = (rel) => `/clips/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
  const clipOut = (c) => ({ ...c, media_url: url(c.file), thumb_url: c.thumb ? url(c.thumb) : null });

  app.get('/api/categories', () => categories());
  app.get('/api/tags', () => ({ tags: library.tags() }));
  app.get('/api/clips', () => ({ clips: library.all().map(clipOut) }));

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
    if ('ai' in body && !['yes', 'no', 'auto'].includes(body.ai)) throw new HttpError(400, 'AI must be yes, no or auto.');
    // Claude's verdict from the frames (node cli.js ai set): through here, so it never races the owner's own edits
    if ('ai_check' in body && (!AI_STATUSES.includes(body.ai_check?.status) || !String(body.ai_check?.why || '').trim())) throw new HttpError(400, `ai_check needs a status (${AI_STATUSES.join(', ')}) and why.`);
    if (!library.get(ctx.params.id)) throw new HttpError(404, 'No such clip.');
    let clip = Object.keys(changes).length ? library.patch(ctx.params.id, changes) : library.get(ctx.params.id);
    if ('watermark' in body) {
      clip = library.setWatermarkByOwner(ctx.params.id, body.watermark);
      if (body.watermark === 'auto' && clip.watermark.status === 'unchecked') marks.add(clip.id, { front: true });
    }
    if ('ai' in body) clip = library.setAiByOwner(ctx.params.id, body.ai);
    if ('ai_check' in body) clip = library.setAiByClaude(ctx.params.id, body.ai_check.status, body.ai_check.why);
    return { clip: clipOut(clip) };
  });

  app.post('/api/clips/:id/trash', (req, res, ctx) => {
    const clip = library.trash(ctx.params.id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    return { ok: true };
  });

  // run the watermark check again now (also when the owner has answered: the result is kept beside that answer)
  app.post('/api/clips/:id/check', (req, res, ctx) => {
    const clip = library.get(ctx.params.id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    if (clip.missing) throw new HttpError(409, 'The file for this clip is missing.');
    marks.add(clip.id, { front: true, force: true });
    return { ok: true, checks: marks.status() };
  });

  app.post('/api/reveal', async (req, res, ctx) => {
    const clip = library.get((await ctx.json()).id);
    if (!clip) throw new HttpError(404, 'No such clip.');
    spawn('open', ['-R', path.join(cfg.clipLibrary, clip.file)], { stdio: 'ignore' }).unref();
    return { ok: true };
  });

  // the folder and how the library is doing
  app.post('/api/library/open-folder', () => {
    const dir = path.join(cfg.clipLibrary, 'media');
    fs.mkdirSync(dir, { recursive: true });
    spawn('open', [dir], { stdio: 'ignore' }).unref();
    return { ok: true, dir };
  });
  app.post('/api/library/rescan', async () => {
    await sync.scan();
    return { ok: true };
  });
  app.get('/api/library/status', () => {
    const all = library.all();
    return {
      clips: all.length,
      needs_details: all.filter((c) => c.needs_details).length,
      missing: all.filter((c) => c.missing).length,
      checks: marks.status(),
      folder: path.join(cfg.clipLibrary, 'media'),
    };
  });

  // Only the two folders a page needs: the library's index and trash are not served.
  app.static('/clips/media/', path.join(cfg.clipLibrary, 'media'));
  app.static('/clips/thumbs/', path.join(cfg.clipLibrary, 'thumbs'));
}
