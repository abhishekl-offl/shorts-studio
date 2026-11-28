// Render a project to an MP4 with ffmpeg.
//
// Picture: each video-track item becomes one ffmpeg input (a clip, a held frame, or a blank card), framed
// and joined end to end. Words on screen are drawn by the same code the editor preview uses: a hidden
// Chrome opens web/editor/render.html, which draws every frame of the text layer and posts it here, and
// ffmpeg lays it over the picture. So what the owner sees in the editor is what is exported.
// Sound: every audio item and every clip's own sound is trimmed, levelled, placed and mixed.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../lib/config.js';
import { ffmpeg, probe } from '../lib/ff.js';
import { dur, normalizeProject, overlayTrack, reactionAudio, totalDuration, videoTrack, viewRect, viewMoves, captionWords } from '../../web/editor/model.js';

const jobs = new Map();
export const getJob = (id) => jobs.get(id);
const n3 = (v) => (Math.round(v * 1000) / 1000).toString();

export function hasOverlay(project) {
  if (project.channel && project.watermark !== false) return true; // the channel's own mark is on every frame
  if (project.ranking) return true;
  if (videoTrack(project).items.some((it) => it.type === 'card')) return true;
  if (project.tracks.some((t) => t.type === 'graphics' && !t.muted && t.items.length)) return true;
  if (project.tracks.some((t) => t.type === 'text' && !t.muted && t.items.length)) return true;
  return !!project.captions && captionWords(project).length > 0;
}

/** The ffmpeg filter that frames a source for one item: a fixed crop, or a slow move from one crop to another. */
function viewFilter(item, info, seconds, W, H) {
  if (item.fit === 'contain' && !item.view) return `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`;
  if (!viewMoves(item)) {
    const [x, y, w, h] = viewRect(item, info.width, info.height, 0, W, H);
    return `crop=${n3(w)}:${n3(h)}:${n3(x)}:${n3(y)},scale=${W}:${H}:flags=lanczos`;
  }
  const a = item.view.from;
  const b = item.view.to;
  const U = `clip(t/${n3(seconds)},0,1)`;
  const K = `(${U}*${U}*(3-2*${U}))`; // same ease as the preview
  const L = (i) => `(${n3(a[i])}+(${n3(b[i] - a[i])})*${K})`;
  const S = `(${W}/${L(2)})`;
  return `scale=w='ceil(iw*${S}/2)*2':h='ceil(ih*${S}/2)*2':eval=frame:flags=bicubic,crop=${W}:${H}:x='${L(0)}*${S}':y='${L(1)}*${S}'`;
}

async function buildGraph(project, workDir) {
  normalizeProject(project);
  const W = project.width;
  const H = project.height;
  const fps = project.fps;
  const total = totalDuration(project);
  const inputs = []; // each: array of ffmpeg args ending in -i <file>
  const filters = [];
  const audio = []; // labels to mix
  const add = (args) => inputs.push(args) - 1;
  const vTrack = videoTrack(project);
  const frame = (t) => Math.round(t * fps);
  const vLabels = [];

  const placeAudio = (inLabel, channels, seconds, start, gainDb, fadeIn, fadeOut) => {
    const fi = Math.max(0.004, fadeIn || 0);
    const fo = Math.max(0.004, fadeOut || 0);
    const label = `a${audio.length}`;
    const delay = Math.round(start * 1000);
    // A one-channel sound goes to both speakers at full level, exactly as the editor preview plays it.
    // (ffmpeg's own mono-to-stereo conversion lowers it by 3 dB, which made exports quieter than the preview.)
    const toStereo = channels === 1 ? 'aformat=sample_fmts=fltp,pan=stereo|c0=c0|c1=c0' : 'aformat=sample_fmts=fltp:channel_layouts=stereo';
    filters.push(
      `[${inLabel}]aresample=48000,${toStereo},atrim=duration=${n3(seconds)},asetpts=PTS-STARTPTS,` +
        `volume=${n3(gainDb)}dB,afade=t=in:d=${n3(fi)},afade=t=out:st=${n3(Math.max(0, seconds - fo))}:d=${n3(fo)}` +
        (delay > 0 ? `,adelay=${delay}:all=1` : '') +
        `[${label}]`,
    );
    audio.push(label);
  };

  for (let k = 0; k < vTrack.items.length; k++) {
    const it = vTrack.items[k];
    const seconds = dur(it);
    const frames = frame(it.start + seconds) - frame(it.start);
    if (frames <= 0) continue;
    const tail = `setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=${n3(Math.max(1, seconds))},trim=end_frame=${frames},setpts=PTS-STARTPTS[v${k}]`;
    if (it.type === 'reaction') {
      // full screen after the clip: the picture fitted whole, over a blurred, darker copy of itself
      const file = resolveSrc(it.src);
      const fill = (inLabel) =>
        [
          `${inLabel}split=2[ra${k}][rb${k}]`,
          `[ra${k}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=40:2,eq=brightness=-0.18[rbg${k}]`,
          `[rb${k}]scale=${W}:${H}:force_original_aspect_ratio=decrease[rfg${k}]`,
          `[rbg${k}][rfg${k}]overlay=(W-w)/2:(H-h)/2,${tail}`,
        ].join(';');
      if (it.kind === 'image') {
        const i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', file]);
        filters.push(fill(`[${i}:v]format=rgb24,`));
      } else {
        const info = await probe(file);
        const play = Math.max(0.05, Math.min(seconds, (it.media_dur || info.duration) - it.in));
        const i = add(['-ss', n3(it.in), '-t', n3(play + 0.3), '-i', file]);
        filters.push(fill(`[${i}:v]fps=${fps},`));
        const ra = reactionAudio(it);
        if (ra && info.hasAudio && (it.gain_db ?? 0) > -60) placeAudio(`${i}:a`, info.audioChannels, ra.out - ra.in, it.start, it.gain_db ?? 0, 0, 0.08);
      }
    } else if (it.type === 'clip') {
      const file = resolveSrc(it.src);
      const info = await probe(file);
      const i = add(['-ss', n3(it.in), '-t', n3(seconds + 0.5), '-i', file]);
      filters.push(`[${i}:v]fps=${fps},${viewFilter(it, info, seconds, W, H)},${tail}`);
      if (info.hasAudio && !vTrack.muted && !it.muted && (it.gain_db ?? 0) > -60) placeAudio(`${i}:a`, info.audioChannels, seconds, it.start, it.gain_db ?? 0, 0, 0);
    } else if (it.type === 'freeze') {
      const file = resolveSrc(it.src);
      const info = await probe(file);
      const still = path.join(workDir, `hold_${k}.png`);
      await ffmpeg(['-ss', n3(it.at), '-i', file, '-frames:v', '1', still]);
      const i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', still]);
      filters.push(`[${i}:v]${viewFilter(it, info, seconds, W, H)},${tail}`);
    } else {
      const i = add(['-f', 'lavfi', '-t', n3(seconds + 0.5), '-i', `color=c=black:s=${W}x${H}:r=${fps}`]);
      filters.push(`[${i}:v]${tail}`);
    }
    vLabels.push(`[v${k}]`);
  }
  if (!vLabels.length) throw new Error('The project has no video');
  filters.push(`${vLabels.join('')}concat=n=${vLabels.length}:v=1:a=0[vcat]`);

  let vout = 'vcat';
  // reactions over the picture: the see-through copy for green screen, a white frame round the others
  const overTrack = overlayTrack(project);
  const overs = (overTrack?.items || []).filter((it) => it.type === 'reaction' && it.box && it.start < total - 0.01);
  for (const [j, it] of overs.entries()) {
    const seconds = Math.min(dur(it), total - it.start);
    const even = (v) => Math.max(2, Math.round(v / 2) * 2);
    const w = even(it.box.w);
    const h = even(it.box.h);
    let i;
    let info = null;
    if (it.kind === 'image') i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', resolveSrc(it.src)]);
    else {
      const file = resolveSrc(it.alpha || it.src);
      info = await probe(file);
      const play = Math.max(0.05, Math.min(seconds, (it.media_dur || info.duration) - it.in));
      // the see-through copy is VP9 with alpha: only the libvpx decoder keeps the alpha
      i = add([...(it.alpha ? ['-c:v', 'libvpx-vp9'] : []), '-ss', n3(it.in), '-t', n3(play + 0.3), '-i', file]);
    }
    const frameAround = it.alpha ? '' : `,pad=${w + 12}:${h + 12}:6:6:color=white`;
    const x = Math.round(it.box.x - (it.alpha ? 0 : 6));
    const y = Math.round(it.box.y - (it.alpha ? 0 : 6));
    filters.push(
      `[${i}:v]${it.kind === 'image' ? '' : `fps=${fps},`}format=rgba,scale=${w}:${h}${frameAround},tpad=stop_mode=clone:stop_duration=${n3(seconds + 1)},trim=duration=${n3(seconds)},setpts=PTS-STARTPTS+${n3(it.start)}/TB[ro${j}]`,
      `[${vout}][ro${j}]overlay=${x}:${y}:eof_action=pass:format=auto:enable='between(t,${n3(it.start)},${n3(it.start + seconds)})'[vr${j}]`,
    );
    vout = `vr${j}`;
    const ra = reactionAudio(it);
    if (ra && info?.hasAudio && !overTrack.muted && (it.gain_db ?? 0) > -60) placeAudio(`${i}:a`, info.audioChannels, Math.min(seconds, ra.out - ra.in), it.start, it.gain_db ?? 0, 0, 0.08);
  }

  let overlayInput = -1;
  if (hasOverlay(project)) {
    overlayInput = add(['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0']);
    filters.push(`[${vout}][${overlayInput}:v]overlay=0:0:format=auto:eof_action=pass[vov]`);
    vout = 'vov';
  }

  for (const t of project.tracks) {
    if (t.type !== 'audio' || t.muted) continue;
    for (const it of t.items) {
      const seconds = dur(it);
      if (seconds <= 0.01 || it.muted || (it.gain_db ?? 0) <= -60 || it.start >= total) continue;
      const file = resolveSrc(it.src);
      const i = add(['-ss', n3(it.in), '-t', n3(seconds + 0.25), '-i', file]);
      placeAudio(`${i}:a`, (await probe(file)).audioChannels, seconds, it.start, it.gain_db ?? 0, it.fade_in, it.fade_out);
    }
  }
  if (!audio.length) {
    const i = add(['-f', 'lavfi', '-t', n3(total), '-i', 'anullsrc=r=48000:cl=stereo']);
    filters.push(`[${i}:a]anull[amix]`);
  } else if (audio.length === 1) filters.push(`[${audio[0]}]anull[amix]`);
  else filters.push(`${audio.map((l) => `[${l}]`).join('')}amix=inputs=${audio.length}:normalize=0:dropout_transition=0[amix]`);
  // A safety limiter only: it touches peaks above -1.5 dB (phones crackle near full scale) and leaves the levels
  // the owner set alone.
  filters.push(`[amix]alimiter=limit=0.84:attack=5:release=50:level=0,apad=whole_dur=${n3(total)},atrim=duration=${n3(total)}[aout]`);

  return { inputs, filters, vout, overlayInput, total, frames: frame(total) };
}

export async function startExport(project, { name }) {
  const id = `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const d = new Date(); // local time, so the file name matches the clock the owner sees
  const two = (v) => String(v).padStart(2, '0');
  const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
  fs.mkdirSync(cfg.exportsDir, { recursive: true });
  const job = {
    id,
    stamp,
    project,
    state: 'starting', // starting -> rendering -> done | failed
    progress: 0,
    file: path.join(cfg.exportsDir, `${name}_${stamp}.mp4`),
    error: null,
    framesTotal: 0,
    framesSent: 0,
    done: null,
  };
  jobs.set(id, job);
  job.done = run(job).then(
    () => {
      job.state = 'done';
      job.progress = 1;
    },
    (err) => {
      job.state = 'failed';
      job.error = err.message;
      console.error('export failed:', err);
    },
  );
  return job;
}

async function run(job) {
  const workDir = path.join(cfg.localDir, 'cache', `export_${job.id}`);
  fs.mkdirSync(workDir, { recursive: true });
  const g = await buildGraph(job.project, workDir);
  job.framesTotal = g.frames;
  const args = ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1'];
  for (const input of g.inputs) args.push(...input);
  args.push(
    '-filter_complex', g.filters.join(';'),
    '-map', `[${g.vout}]`, '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(job.project.fps),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
    '-movflags', '+faststart', '-t', n3(g.total), job.file,
  );
  fs.writeFileSync(path.join(workDir, 'ffmpeg_args.json'), JSON.stringify(args, null, 1));

  const ff = spawn(cfg.ffmpeg, args, { stdio: [g.overlayInput >= 0 ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  job.ff = ff;
  job.state = 'rendering';
  let errTail = '';
  ff.stderr.on('data', (d) => (errTail = (errTail + d.toString()).slice(-3000)));
  ff.stdout.on('data', (d) => {
    const m = /out_time_us=(\d+)/g;
    let last;
    for (let x; (x = m.exec(d.toString())); ) last = x;
    if (last) job.progress = Math.min(0.99, Number(last[1]) / 1e6 / g.total);
  });
  const ffExit = new Promise((resolve) => ff.on('close', resolve));

  let chrome = null;
  let watchdog = null;
  try {
    if (g.overlayInput >= 0) {
      ff.stdin.on('error', () => {}); // ffmpeg may exit first on a failure; the exit code reports it
      const framesDone = new Promise((resolve, reject) => {
        job.finishFrames = resolve;
        job.failFrames = reject;
      });
      job.lastFrameAt = Date.now();
      watchdog = setInterval(() => {
        if (Date.now() - job.lastFrameAt > 90_000) job.failFrames(new Error('The text layer stopped arriving'));
      }, 5000);
      const profile = path.join(cfg.localDir, 'cache', 'render_profile');
      chrome = spawn(
        cfg.chrome,
        ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--mute-audio', '--window-size=1080,1920', `http://127.0.0.1:${cfg.port}/editor/render.html?job=${job.id}`],
        { stdio: 'ignore' },
      );
      chrome.on('error', (err) => job.failFrames(new Error(`Could not start Chrome for the text layer: ${err.message}`)));
      await Promise.race([framesDone, ffExit.then((code) => (code === 0 ? null : Promise.reject(new Error('ffmpeg stopped early'))))]);
      ff.stdin.end();
    }
    const code = await ffExit;
    if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${errTail.split('\n').slice(-8).join('\n')}`);
  } catch (err) {
    ff.kill('SIGKILL');
    throw err;
  } finally {
    clearInterval(watchdog);
    if (chrome) chrome.kill('SIGKILL');
  }
}

/** One picture of the text layer, shown for `count` frames. Called by the render page, in order. */
export async function pushFrame(job, png, count) {
  if (!job.ff || job.state !== 'rendering') throw new Error('This export is not accepting frames');
  job.lastFrameAt = Date.now();
  for (let i = 0; i < count; i++) {
    if (!job.ff.stdin.write(png)) await once(job.ff.stdin, 'drain');
  }
  job.framesSent += count;
}
