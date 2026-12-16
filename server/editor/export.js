// Render a project to an MP4 with ffmpeg.
//
// Picture: each video-track item becomes one ffmpeg input (a clip, a held frame, a text screen's colour, or a
// full-screen reaction), framed to the clip area (data/layout.json: below a ranking's title band, else the
// whole frame) and joined end to end, frame exact; then the band's colour fills the rest of the frame.
// Reactions over the picture come next, then the words, arrows and channel mark, which are drawn by the same
// code the editor preview uses: a hidden Chrome opens web/editor/render.html, which draws every frame of that
// layer and posts it here, and ffmpeg lays it on top. So what the owner sees in the editor is what is exported.
// Sound: every audio item and every clip's own sound is trimmed, levelled, placed and mixed.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { cfg, resolveSrc } from '../lib/config.js';
import { ffmpeg, probe, startError } from '../lib/ff.js';
import { readJson } from '../lib/store.js';
import { bandColor, captionWords, clipArea, defaultBox, dur, fitMode, normalizeProject, overlayTrack, reactionAudio, totalDuration, transitionInto, videoTrack, viewMoves, viewRect } from '../../web/editor/model.js';
import { cardColor } from '../../web/editor/overlays.js';

const jobs = new Map();
export const getJob = (id) => jobs.get(id);
const n3 = (v) => (Math.round(v * 1000) / 1000).toString();
const n6 = (v) => (Math.round(v * 1e6) / 1e6).toString();
// ffmpeg's xfade transition for each style of whoosh into an entry (model.js transitionInto)
const XFADE = { blur: 'hblur', slide: 'slideleft', zoom: 'zoomin', fade: 'fade' };

export function hasOverlay(project) {
  if (project.channel && project.watermark !== false) return true; // the channel's own mark is on every frame
  if (project.ranking) return true;
  if (videoTrack(project).items.some((it) => it.type === 'card')) return true;
  if (project.tracks.some((t) => t.type === 'graphics' && !t.muted && t.items.length)) return true;
  if (project.tracks.some((t) => t.type === 'text' && !t.muted && t.items.length)) return true;
  return !!project.captions && captionWords(project).length > 0;
}

const even = (v) => Math.max(2, Math.round(v / 2) * 2);
const blurOf = (it) => (it.blur ? `,gblur=sigma=${n3(it.blur)}` : ''); // a blurred intro, as the player draws it
const ffColor = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? `0x${c.slice(1)}` : 'black');

/**
 * The whole picture, centred in a W x H area, over a blurred, darker copy of itself, as the editor draws it
 * (the copy covers the area at 1.08 times, 36 px blur, brightness 0.55). A see-through source is laid on black
 * first, so no green and no stray colour shows. `src` is the input label plus any filters to run first; the
 * caller appends the rest of the chain.
 */
function blurFill(src, k, W, H, seeThrough) {
  return [
    `${src}split=2[fa${k}][fb${k}]`,
    `[fa${k}]scale=${even(W * 1.08)}:${even(H * 1.08)}:force_original_aspect_ratio=increase,crop=${W}:${H}${seeThrough ? ',premultiply=inplace=1' : ''},gblur=sigma=36,format=rgb24,lutrgb=r=val*0.55:g=val*0.55:b=val*0.55[fbg${k}]`,
    `[fb${k}]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos${seeThrough ? ',format=rgba' : ''}[ffg${k}]`,
    `[fbg${k}][ffg${k}]overlay=(W-w)/2:(H-h)/2`,
  ].join(';');
}

/** The ffmpeg filter that frames a source for one item: a fixed crop, or a slow move from one crop to another. */
function viewFilter(item, info, seconds, W, H) {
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

async function buildGraph(project, workDir, layout = readJson(path.join(cfg.dataDir, 'layout.json'), {})) {
  normalizeProject(project);
  const W = project.width;
  const H = project.height;
  const fps = project.fps;
  const total = totalDuration(project);
  // the clip area: every video-track item is framed to it, then the band's colour fills the rest of the frame
  const area = clipArea(layout, project);
  const AW = even(area.w);
  const AH = even(area.h);
  const AX = even(area.x || 0);
  const AY = even(area.y || 0);
  const padded = AW !== W || AH !== H || AX !== 0 || AY !== 0;
  const inputs = []; // each: array of ffmpeg args ending in -i <file>
  const filters = [];
  const audio = []; // labels to mix
  const add = (args) => inputs.push(args) - 1;
  const vTrack = videoTrack(project);
  const frame = (t) => Math.round(t * fps);
  const vLabels = [];
  const vFrames = []; // how many frames each label holds
  const vIndex = []; // its index in the video track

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
      // full screen after the clip: the picture fitted whole in the clip area, over a blurred, darker copy of
      // itself. A green-screen clip uses its see-through copy, laid on black, so no green shows.
      const seeThrough = it.kind !== 'image' && !!it.alpha;
      const file = resolveSrc(seeThrough ? it.alpha : it.src);
      if (it.kind === 'image') {
        const i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', file]);
        filters.push(`${blurFill(`[${i}:v]format=rgba,`, k, AW, AH, true)},${tail}`);
      } else {
        const info = await probe(file);
        const play = Math.max(0.05, Math.min(seconds, (it.media_dur || info.duration) - it.in));
        // the see-through copy is VP9 with alpha: only the libvpx decoder keeps the alpha
        const i = add([...(seeThrough ? ['-c:v', 'libvpx-vp9'] : []), '-ss', n3(it.in), '-t', n3(play + 0.3), '-i', file]);
        filters.push(`${blurFill(`[${i}:v]fps=${fps},${seeThrough ? 'format=yuva420p,' : ''}`, k, AW, AH, seeThrough)},${tail}`);
        const ra = reactionAudio(it);
        if (ra && info.hasAudio && (it.gain_db ?? 0) > -60) placeAudio(`${i}:a`, info.audioChannels, ra.out - ra.in, it.start, it.gain_db ?? 0, 0, 0.08);
      }
    } else if (it.type === 'clip') {
      const file = resolveSrc(it.src);
      const info = await probe(file);
      const i = add(['-ss', n3(it.in), '-t', n3(seconds + 0.5), '-i', file]);
      if (fitMode(it, info, area) === 'contain' && !it.view) filters.push(`${blurFill(`[${i}:v]fps=${fps},`, k, AW, AH, false)}${blurOf(it)},${tail}`);
      else filters.push(`[${i}:v]fps=${fps},${viewFilter(it, info, seconds, AW, AH)}${blurOf(it)},${tail}`);
      if (info.hasAudio && !vTrack.muted && !it.muted && (it.gain_db ?? 0) > -60) placeAudio(`${i}:a`, info.audioChannels, seconds, it.start, it.gain_db ?? 0, 0, 0);
    } else if (it.type === 'freeze') {
      const file = resolveSrc(it.src);
      const info = await probe(file);
      const still = path.join(workDir, `hold_${k}.png`);
      await ffmpeg(['-ss', n3(it.at), '-i', file, '-frames:v', '1', still]);
      const i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', still]);
      if (fitMode(it, info, area) === 'contain' && !it.view) filters.push(`${blurFill(`[${i}:v]`, k, AW, AH, false)}${blurOf(it)},${tail}`);
      else filters.push(`[${i}:v]${viewFilter(it, info, seconds, AW, AH)}${blurOf(it)},${tail}`);
    } else {
      // a text screen: its colour here, its words in the text layer (so reactions can sit on it, as in the editor)
      const i = add(['-f', 'lavfi', '-t', n3(seconds + 0.5), '-i', `color=c=${ffColor(cardColor(it))}:s=${AW}x${AH}:r=${fps}`]);
      filters.push(`[${i}:v]${tail}`);
    }
    vLabels.push(`[v${k}]`);
    vFrames.push(frames);
    vIndex.push(k);
  }
  if (!vLabels.length) throw new Error('The project has no video');
  // frame exact from here on: time base 1/fps, frame n at n/fps (concat's own microsecond rounding moved frames)
  const band = padded ? `,pad=${W}:${H}:${AX}:${AY}:color=${ffColor(bandColor(layout, project) || '#000000')}` : '';
  if (!vIndex.some((k) => transitionInto(project, k))) filters.push(`${vLabels.join('')}concat=n=${vLabels.length}:v=1:a=0,settb=1/${fps},setpts=N${band}[vcat]`);
  else {
    // The whoosh into an entry (model.js transitionInto): the picture before the cut is
    // held half the transition's frames past it, the entry starts that many frames early, and xfade mixes those
    // frames (a sideways blur by default), so every other frame keeps its time and the total does not change.
    let joined = vLabels[0];
    let joinedFrames = vFrames[0];
    for (let i = 1; i < vLabels.length; i++) {
      const tr = transitionInto(project, vIndex[i]);
      if (tr) {
        // xfade wants both inputs on one time base (concat hands on microseconds), so both are pinned to 1/fps
        const half = tr.frames / 2;
        filters.push(
          `${joined}settb=1/${fps},tpad=stop=${half}:stop_mode=clone[ta${i}]`,
          `${vLabels[i]}settb=1/${fps},tpad=start=${half}:start_mode=clone[tb${i}]`,
          `[ta${i}][tb${i}]xfade=transition=${XFADE[tr.style] || XFADE.blur}:duration=${n6(tr.frames / fps)}:offset=${n6((joinedFrames - half) / fps)}[tj${i}]`,
        );
      } else filters.push(`${joined}${vLabels[i]}concat=n=2:v=1:a=0[tj${i}]`);
      joined = `[tj${i}]`;
      joinedFrames += vFrames[i];
    }
    filters.push(`${joined}settb=1/${fps},setpts=N${band}[vcat]`);
  }

  let vout = 'vcat';
  // reactions over the picture: the see-through copy for green screen, a white frame round the others.
  // A reaction with no box gets the same default box the editor shows.
  const overTrack = overlayTrack(project);
  const overs = (overTrack?.items || []).filter((it) => it.type === 'reaction' && it.start < total - 0.01);
  for (const [j, it] of overs.entries()) {
    const seconds = Math.min(dur(it), total - it.start);
    const f0 = Math.ceil(it.start * fps - 1e-6); // shown on the frames where t >= start (the editor's rule)
    const f1 = Math.min(frame(total), Math.ceil((it.start + seconds) * fps - 1e-6)); // and t < end
    if (f1 <= f0) continue;
    const box = it.box || defaultBox(layout, it.mw || 16, it.mh || 9, undefined, project);
    const w = even(box.w);
    const h = even(box.h);
    const seeThrough = it.kind !== 'image' && !!it.alpha;
    let i;
    let info = null;
    if (it.kind === 'image') i = add(['-loop', '1', '-framerate', String(fps), '-t', n3(seconds + 0.5), '-i', resolveSrc(it.src)]);
    else {
      const file = resolveSrc(seeThrough ? it.alpha : it.src);
      info = await probe(file);
      const play = Math.max(0.05, Math.min(seconds, (it.media_dur || info.duration) - it.in));
      // the see-through copy is VP9 with alpha: only the libvpx decoder keeps the alpha
      i = add([...(seeThrough ? ['-c:v', 'libvpx-vp9'] : []), '-ss', n3(it.in), '-t', n3(play + 0.3), '-i', file]);
    }
    const frameAround = seeThrough ? '' : `,pad=${w + 12}:${h + 12}:6:6:color=white`;
    const x = Math.round(box.x - (seeThrough ? 0 : 6));
    const y = Math.round(box.y - (seeThrough ? 0 : 6));
    filters.push(
      `[${i}:v]${it.kind === 'image' ? '' : `fps=${fps},`}format=rgba,scale=${w}:${h}${frameAround},tpad=stop_mode=clone:stop_duration=${n3(seconds + 1)},trim=end_frame=${f1 - f0},setpts=N+${f0}[ro${j}]`,
      `[${vout}][ro${j}]overlay=${x}:${y}:eof_action=pass:format=auto:enable='between(n,${f0},${f1 - 1})'[vr${j}]`,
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
  // A safety limiter only: it touches peaks above -2 dB, which keeps the true peak (between samples, after AAC)
  // under -1 dB so phones do not crackle, and leaves the levels the owner set alone. (-1.5 dB measured -0.8.)
  filters.push(`[amix]alimiter=limit=0.79:attack=5:release=50:level=0,apad=whole_dur=${n3(total)},atrim=duration=${n3(total)}[aout]`);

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
  ff.on('error', (err) => (errTail = startError(cfg.ffmpeg, err).message)); // it did not start: 'close' follows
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
      await Promise.race([framesDone, ffExit.then((code) => (code === 0 ? null : Promise.reject(new Error(`ffmpeg stopped early: ${errTail.split('\n').slice(-8).join('\n')}`))))]);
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
