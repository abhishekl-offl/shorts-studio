// Editor routes: projects, media files, the sound library, saved cuts, judgments and exports.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../lib/config.js';
import { ffmpeg, probe, run } from '../lib/ff.js';
import { HttpError, sendFile } from '../lib/http.js';
import { readJson } from '../lib/store.js';
import { addJudgments, diffAgainstBaseline, loadLearned } from './learn.js';
import { getJob, pushFrame, startExport } from './export.js';
import { createProject, ensureBaseline, listProjects, loadBaseline, loadProject, saveProject, snapshot, srcInfo } from './projects.js';
import { cacheDir, keyFor, peaks } from './peaks.js';
import { loadReactions, warmReactionLeads } from './reactions.js';
import { trackArrow } from './track.js';
import { loadCuts, loadSounds, saveCut, warmLeads } from './sounds.js';

export async function register(app) {
  // Both library files are written by hand: a mistake in one is reported, and must not stop the server.
  const unread = (file) => (err) => console.error(`Could not read ${file}: ${err.message}`);
  warmLeads().catch(unread(path.join(cfg.sfxLibrary, 'sounds.json'))); // measured in the background; sounds gain a `lead` as they are done
  warmReactionLeads().catch(unread(path.join(cfg.reactionLibrary, 'reactions.json'))); // the same for see-through reaction clips that start empty

  app.get('/api/projects', () => listProjects());

  app.get('/api/projects/:id', async (req, res, { params }) => {
    const project = loadProject(params.id);
    ensureBaseline(params.id);
    return { project, srcInfo: await srcInfo(project) };
  });

  // Start a reel from clips picked in the clip library: {name, format, channel, clips: [ids in order]}
  app.post('/api/projects', async (req, res, { json }) => {
    const body = await json();
    const clips = Array.isArray(body.clips) ? body.clips.map(String).slice(0, 60) : [];
    const project = await createProject({ name: String(body.name || '').slice(0, 80) || 'New reel', format: body.format === 'oops_diary' ? 'oops_diary' : 'ranking', channel: body.channel === 'oops' ? 'oops' : 'unreal', clips });
    return { id: project.id, url: `/editor/?p=${encodeURIComponent(project.id)}`, seconds: project.tracks[0].items.reduce((n, it) => n + it.out - it.in, 0) };
  });

  // Claude's retention review of the latest export (written by Claude after tools/review_short.js), if any
  app.get('/api/projects/:id/review', (req, res, { params }) => {
    loadProject(params.id); // 404 for an unknown project
    const dir = path.join(cfg.projectsDir, params.id, 'review');
    const review = readJson(path.join(dir, 'review.json'), null);
    const sheets = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jpg') && !f.startsWith('_')).map((f) => `proj:${params.id}/review/${f}`) : [];
    return { review, sheets };
  });

  // Follow the person under an arrow's tip through its clip: {arrow, from} -> {keys, lost}
  app.post('/api/projects/:id/track', async (req, res, { params, json }) => {
    const body = await json();
    return trackArrow(loadProject(params.id), String(body.arrow || ''), Number(body.from));
  });

  app.put('/api/projects/:id', async (req, res, { params, json }) => {
    saveProject(params.id, await json());
    return { ok: true };
  });

  // Media by reference (see resolveSrc): only files inside the known folders can be reached.
  app.get('/file', (req, res, { query }) => {
    let file;
    try {
      file = resolveSrc(query.p || '');
    } catch (err) {
      throw new HttpError(400, err.message);
    }
    sendFile(req, res, file, { cache: 'private, max-age=3600' });
  });

  app.get('/api/probe', async (req, res, { query }) => probe(resolveSrc(query.p || '')));

  // One small still from a video, for the timeline.
  app.get('/api/frame', async (req, res, { query }) => {
    const file = resolveSrc(query.p || '');
    const t = Math.max(0, Math.round(Number(query.t || 0) * 10) / 10);
    const h = Math.round(Math.min(360, Math.max(36, Number(query.h) || 96))); // whole numbers only: one cache file per size
    const out = path.join(cacheDir('frames'), `${keyFor(file, t, h)}.jpg`);
    if (!fs.existsSync(out)) await ffmpeg(['-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `scale=-2:${h}`, '-q:v', '5', out]);
    sendFile(req, res, out, { cache: 'private, max-age=86400' });
  });

  app.get('/api/peaks', async (req, res, { query }) => peaks(resolveSrc(query.p || '')));

  app.get('/api/sounds', () => ({ ...loadSounds(), cuts: loadCuts(), learned: loadLearned() }));
  // ?wait=1 answers once every see-through clip's lead is measured (the editor asks again that way after it opens)
  app.get('/api/reactions', async (req, res, { query }) => {
    const warm = warmReactionLeads(); // also picks up clips added or re-cut since the server started
    if (query?.wait) await warm;
    return loadReactions();
  });
  // the shared layout (safe zones, clip area, text, arrow, watermark) and the channels' own marks
  app.get('/api/layout', () => ({ layout: readJson(path.join(cfg.dataDir, 'layout.json'), {}), channels: readJson(path.join(cfg.dataDir, 'channels.json'), {}) }));

  app.put('/api/cuts/:file', async (req, res, { params, json }) => {
    const body = await json();
    if (!(body.out > body.in) || body.in < 0) throw new HttpError(400, 'A cut needs an end after its start');
    return saveCut(params.file, body);
  });
  app.delete('/api/cuts/:file', (req, res, { params }) => saveCut(params.file, null));

  app.post('/api/judgments', async (req, res, { json }) => {
    const { project, events } = await json();
    if (!Array.isArray(events) || !events.length) return { ok: true };
    return { ok: true, learned: addJudgments(project, events) };
  });
  app.get('/api/learned', () => loadLearned());

  // ---- export ----
  // ?check=1 marks an export made only to look at the result (a test render): it is not recorded as the
  // owner's final cut, so it teaches nothing.
  app.post('/api/projects/:id/export', async (req, res, { params, query }) => {
    const project = loadProject(params.id);
    const job = await startExport(project, { name: params.id });
    job.done.then(() => {
      if (job.state !== 'done' || query.check) return;
      snapshot(params.id, project, job.stamp);
      const baseline = loadBaseline(params.id);
      addJudgments(params.id, [{ type: 'export', file: path.basename(job.file), summary: baseline ? diffAgainstBaseline(baseline, project) : null }]);
    });
    return { job: job.id };
  });

  const job = (id) => {
    const j = getJob(id);
    if (!j) throw new HttpError(404, 'No such export');
    return j;
  };
  app.get('/api/exports/:job', (req, res, { params }) => {
    const j = job(params.job);
    return { state: j.state, progress: j.progress, file: j.state === 'done' ? j.file : null, name: path.basename(j.file), error: j.error };
  });
  app.get('/api/exports/:job/project', async (req, res, { params }) => {
    const j = job(params.job);
    return { project: j.project, srcInfo: await srcInfo(j.project) };
  });
  app.post('/api/exports/:job/frame', async (req, res, { params, query, raw }) => {
    const j = job(params.job);
    await pushFrame(j, await raw(), Math.max(1, Number(query.count || 1)));
    return { ok: true };
  });
  app.post('/api/exports/:job/frames-done', (req, res, { params }) => {
    job(params.job).finishFrames?.();
    return { ok: true };
  });
  app.post('/api/exports/:job/page-error', async (req, res, { params, json }) => {
    const body = await json();
    job(params.job).failFrames?.(new Error(`Text layer page failed: ${body.message}`));
    return { ok: true };
  });
  app.get('/api/exports/:job/video', (req, res, { params }) => {
    const j = job(params.job);
    if (j.state !== 'done') throw new HttpError(409, 'Not ready');
    sendFile(req, res, j.file);
  });
  app.post('/api/exports/:job/reveal', async (req, res, { params }) => {
    const j = job(params.job);
    if (j.state !== 'done') throw new HttpError(409, 'Not ready');
    await run('open', ['-R', j.file]);
    return { ok: true };
  });
}
