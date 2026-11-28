// Quality checks over the web API.
//   POST /api/qc/check {project: id}        check the project's newest export (and the project's placement)
//   POST /api/qc/check {file: <path>}       check a video inside exports/
//   GET  /api/qc/check?project=id           the last saved report for the project's newest export, or 404
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from '../lib/http.js';
import { readJson } from '../lib/store.js';
import { checkVideo, latestExport } from './check.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const running = new Map(); // file -> Promise of a report: the same check asked for twice runs once

export async function register(app, cfg) {
  const loadProject = (id) => {
    if (!ID.test(String(id || ''))) throw new HttpError(400, 'That is not a project name.');
    const p = readJson(path.join(cfg.projectsDir, id, 'project.json'), null);
    if (!p) throw new HttpError(404, 'No such project.');
    return p;
  };
  const insideExports = (file) => {
    const abs = path.resolve(String(file || ''));
    const root = path.resolve(cfg.exportsDir);
    if (!abs.startsWith(root + path.sep) || !/\.(mp4|mov)$/i.test(abs)) throw new HttpError(400, 'Only videos in the exports folder can be checked here.');
    if (!fs.existsSync(abs)) throw new HttpError(404, 'That video is not there.');
    return abs;
  };

  app.post('/api/qc/check', async (req, res, ctx) => {
    const body = await ctx.json();
    let project = null;
    let file;
    if (body.project) {
      project = loadProject(body.project);
      file = latestExport(project.id);
      if (!file) throw new HttpError(404, 'This reel has not been exported yet. Export it first.');
    } else file = insideExports(body.file);
    if (!running.has(file)) {
      running.set(
        file,
        checkVideo(file, { project }).finally(() => running.delete(file)),
      );
    }
    try {
      return await running.get(file);
    } catch (err) {
      throw new HttpError(500, err.message);
    }
  });

  app.get('/api/qc/check', (req, res, ctx) => {
    const project = loadProject(ctx.query.project);
    const file = latestExport(project.id);
    const rep = file && readJson(`${file}.check.json`, null);
    if (!rep) throw new HttpError(404, 'No check yet for the newest export.');
    return { ...rep, stale: rep.file !== file };
  });
}
