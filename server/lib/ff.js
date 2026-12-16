// Run ffmpeg / ffprobe / any command, and read a media file's basic facts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { cfg } from './config.js';

// A command with a time limit runs as its own process group: some commands start a second process that does the
// work (swiftc, or tools/track.py starting ffmpeg), so stopping only the first one would leave that one running.
const timedGroups = new Set();
function stopGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}
// A group of its own no longer hears the Terminal window closing, so stop what is left when the server stops.
process.on('exit', () => timedGroups.forEach(stopGroup));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(sig, () => {
    timedGroups.forEach(stopGroup);
    process.kill(process.pid, sig); // then stop as usual
  });
}

/** The error to show when a command did not start: plain words when ffmpeg or ffprobe is not there. */
export function startError(cmd, err) {
  if (err.code !== 'ENOENT' || (cmd !== cfg.ffmpeg && cmd !== cfg.ffprobe)) return err;
  const name = cmd === cfg.ffmpeg ? 'ffmpeg' : 'ffprobe';
  return Object.assign(new Error(`${name} was not found. Install ffmpeg (for example: brew install ffmpeg) or set the full path of "${name}" in config.json.`), { code: err.code, toolMissing: true });
}

/** Run a command to completion. Resolves {code, stdout, stderr}; rejects only if it cannot start. */
export function run(cmd, args, { input, onStderr, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: !!timeoutMs });
    const out = [];
    const err = [];
    let timer;
    if (timeoutMs && child.pid) {
      timedGroups.add(child.pid);
      timer = setTimeout(() => stopGroup(child.pid), timeoutMs);
    }
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => {
      err.push(d);
      if (onStderr) onStderr(d.toString());
    });
    child.on('error', (err) => reject(startError(cmd, err)));
    child.on('close', (code) => {
      clearTimeout(timer);
      timedGroups.delete(child.pid);
      resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

export async function ffmpeg(args, opts) {
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', ...args], opts);
  if (r.code !== 0) throw new Error(`ffmpeg failed (${r.code}): ${r.stderr.split('\n').slice(-6).join('\n')}`);
  return r;
}

const probeCache = new Map(); // path -> {mtimeMs, info}

/** {duration, width, height, fps, hasVideo, hasAudio, bytes} for a media file. Cached until the file changes. */
export async function probe(file) {
  const stat = fs.statSync(file);
  const hit = probeCache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit.info;
  const r = await run(cfg.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error(`ffprobe failed for ${file}: ${r.stderr.trim()}`);
  const j = JSON.parse(r.stdout);
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  let fps = null;
  if (v?.avg_frame_rate && v.avg_frame_rate !== '0/0') {
    const [n, d] = v.avg_frame_rate.split('/').map(Number);
    fps = d ? n / d : n;
  }
  // Phone videos are often stored sideways with a rotation flag; report the size as it is shown.
  const rot = Math.abs(Number(v?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0));
  const sideways = rot === 90 || rot === 270;
  const info = {
    duration: Number(j.format?.duration || v?.duration || a?.duration || 0),
    width: v ? (sideways ? v.height : v.width) : null,
    height: v ? (sideways ? v.width : v.height) : null,
    fps,
    hasVideo: !!v,
    hasAudio: !!a,
    audioChannels: a ? Number(a.channels) || null : null,
    bytes: stat.size,
  };
  probeCache.set(file, { mtimeMs: stat.mtimeMs, info });
  return info;
}
