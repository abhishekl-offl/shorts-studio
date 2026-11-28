// Paths and settings. Everything defaults to the channel folder this repo sits in, so nothing needs configuring.
// Override any key in a config.json next to package.json (not committed), or the port with PORT=...
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // the repo
export const YT = path.resolve(ROOT, '..'); // the channel folder: holds tools/, sfx_library/, clip_library/

const defaults = {
  port: 4777,
  ffmpeg: path.join(YT, 'tools/ffmpeg/bin/ffmpeg'),
  ffprobe: path.join(YT, 'tools/ffmpeg/bin/ffprobe'),
  ytdlp: path.join(YT, 'tools/yt-dlp/yt-dlp_macos'),
  chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  sfxLibrary: path.join(YT, 'sfx_library'), // read only: the owner's scores and tags live there
  clipLibrary: path.join(YT, 'clip_library'), // downloaded clips: clips.json, media/, thumbs/, trash/
  reactionLibrary: path.join(YT, 'reaction_library'), // read only: reaction clips and meme images, the owner's scores and tags
  dataDir: path.join(ROOT, 'data'), // small state that is committed: categories, sound cuts, judgments
  projectsDir: path.join(ROOT, 'projects'),
  exportsDir: path.join(ROOT, 'exports'),
  localDir: path.join(ROOT, 'local'), // browser profile, caches, logs: never committed
  // The clip saver extension (extension/) has a fixed id, set by the "key" in its manifest.
  // The server accepts requests from that one extension and from its own pages, nothing else.
  extensionId: 'bcpcdibfhaabnemckhidfcjjehkekgbb',
};

function load() {
  let over = {};
  const file = path.join(ROOT, 'config.json');
  if (fs.existsSync(file)) over = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cfg = { ...defaults, ...over };
  if (process.env.PORT) cfg.port = Number(process.env.PORT);
  return cfg;
}

export const cfg = load();

// Media in a project is named by a short prefix instead of a full path, so projects stay portable and
// carry no user folder names:  yt:<path inside the channel folder>   sfx:<file in sfx_library/sounds>
// clip:<path inside clip_library>   rx:<path inside reaction_library>   proj:<path inside projects/>
const PREFIX = {
  yt: () => YT,
  sfx: () => path.join(cfg.sfxLibrary, 'sounds'),
  clip: () => cfg.clipLibrary,
  rx: () => cfg.reactionLibrary,
  proj: () => cfg.projectsDir,
};

/** Turn 'yt:research/x.mp4' into an absolute path. Throws if it escapes its folder. */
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
  const order = ['sfx', 'rx', 'clip', 'proj', 'yt'];
  for (const k of order) {
    const root = PREFIX[k]();
    if (abs.startsWith(root + path.sep)) return `${k}:${path.relative(root, abs).split(path.sep).join('/')}`;
  }
  return null;
}
