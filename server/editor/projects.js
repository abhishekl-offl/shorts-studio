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

/** The clip library files a project shows ('media/x.mp4'), in the order they first appear on the video track. */
export function clipFiles(p) {
  const tracks = [...(p.tracks || [])].sort((a, b) => (b.type === 'video') - (a.type === 'video'));
  const files = [];
  for (const t of tracks) {
    for (const it of [...(t.items || [])].sort((a, b) => a.start - b.start)) {
      // a cleaned copy (projects/<id>/media) names the library clip it was made from in clip_file
      const rel = typeof it.src === 'string' && it.src.startsWith('clip:') ? it.src.slice(5) : typeof it.clip_file === 'string' ? it.clip_file : null;
      if (rel && !files.includes(rel)) files.push(rel);
    }
  }
  return files;
}

/**
 * "Wildest pranks (Oops Diary)" and "Crocodile close calls, ranked" lose the channel and the closing ", ranked" (the
 * logo says the channel). A "ranked" inside the name stays: "Dogs, ranked by chaos".
 */
export function shortName(name, channel) {
  const names = [channel?.name, channel?.full_name].filter(Boolean).map((n) => n.toLowerCase());
  const short = String(name)
    .replace(/\s*\(([^)]*)\)/g, (all, inside) => (names.includes(inside.trim().toLowerCase()) ? '' : all))
    .replace(/,?\s+ranked(?=\s*(\([^)]*\))?\s*$)/i, '')
    .trim();
  return short || String(name);
}

export function listProjects() {
  if (!fs.existsSync(cfg.projectsDir)) return [];
  const channels = readJson(path.join(cfg.dataDir, 'channels.json'), {});
  return fs
    .readdirSync(cfg.projectsDir)
    .filter((id) => ID.test(id) && fs.existsSync(path.join(cfg.projectsDir, id, 'project.json')))
    .map((id) => {
      const file = path.join(cfg.projectsDir, id, 'project.json');
      let p;
      try {
        p = readJson(file, {});
      } catch {
        return null; // a project file being written by hand, or broken: left out, so the rest still list
      }
      const ch = channels[p.channel] || null;
      return {
        id,
        name: p.name || id,
        short: shortName(p.name || id, ch),
        format: p.format || '',
        channel: p.channel || null,
        channel_name: ch?.full_name || ch?.name || null,
        mark: ch?.mark || null,
        clips: clipFiles(p),
        seconds: totalDuration(p),
        updated: fs.statSync(file).mtime.toISOString(),
      };
    })
    .filter(Boolean)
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

/** The tracks every project has, top to bottom on the timeline. */
export function emptyTracks() {
  return [
    { id: 'video', type: 'video', name: 'Video', items: [] },
    { id: 'reactions', type: 'overlay', name: 'Reactions', items: [] },
    { id: 'graphics', type: 'graphics', name: 'Arrows', items: [] },
    { id: 'text', type: 'text', name: 'Text', items: [] },
    { id: 'voice', type: 'audio', role: 'voice', name: 'Voice', items: [] },
    { id: 'music', type: 'audio', role: 'music', name: 'Music', items: [] },
    { id: 'sfx', type: 'audio', role: 'sfx', name: 'Sound effects', items: [] },
  ];
}

/** A free project id made from a name: "Dog fails" -> dog_fails, dog_fails_2, ... */
export function freeProjectId(name) {
  const base = String(name || 'reel').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'reel';
  let id = base;
  for (let n = 2; fs.existsSync(path.join(cfg.projectsDir, id)); n++) id = `${base}_${n}`;
  return id;
}

/**
 * Start a project with clips in order, each at full length. `clips` are clip library ids or media
 * references (clip:..., proj:...). Returns the project. Throws an HttpError the page can show.
 */
/** True when the clip's watermark check found a mark or may have (and he did not answer no himself). */
export const hasMark = (clip) => {
  const wm = clip?.watermark;
  return !!wm && (wm.status === 'found' || (wm.status === 'unsure' && wm.by !== 'owner'));
};

export async function createProject({ id, name, format = 'ranking', channel = 'unreal', clips = [] }) {
  if (!clips.length) throw new HttpError(400, 'Pick at least one clip.');
  id = id || freeProjectId(name);
  if (fs.existsSync(path.join(projectDir(id), 'project.json'))) throw new HttpError(409, `There is already a project called ${id}.`);
  const library = readJson(path.join(cfg.clipLibrary, 'clips.json'), { clips: [] });
  const byId = new Map((Array.isArray(library) ? library : library.clips || []).map((c) => [c.id, c]));
  // the category names he reads ("Close call"), not the ids the library stores
  const catName = new Map((readJson(path.join(cfg.dataDir, 'categories.json'), { categories: [] }).categories || []).map((c) => [c.id, c.name]));
  const tracks = emptyTracks();
  const video = tracks[0].items;
  let start = 0;
  for (const [i, ref] of clips.entries()) {
    const clip = byId.get(ref);
    if (!clip && !ref.includes(':')) throw new HttpError(404, `There is no clip called ${ref} in the clip library. A new file takes a few seconds to appear.`);
    const src = clip ? `clip:${clip.file}` : ref;
    const file = resolveSrc(src);
    if (!fs.existsSync(file)) throw new HttpError(404, `${ref} is not in the clip library.`);
    const info = await probe(file);
    if (!info.hasVideo) throw new HttpError(400, `${ref} has no picture.`);
    // its category, or the name of its file when it has none yet
    const what = clip && (catName.get(clip.category) || path.basename(clip.file).replace(/\.[^.]+$/, ''));
    video.push({
      id: `v${i + 1}`,
      type: 'clip',
      src,
      in: 0,
      out: Math.round(info.duration * 1000) / 1000,
      start: Math.round(start * 1000) / 1000,
      gain_db: 0,
      label: clip ? `${i + 1}. ${what}` : `Clip ${i + 1}`,
      ...(clip ? { clip_id: clip.id } : {}),
      // another creator's mark (found, or maybe there) must never be cropped away: show such a clip whole
      ...(hasMark(clip) ? { fit: 'contain' } : {}),
    });
    start += info.duration;
  }
  const project = { version: 1, id, name: name || id, format, channel, width: 1080, height: 1920, fps: 30, brief: {}, tracks };
  saveProject(id, project);
  return project;
}
