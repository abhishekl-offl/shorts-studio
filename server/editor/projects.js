// Projects on disk: projects/<id>/project.json is the working cut, baseline.json is the first cut as it was
// handed to the owner (kept so the final cut can be compared with it), history/ holds a copy per export.
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../lib/config.js';
import { probe } from '../lib/ff.js';
import { HttpError } from '../lib/http.js';
import { readJson, writeJson } from '../lib/store.js';
import { totalDuration } from '../../web/editor/model.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

export function projectDir(id) {
  if (!ID.test(id)) throw new HttpError(400, 'Bad project name');
  return path.join(cfg.projectsDir, id);
}

export function listProjects() {
  if (!fs.existsSync(cfg.projectsDir)) return [];
  return fs
    .readdirSync(cfg.projectsDir)
    .filter((id) => ID.test(id) && fs.existsSync(path.join(cfg.projectsDir, id, 'project.json')))
    .map((id) => {
      const file = path.join(cfg.projectsDir, id, 'project.json');
      const p = readJson(file, {});
      return { id, name: p.name || id, format: p.format || '', seconds: totalDuration(p), updated: fs.statSync(file).mtime.toISOString() };
    })
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export function loadProject(id) {
  const file = path.join(projectDir(id), 'project.json');
  if (!fs.existsSync(file)) throw new HttpError(404, 'No such project');
  return readJson(file);
}

export function loadBaseline(id) {
  return readJson(path.join(projectDir(id), 'baseline.json'), null);
}

function check(project) {
  if (!project || !Array.isArray(project.tracks)) throw new HttpError(400, 'Not a project');
  if (project.tracks.filter((t) => t.type === 'video').length !== 1) throw new HttpError(400, 'A project needs exactly one video track');
  for (const t of project.tracks) {
    if (!Array.isArray(t.items)) throw new HttpError(400, `Track ${t.id} has no items list`);
    for (const it of t.items) {
      if (typeof it.start !== 'number' || Number.isNaN(it.start)) throw new HttpError(400, `Item ${it.id} has no start time`);
      if (it.src) resolveSrc(it.src); // throws on a bad reference
    }
  }
}

/** Save the working cut. */
export function saveProject(id, project) {
  check(project);
  project.id = id;
  writeJson(path.join(projectDir(id), 'project.json'), project);
}

/**
 * The baseline is the first cut as it was handed to the owner. It is written the first time the project
 * is opened in the editor (or by `node cli.js baseline <id>`), and the export compares the final cut with it.
 */
export function ensureBaseline(id, { reset = false } = {}) {
  const base = path.join(projectDir(id), 'baseline.json');
  if (reset || !fs.existsSync(base)) writeJson(base, loadProject(id));
}

export function snapshot(id, project, stamp) {
  writeJson(path.join(projectDir(id), 'history', `${stamp}.json`), project);
}

/** Facts about every media file a project uses: {src: {duration, width, height, fps, hasAudio, hasVideo}}. */
export async function srcInfo(project) {
  const out = {};
  for (const t of project.tracks) {
    for (const it of t.items) {
      if (!it.src || out[it.src]) continue;
      const file = resolveSrc(it.src);
      out[it.src] = fs.existsSync(file) ? await probe(file) : { missing: true };
    }
  }
  return out;
}
