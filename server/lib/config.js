// Paths and settings. Everything lives inside the repository, so a fresh copy needs no settings: it only expects
// ffmpeg and ffprobe on the PATH and Google Chrome in its usual place.
// Override any key in a config.json next to package.json (not committed), or the port with PORT=... A folder there can
// be a full path or a path inside the repository.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // the repo

const defaults = {
  port: 4777,
  ffmpeg: 'ffmpeg', // found on the PATH, or a full path in config.json
  ffprobe: 'ffprobe',
  chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  clipLibrary: path.join(ROOT, 'libraries', 'clips'), // the clips: clips.json, media/, thumbs/, trash/
  sfxLibrary: path.join(ROOT, 'libraries', 'sfx'), // read only: sounds.json and sounds/
  reactionLibrary: path.join(ROOT, 'libraries', 'reactions'), // read only: reactions.json, reaction clips and meme images
  dataDir: path.join(ROOT, 'data'), // committed: categories, channels, layout. Not committed: taste/ (sound cuts, judgments)
  projectsDir: path.join(ROOT, 'projects'),
  exportsDir: path.join(ROOT, 'exports'),
  localDir: path.join(ROOT, 'local'), // caches, logs, the built text reader: never committed
};

function load() {
  let over = {};
  const file = path.join(ROOT, 'config.json');
  if (fs.existsSync(file)) over = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cfg = { ...defaults, ...over };
  // resolveSrc compares paths as text, so every folder is made a full path with no slash at the end
  for (const k of ['clipLibrary', 'sfxLibrary', 'reactionLibrary', 'dataDir', 'projectsDir', 'exportsDir', 'localDir']) cfg[k] = path.resolve(ROOT, cfg[k]);
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  return cfg;
}

export const cfg = load();

// Media in a project is named by a short prefix instead of a full path, so projects stay portable and
// carry no user folder names:  clip:<path inside the clip library>   sfx:<file in the sound library's sounds/>
// rx:<path inside the reaction library>   proj:<path inside projects/>
const PREFIX = {
  sfx: () => path.join(cfg.sfxLibrary, 'sounds'),
  clip: () => cfg.clipLibrary,
  rx: () => cfg.reactionLibrary,
  proj: () => cfg.projectsDir,
};

/** Turn 'clip:media/x.mp4' into an absolute path. Throws if it escapes its folder. */
export function resolveSrc(src) {
  const i = String(src).indexOf(':');
  const base = PREFIX[String(src).slice(0, i)];
  if (i < 1 || !base) throw new Error(`Unknown media reference: ${src}`);
  const root = base();
  const abs = path.resolve(root, String(src).slice(i + 1));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(`Media reference leaves its folder: ${src}`);
  return abs;
}

/** The reverse: the shortest reference for an absolute path, or null if it is outside every known folder. */
export function toSrc(abs) {
  const order = ['sfx', 'rx', 'clip', 'proj'];
  for (const k of order) {
    const root = PREFIX[k]();
    if (abs.startsWith(root + path.sep)) return `${k}:${path.relative(root, abs).split(path.sep).join('/')}`;
  }
  return null;
}
