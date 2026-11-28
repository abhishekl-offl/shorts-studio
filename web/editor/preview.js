// The player: shows the project at any time and plays it with every sound, without rendering anything.
// Picture: real <video> elements, framed with CSS. Sound: the Web Audio clock is the master, every audio
// item is scheduled on it, and the videos follow it.
import { EPS, dbToGain, dur, end, overlayTrack, reactionAudio, reactionMediaTime, totalDuration, videoItemAt, videoTrack, viewRect } from './model.js';
import { drawOverlays } from './overlays.js';

export const fileUrl = (src) => `/file?p=${encodeURIComponent(src)}`;

export class Preview {
  /** stage: element holding .video-layer and canvas.overlay. getState: () => ({project, srcInfo, rev}). */
  constructor({ stage, getState, onTick }) {
    this.videoLayer = stage.querySelector('.video-layer');
    this.rxLayer = stage.querySelector('.reaction-layer');
    this.rx = new Map(); // reaction element key -> {fg, bg, kind, after}
    this.canvas = stage.querySelector('canvas.overlay');
    this.g = this.canvas.getContext('2d');
    this.getState = getState;
    this.onTick = onTick;
    this.t = 0;
    this.playing = false;
    this.rangeEnd = null;
    this.onRangeEnd = null;
    this.ac = new AudioContext();
    this.master = this.ac.createGain();
    this.master.connect(this.ac.destination);
    this.buffers = new Map(); // src -> Promise<AudioBuffer>
    this.live = []; // sounding nodes
    this.session = 0; // changes on every (re)start so late-loading sounds know if they are still wanted
    this.videos = new Map(); // "src#slot" -> {el, gain}
    this.assign = new Map(); // video item id -> "src#slot"
    this.assignRev = -1;
    this.drawn = '';
    this.auditionNode = null;
    const loop = () => {
      this.frame();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---- transport ----
  async play(from = this.t, to = null, onRangeEnd = null) {
    const { project } = this.getState();
    if (!project) return;
    if (this.ac.state !== 'running') await this.ac.resume();
    const total = totalDuration(project);
    if (from >= total - 0.02) from = 0;
    this.stopAudition();
    this.t = from;
    this.t0 = from;
    this.ac0 = this.ac.currentTime + 0.04;
    this.rangeEnd = to;
    this.onRangeEnd = onRangeEnd;
    this.playing = true;
    this.schedule();
  }

  pause() {
    this.playing = false;
    this.session++;
    this.stopLive();
    for (const v of this.videos.values()) if (!v.el.paused) v.el.pause();
    const cb = this.onRangeEnd;
    this.rangeEnd = null;
    this.onRangeEnd = null;
    if (cb) cb();
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t) {
    const { project } = this.getState();
    this.t = Math.max(0, Math.min(project ? totalDuration(project) : 0, t));
    if (this.playing) this.play(this.t, this.rangeEnd, this.onRangeEnd);
  }

  /** Call after the project changed: what is sounding is rebuilt from the new project. */
  refresh() {
    if (this.playing) {
      this.t0 = this.t;
      this.ac0 = this.ac.currentTime;
      this.schedule();
    }
  }

  // ---- sound ----
  buffer(src) {
    if (this.buffers.has(src)) {
      // most recently used last, so the oldest can be dropped first
      const hit = this.buffers.get(src);
      this.buffers.delete(src);
      this.buffers.set(src, hit);
    } else {
      this.trimBuffers();
      const p = fetch(fileUrl(src))
        .then((r) => {
          if (!r.ok) throw new Error(`Could not load ${src}`);
          return r.arrayBuffer();
        })
        .then((ab) => this.ac.decodeAudioData(ab));
      p.catch(() => this.buffers.delete(src));
      this.buffers.set(src, p);
    }
    return this.buffers.get(src);
  }

  /** Decoded sounds are big (a 90 s track is about 35 MB). Keep the ones the project uses plus the last few tried. */
  trimBuffers(keepExtra = 12) {
    const { project } = this.getState();
    const used = new Set(project ? project.tracks.flatMap((t) => t.items.map((it) => it.src)) : []);
    const extra = [...this.buffers.keys()].filter((src) => !used.has(src));
    for (const src of extra.slice(0, Math.max(0, extra.length - keepExtra))) this.buffers.delete(src);
  }

  stopLive() {
    for (const n of this.live) {
      try {
        n.src.stop();
      } catch {
        /* not started yet */
      }
      n.gain.disconnect();
    }
    this.live = [];
  }

  schedule() {
    this.stopLive();
    const session = ++this.session;
    const { project } = this.getState();
    const play = (it) => {
      if (it.muted || end(it) <= this.t + 0.005) return;
      this.buffer(it.src).then(
        (buf) => {
          if (session === this.session && this.playing) this.startItem(it, buf);
        },
        (err) => console.warn(err.message),
      );
    };
    for (const track of project.tracks) {
      if (track.type === 'audio' && !track.muted) track.items.forEach(play);
      // a reaction clip with its sound on plays its own sound, over the picture or after the clip
      if (track.type === 'overlay' && !track.muted) for (const it of track.items) if (it.type === 'reaction' && reactionAudio(it)) play(reactionAudio(it));
      if (track.type === 'video') for (const it of track.items) if (it.type === 'reaction' && reactionAudio(it)) play(reactionAudio(it));
    }
  }

  startItem(it, buf) {
    const now = this.ac.currentTime;
    const tNow = this.t0 + (now - this.ac0); // timeline time right now (a little before t0 just after starting)
    const length = dur(it);
    const local = Math.max(0, tNow - it.start); // seconds already past the item's start
    const remain = length - local;
    if (remain <= 0.005) return;
    const when = now + Math.max(0, it.start - tNow);
    const src = this.ac.createBufferSource();
    src.buffer = buf;
    const gain = this.ac.createGain();
    src.connect(gain);
    gain.connect(this.master);
    const g = dbToGain(it.gain_db ?? 0);
    const fi = it.fade_in || 0;
    const fo = it.fade_out || 0;
    const startCtx = now + (it.start - tNow);
    const endCtx = startCtx + length;
    const level = (x) => g * (fi > 0 ? Math.min(1, x / fi) : 1) * (fo > 0 ? Math.min(1, (length - x) / fo) : 1);
    gain.gain.setValueAtTime(level(local), when);
    if (fi > 0 && local < fi) gain.gain.linearRampToValueAtTime(level(Math.min(fi, length - fo)), startCtx + fi);
    if (fo > 0) {
      if (endCtx - fo > when) gain.gain.setValueAtTime(g, endCtx - fo);
      gain.gain.linearRampToValueAtTime(0, endCtx);
    }
    src.start(when, it.in + local, remain);
    this.live.push({ src, gain });
  }

  /** Play one sound on its own (not the timeline). Asking for the sound that is already playing stops it. */
  async audition(src, { from = 0, to = null, gainDb = 0 } = {}) {
    if (this.ac.state !== 'running') await this.ac.resume();
    if (this.playing) this.pause();
    const same = this.auditionSrc === src && (this.auditionNode || this.auditionToken);
    this.stopAudition();
    if (same) return;
    this.auditionSrc = src;
    const token = (this.auditionToken = Symbol());
    const buf = await this.buffer(src);
    if (token !== this.auditionToken) return;
    const node = this.ac.createBufferSource();
    node.buffer = buf;
    const gain = this.ac.createGain();
    gain.gain.value = dbToGain(gainDb);
    node.connect(gain);
    gain.connect(this.master);
    node.start(0, from, Math.max(0.02, (to ?? buf.duration) - from));
    this.auditionNode = node;
    this.auditionToken = null;
    node.onended = () => {
      if (this.auditionNode !== node) return;
      this.auditionNode = null;
      this.auditionSrc = null;
    };
  }

  get auditioning() {
    return !!(this.auditionNode || this.auditionToken);
  }

  stopAudition() {
    this.auditionToken = null;
    this.auditionSrc = null;
    if (this.auditionNode) {
      try {
        this.auditionNode.stop();
      } catch {
        /* already ended */
      }
      this.auditionNode = null;
    }
  }

  // ---- picture ----
  /** Give every video item an element. Items that continue the same footage share one, so holds are seamless. */
  rebuildAssign(project) {
    this.assign.clear();
    const last = new Map(); // src -> {slot, pos, index}
    const items = videoTrack(project).items;
    items.forEach((it, i) => {
      if (!it.src || it.type === 'reaction') return; // reactions have their own elements (syncReactions)
      const p0 = it.type === 'clip' ? it.in : it.at;
      const p1 = it.type === 'clip' ? it.out : it.at;
      const prev = last.get(it.src);
      let slot = 0;
      if (prev) slot = prev.index === i - 1 && Math.abs(prev.pos - p0) < 0.02 ? prev.slot : 1 - prev.slot;
      last.set(it.src, { slot, pos: p1, index: i });
      this.assign.set(it.id, `${it.src}#${slot}`);
    });
    const wanted = new Set(this.assign.values());
    for (const [key, v] of this.videos) {
      if (wanted.has(key)) continue;
      v.el.pause();
      v.el.removeAttribute('src');
      v.el.load();
      v.el.remove();
      v.gain.disconnect();
      this.videos.delete(key);
    }
  }

  videoFor(it) {
    const key = this.assign.get(it.id);
    if (!key) return null;
    if (!this.videos.has(key)) {
      const el = document.createElement('video');
      el.preload = 'auto';
      el.playsInline = true;
      el.src = fileUrl(it.src);
      el.style.visibility = 'hidden';
      this.videoLayer.appendChild(el);
      const gain = this.ac.createGain();
      gain.gain.value = 0;
      this.ac.createMediaElementSource(el).connect(gain);
      gain.connect(this.master);
      this.videos.set(key, { el, gain });
    }
    return this.videos.get(key);
  }

  frame() {
    const { project, srcInfo, rev } = this.getState();
    if (!project) return;
    const total = totalDuration(project);
    if (this.playing) {
      this.t = Math.max(this.t0, this.t0 + (this.ac.currentTime - this.ac0));
      const stopAt = Math.min(total, this.rangeEnd ?? total);
      if (this.t >= stopAt) {
        this.t = stopAt;
        this.pause();
      }
    }
    if (this.assignRev !== rev) {
      this.rebuildAssign(project);
      this.assignRev = rev;
    }
    this.syncVideo(project, srcInfo);
    this.syncReactions(project);
    const key = `${rev}:${this.t.toFixed(4)}`;
    if (key !== this.drawn) {
      drawOverlays(this.g, project, this.t, rev);
      this.drawn = key;
    }
    this.onTick(this.t, this.playing);
  }

  syncVideo(project, srcInfo) {
    const track = videoTrack(project);
    const items = track.items;
    const active = videoItemAt(project, this.t);
    const activeV = active?.src ? this.videoFor(active) : null;
    const idx = items.indexOf(active);

    // get the next shots ready on their own elements
    for (let j = idx + 1; j <= idx + 2 && j < items.length; j++) {
      const it = items[j];
      if (!it.src || it.start - this.t > 4) continue;
      const v = this.videoFor(it);
      if (!v || v === activeV) continue;
      const pos = it.type === 'clip' ? it.in : it.at;
      if (!v.el.paused) v.el.pause();
      if (Math.abs(v.el.currentTime - pos) > 0.03 && !v.el.seeking) v.el.currentTime = pos;
    }

    for (const v of this.videos.values()) {
      const on = v === activeV;
      v.el.style.visibility = on ? 'visible' : 'hidden';
      if (!on) {
        v.gain.gain.value = 0;
        if (!v.el.paused && this.playing) v.el.pause();
      }
    }
    if (!activeV) return;

    const el = activeV.el;
    if (active.type === 'clip') {
      const want = Math.min(active.out, active.in + (this.t - active.start));
      if (this.playing) {
        if (el.paused) {
          if (Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - want) > 0.2 && !el.seeking) el.currentTime = want;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - want) > 0.008 && !el.seeking) el.currentTime = want;
      }
      activeV.gain.gain.value = track.muted || active.muted ? 0 : dbToGain(active.gain_db ?? 0);
    } else {
      if (!el.paused) el.pause();
      if (Math.abs(el.currentTime - active.at) > (this.playing ? 0.045 : 0.008) && !el.seeking) el.currentTime = active.at;
      activeV.gain.gain.value = 0;
    }

    const info = srcInfo[active.src];
    if (info?.width) {
      el.style.width = `${info.width}px`;
      el.style.height = `${info.height}px`;
      if (active.fit === 'contain' && !active.view) {
        // show the whole picture, centred, with black above and below (or at the sides)
        const s = Math.min(project.width / info.width, project.height / info.height);
        el.style.transform = `translate(${(project.width - info.width * s) / 2}px, ${(project.height - info.height * s) / 2}px) scale(${s})`;
      } else {
        const u = Math.min(1, Math.max(0, (this.t - active.start) / Math.max(EPS, dur(active))));
        const r = viewRect(active, info.width, info.height, u, project.width, project.height);
        const s = project.width / r[2];
        el.style.transform = `translate(${-r[0] * s}px, ${-r[1] * s}px) scale(${s})`;
      }
    }
  }

  // ---- reactions ----
  /** Elements for one reaction: a video (clip; the see-through copy when it goes over the picture) or an image,
   *  plus a blurred copy behind it when it fills the screen after a clip. */
  rxFor(it, after) {
    const src = after ? it.src : it.alpha || it.src;
    const key = `${it.id}|${after ? 'after' : 'over'}|${src}`;
    let r = this.rx.get(key);
    if (r) return r;
    const make = (cls) => {
      const el = document.createElement(it.kind === 'image' ? 'img' : 'video');
      el.className = `rx ${cls}`;
      if (it.kind !== 'image') {
        el.muted = true; // its sound, when on, plays through the sound engine with everything else
        el.playsInline = true;
        el.preload = 'auto';
      }
      el.draggable = false;
      el.src = fileUrl(src);
      el.style.visibility = 'hidden';
      this.rxLayer.appendChild(el);
      return el;
    };
    r = { key, kind: it.kind, after, bg: after ? make('rx-bg') : null, fg: make(after ? 'rx-fg' : `rx-over${it.alpha ? '' : ' boxed'}`) };
    this.rx.set(key, r);
    return r;
  }

  syncReactions(project) {
    const t = this.t;
    const { width: W, height: H } = project;
    const active = videoItemAt(project, t);
    const list = [
      ...(overlayTrack(project)?.items || []).filter((x) => x.type === 'reaction').map((it) => ({ it, after: false })),
      ...videoTrack(project).items.filter((x) => x.type === 'reaction').map((it) => ({ it, after: true })),
    ];
    const keep = new Set();
    list.forEach(({ it, after }, order) => {
      const on = after ? active === it : t >= it.start - EPS && t < end(it) - EPS;
      const soon = it.start > t && it.start - t < 3; // get it ready a little before it shows
      if (!on && !soon) return;
      const r = this.rxFor(it, after);
      keep.add(r.key);
      const els = [r.bg, r.fg].filter(Boolean);
      for (const el of els) el.style.visibility = on ? 'visible' : 'hidden';
      r.fg.style.zIndex = String(10 + order);
      // size and place
      const mw = it.mw || 16;
      const mh = it.mh || 9;
      if (after) {
        const k = Math.min(W / mw, H / mh);
        Object.assign(r.fg.style, { left: `${(W - mw * k) / 2}px`, top: `${(H - mh * k) / 2}px`, width: `${mw * k}px`, height: `${mh * k}px` });
        const c = Math.max(W / mw, H / mh) * 1.08;
        Object.assign(r.bg.style, { left: `${(W - mw * c) / 2}px`, top: `${(H - mh * c) / 2}px`, width: `${mw * c}px`, height: `${mh * c}px` });
      } else {
        const b = it.box || { x: 620, y: 520, w: 420, h: 236 };
        Object.assign(r.fg.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
      }
      if (it.kind === 'image') return;
      const want = reactionMediaTime(it, t, project.fps);
      const held = it.media_dur && t - it.start >= it.media_dur - it.in - 1 / project.fps;
      for (const el of els) {
        if (!on) {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - it.in) > 0.05 && !el.seeking) el.currentTime = it.in;
        } else if (this.playing && !held) {
          if (el.paused) {
            if (Math.abs(el.currentTime - want) > 0.05) el.currentTime = want;
            el.play().catch(() => {});
          } else if (Math.abs(el.currentTime - want) > 0.25 && !el.seeking) el.currentTime = want;
        } else {
          if (!el.paused) el.pause();
          if (Math.abs(el.currentTime - want) > 0.02 && !el.seeking) el.currentTime = want;
        }
      }
    });
    for (const [key, r] of this.rx) {
      if (keep.has(key)) continue;
      for (const el of [r.bg, r.fg].filter(Boolean)) {
        if (el.pause) el.pause();
        el.removeAttribute('src');
        el.remove();
      }
      this.rx.delete(key);
    }
  }
}
