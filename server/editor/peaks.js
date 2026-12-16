// The loudness outline of a sound file: the peak of every 10 ms, 0..1. Drawn as the waveform on the
// timeline, and used to find where a sound really starts.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../lib/config.js';
import { startError } from '../lib/ff.js';

export function cacheDir(name) {
  const dir = path.join(cfg.localDir, 'cache', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
export const keyFor = (file, ...parts) => crypto.createHash('sha1').update([file, fs.statSync(file).mtimeMs, ...parts].join('|')).digest('hex');

export async function peaks(file) {
  const out = path.join(cacheDir('peaks'), `${keyFor(file)}.json`);
  if (fs.existsSync(out)) return JSON.parse(fs.readFileSync(out, 'utf8'));
  const pcm = await new Promise((resolve, reject) => {
    const child = spawn(cfg.ffmpeg, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.on('error', (err) => reject(startError(cfg.ffmpeg, err)));
    child.on('close', () => resolve(Buffer.concat(chunks)));
  });
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
  const step = 80; // 10 ms at 8 kHz
  const list = [];
  for (let i = 0; i < samples.length; i += step) {
    let m = 0;
    for (let j = i; j < Math.min(samples.length, i + step); j++) m = Math.max(m, Math.abs(samples[j]));
    list.push(Math.round((m / 32768) * 100) / 100);
  }
  const data = { per_second: 100, peaks: list };
  fs.writeFileSync(out, JSON.stringify(data));
  return data;
}

/**
 * Seconds of near silence before a sound really starts (its lead-in). Many meme sounds have one, and a
 * sound placed on a hit must start playing from here or it lands late.
 */
export function leadOf(data, frac = 0.25) {
  const max = Math.max(0, ...data.peaks);
  if (max <= 0) return 0;
  const threshold = Math.max(frac < 0.25 ? 0.03 : 0.06, frac * max);
  const i = data.peaks.findIndex((p) => p >= threshold);
  return Math.max(0, Math.round((i / data.per_second - 0.02) * 100) / 100);
}
