// The player: shows the project at any time and plays it with every sound, without rendering anything.
// Picture: real <video> elements, framed with CSS. Sound: the Web Audio clock is the master, every audio
// item is scheduled on it, and the videos follow it.
import { EPS, bandColor, clipArea, dbToGain, defaultBox, dur, end, fitMode, overlayTrack, reactionAudio, reactionMediaTime, totalDuration, transitionAt, videoItemAt, videoTrack, viewRect } from './model.js';
import { assets, cardColor, drawOverlays } from './overlays.js';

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
    this.starts = 0; // counts starts and pauses, so a start still waiting for its picture knows it was cancelled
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
    const token = ++this.starts; // a pause, or a newer start, while this one waits cancels it
    if (this.ac.state !== 'running') await this.ac.resume();
    const total = totalDuration(project);
    if (from >= total - 0.02) from = 0;
    this.stopAudition();
    this.t = from;
    await this.pictureReady(project, from); // never start on a black frame
    if (token !== this.starts) return;
    this.t0 = from;
    this.ac0 = this.ac.currentTime + 0.04;
    this.rangeEnd = to;
    this.onRangeEnd = onRangeEnd;
    this.playing = true;
    this.schedule();
  }

  /** Wait (at most 3 s) until the clip under the playhead has its frame, so playing starts on the picture. */
  async pictureReady(project, t) {
    const { rev } = this.getState();
    if (this.assignRev !== rev) {
      this.rebuildAssign(project);
      this.assignRev = rev;
    }
    const it = videoItemAt(project, t);
    const v = it?.src ? this.videoFor(it) : null;
    if (!v) return;
    const pos = it.type === 'clip' ? Math.min(it.out, it.in + (t - it.start)) : it.at;
    if (Math.abs(v.el.currentTime - pos) > 0.03 && !v.el.seeking) v.el.currentTime = pos;
    const until = performance.now() + 3000;
    while ((v.el.readyState < 2 || v.el.seeking) && performance.now() < until) await new Promise((r) => setTimeout(r, 25));
  }

  pause() {
    this.starts++;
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
    this.starts++; // a start still waiting for its picture gives way to the sound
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
    // the clip area (below a ranking's title band) and the band's colour
    const area = clipArea(assets.layout, project);
    const areaKey = `${area.x},${area.y},${area.w},${area.h}|${bandColor(assets.layout, project) || ''}`;
    if (areaKey !== this.areaKey) {
      this.areaKey = areaKey;
      Object.assign(this.videoLayer.style, { left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px`, right: 'auto', bottom: 'auto', overflow: 'hidden' });
      this.videoLayer.parentElement.style.background = bandColor(assets.layout, project) || '#000';
    }
    this.syncVideo(project, srcInfo, area);
    this.syncReactions(project, area);
    const key = `${rev}:${this.t.toFixed(4)}`;
    if (key !== this.drawn) {
      drawOverlays(this.g, project, this.t, rev);
      this.drawn = key;
    }
    this.onTick(this.t, this.playing);
  }

  syncVideo(project, srcInfo, area = { x: 0, y: 0, w: project.width, h: project.height }) {
    const track = videoTrack(project);
    const items = track.items;
    const active = videoItemAt(project, this.t);
    const activeV = active?.src ? this.videoFor(active) : null;
    const idx = items.indexOf(active);
    // the whoosh across a cut (model.js transitionAt): for a few frames both pictures show, blurred, the next
    // fading in over the one before, as ffmpeg's hblur does in the export
    const tr = transitionAt(project, this.t);
    const other = tr ? (tr.next === active ? tr.prev : tr.next) : null;
    const otherV = other?.src && srcInfo[other.src]?.width ? this.videoFor(other) : null;
    const prog = tr ? (tr.p <= 0.5 ? tr.p * 2 : (1 - tr.p) * 2) : 0;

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
      const on = v === activeV || v === otherV;
      v.el.style.visibility = on ? 'visible' : 'hidden';
      if (!on) {
        v.gain.gain.value = 0;
        if (!v.el.paused && this.playing) v.el.pause();
        v.el.style.opacity = '';
        v.el.style.zIndex = '';
      }
    }
    // a text screen's colour fills the clip area under the reactions and words (the export does the same)
    const cardBg = active?.type === 'card' ? cardColor(active) : '';
    if (this.videoLayer.style.background !== cardBg) this.videoLayer.style.background = cardBg;
    if (!activeV) return this.syncBackdrop(null);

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
      const s = this.place(active, el, info, area, this.t);
      el.style.filter = this.filterFor(active, s, prog);
      el.style.opacity = tr && active === tr.next ? String(tr.p) : '';
      el.style.zIndex = tr && active === tr.next ? '2' : '';
      if (fitMode(active, info, area) === 'contain' && !active.view) this.syncBackdrop(active, el, info, area);
      else this.syncBackdrop(null);
    }
    if (otherV) {
      // the other picture of the whoosh, held on its frame at the cut
      const o = otherV.el;
      const pos = other.type === 'clip' ? (other === tr.prev ? other.out : other.in) : other.at;
      if (!o.paused) o.pause();
      if (Math.abs(o.currentTime - pos) > 0.05 && !o.seeking) o.currentTime = pos;
      otherV.gain.gain.value = 0;
      const s = this.place(other, o, srcInfo[other.src], area, other === tr.prev ? end(other) : other.start);
      o.style.filter = this.filterFor(other, s, prog);
      o.style.opacity = other === tr.next ? String(tr.p) : '';
      o.style.zIndex = other === tr.next ? '2' : '';
    }
  }

  /** Frame a picture element for an item at time t, as the export does; returns its scale (element to frame pixels). */
  place(it, el, info, area, t) {
    el.style.width = `${info.width}px`;
    el.style.height = `${info.height}px`;
    if (fitMode(it, info, area) === 'contain' && !it.view) {
      // the whole picture, centred in the area, over a blurred copy of itself (the export does the same)
      const s = Math.min(area.w / info.width, area.h / info.height);
      el.style.transform = `translate(${(area.w - info.width * s) / 2}px, ${(area.h - info.height * s) / 2}px) scale(${s})`;
      return s;
    }
    const u = Math.min(1, Math.max(0, (t - it.start) / Math.max(EPS, dur(it))));
    const r = viewRect(it, info.width, info.height, u, area.w, area.h);
    const s = area.w / r[2];
    el.style.transform = `translate(${-r[0] * s}px, ${-r[1] * s}px) scale(${s})`;
    return s;
  }

  /** A picture's CSS filter, in frame pixels: a blurred intro (its own `blur`) and the whoosh's blur (`prog` 0 to 1). */
  filterFor(it, s, prog) {
    const px = (it.blur || 0) + 90 * prog;
    return px > 0 ? `blur(${(px / s).toFixed(2)}px)` : '';
  }

  /** A blurred copy behind a picture shown whole, so the area has no black bars. */
  syncBackdrop(item, main, info, area) {
    if (!item) {
      if (this.backdrop) this.backdrop.style.visibility = 'hidden';
      return;
    }
    if (!this.backdrop || this.backdrop.dataset.src !== item.src) {
      this.backdrop?.remove();
      const b = document.createElement('video');
      b.muted = true;
      b.playsInline = true;
      b.preload = 'auto';
      b.src = fileUrl(item.src);
      b.dataset.src = item.src;
      b.className = 'backdrop';
      this.videoLayer.prepend(b);
      this.backdrop = b;
    }
    const b = this.backdrop;
    const s = Math.max(area.w / info.width, area.h / info.height) * 1.08;
    // the blur is set in the element's own pixels, so it is 36 frame pixels after the scale, as in the export
    Object.assign(b.style, { visibility: 'visible', width: `${info.width}px`, height: `${info.height}px`, transform: `translate(${(area.w - info.width * s) / 2}px, ${(area.h - info.height * s) / 2}px) scale(${s})`, filter: `blur(${(36 / s).toFixed(2)}px) brightness(0.55)` });
    if (Math.abs(b.currentTime - main.currentTime) > 0.15 && !b.seeking) b.currentTime = main.currentTime;
    if (main.paused !== b.paused) (main.paused ? b.pause() : b.play().catch(() => {}));
  }

  // ---- reactions ----
  /** Elements for one reaction: a video (the see-through copy of a green-screen clip, over the picture or after
   *  it, so no green shows) or an image, plus a blurred copy behind it when it fills the area after a clip. */
  rxFor(it, after) {
    const src = (it.kind !== 'image' && it.alpha) || it.src;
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

  syncReactions(project, area = { x: 0, y: 0, w: project.width, h: project.height }) {
    const t = this.t;
    const { w: W, h: H, x: AX, y: AY } = area; // a reaction after a clip fills the clip area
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
      r.fg.style.zIndex = String(after ? 1 : 10 + order); // as in the export: reactions over the clip above a full-screen one
      // size and place
      const mw = it.mw || 16;
      const mh = it.mh || 9;
      if (after) {
        const k = Math.min(W / mw, H / mh);
        Object.assign(r.fg.style, { left: `${AX + (W - mw * k) / 2}px`, top: `${AY + (H - mh * k) / 2}px`, width: `${mw * k}px`, height: `${mh * k}px` });
        const c = Math.max(W / mw, H / mh) * 1.08;
        Object.assign(r.bg.style, { left: `${AX + (W - mw * c) / 2}px`, top: `${AY + (H - mh * c) / 2}px`, width: `${mw * c}px`, height: `${mh * c}px`, clipPath: `inset(${Math.max(0, -((H - mh * c) / 2))}px ${Math.max(0, -((W - mw * c) / 2))}px)` });
      } else {
        const b = it.box || defaultBox(assets.layout, mw, mh, undefined, project); // the export uses the same box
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
