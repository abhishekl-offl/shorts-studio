// The timeline: one row per track, items you can select, drag, and trim by their edges.
// It never changes the project itself. Every edit goes through `app` (see main.js):
//   app.beginEdit()            start a gesture
//   app.draft(fn)              redo the gesture from its starting point with fn(project)
//   app.commit(label, judge)   finish it (undo step, save, judgments); judge(before, after) -> events
import { clamp, dur, editVideo, end, findItem, punchlinesOf, quantize, snapPoints, snapTime, totalDuration, trimEdge, videoTrack } from './model.js';

const ROW_H = { video: 70, overlay: 46, graphics: 30, text: 32, audio: 44 }; // height of one lane

/** Items that overlap in time get their own lane, so none hides under another. Returns {lane by id, count}. */
function lanesOf(items) {
  const ends = [];
  const lane = new Map();
  for (const it of [...items].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))) {
    let k = ends.findIndex((e) => e <= it.start + 1e-6);
    if (k < 0) k = ends.push(0) - 1;
    ends[k] = end(it);
    lane.set(it.id, k);
  }
  return { lane, count: Math.max(1, ends.length) };
}
const PAD_RIGHT = 40; // empty space after the end, in pixels

const fmtTime = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class Timeline {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this.pps = 60; // pixels per second
    this.els = new Map(); // item id -> element
    this.drag = null;
    root.innerHTML = `
      <div class="tl-heads"><div class="tl-corner"></div></div>
      <div class="tl-scroll"><div class="tl-inner"><canvas class="tl-ruler" height="24"></canvas><div class="tl-rows"></div><div class="tl-playhead"><i></i></div></div></div>`;
    this.heads = root.querySelector('.tl-heads');
    this.scroll = root.querySelector('.tl-scroll');
    this.inner = root.querySelector('.tl-inner');
    this.ruler = root.querySelector('.tl-ruler');
    this.rows = root.querySelector('.tl-rows');
    this.playhead = root.querySelector('.tl-playhead');
    this.inner.addEventListener('pointerdown', (e) => this.onDown(e));
    this.inner.addEventListener('pointermove', (e) => this.onMove(e));
    this.inner.addEventListener('pointerup', (e) => this.onUp(e));
    this.inner.addEventListener('pointercancel', (e) => this.onUp(e));
    this.inner.addEventListener('dblclick', (e) => {
      const el = e.target.closest('.tl-item');
      if (el) app.focusText(el.dataset.id);
    });
    this.scroll.addEventListener(
      'wheel',
      (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const x = e.clientX - this.inner.getBoundingClientRect().left;
        const t = x / this.pps;
        this.app.zoomedByHand = true;
        this.setZoom(this.pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
        this.scroll.scrollLeft = t * this.pps - (e.clientX - this.scroll.getBoundingClientRect().left);
      },
      { passive: false },
    );
    this.scroll.addEventListener('scroll', () => (this.heads.scrollTop = this.scroll.scrollTop));
  }

  setZoom(pps) {
    this.pps = clamp(pps, 8, 600);
    this.render();
  }

  fit() {
    const { project } = this.app.state;
    const w = this.scroll.clientWidth - 40;
    this.setZoom(w / Math.max(1, totalDuration(project)));
    this.scroll.scrollLeft = 0;
  }

  timeAt(clientX) {
    return Math.max(0, (clientX - this.inner.getBoundingClientRect().left) / this.pps);
  }

  // ---- drawing ----
  render() {
    const { project, selected } = this.app.state;
    if (!project) return;
    const total = totalDuration(project);
    const width = Math.max(this.scroll.clientWidth, total * this.pps + PAD_RIGHT);
    this.inner.style.width = `${width}px`;
    this.drawRuler(width, total);

    // one row and one header per track
    if (this.rows.children.length !== project.tracks.length) {
      this.rows.innerHTML = '';
      this.heads.querySelectorAll('.tl-head').forEach((n) => n.remove());
      this.els.clear();
      for (const t of project.tracks) {
        const row = document.createElement('div');
        row.className = `tl-row tl-${t.type}`;
        row.dataset.track = t.id;
        this.rows.appendChild(row);
        const head = document.createElement('div');
        head.className = 'tl-head';
        head.innerHTML = `<span>${escapeHtml(t.name)}</span>`;
        if (t.type !== 'text' && t.type !== 'graphics') {
          const b = document.createElement('button');
          b.className = 'btn small tl-mute';
          b.title = t.type === 'video' ? 'Turn the clips\' own sound on or off' : t.type === 'overlay' ? 'Turn the sound of every reaction on this row on or off' : 'Turn this track on or off';
          b.onclick = () => this.app.toggleMute(t.id);
          head.appendChild(b);
        }
        head.dataset.track = t.id;
        this.heads.appendChild(head);
      }
    }
    for (const t of project.tracks) {
      const b = this.heads.querySelector(`.tl-head[data-track="${t.id}"] .tl-mute`);
      if (b) {
        b.textContent = t.muted ? 'Off' : 'On';
        b.classList.toggle('on', !t.muted);
      }
    }

    const seen = new Set();
    for (const t of project.tracks) {
      const row = this.rows.querySelector(`[data-track="${t.id}"]`);
      row.classList.toggle('muted', !!t.muted);
      const laneH = ROW_H[t.type];
      const { lane, count } = t.type === 'video' ? { lane: new Map(), count: 1 } : lanesOf(t.items);
      row.style.height = `${laneH * count}px`;
      this.heads.querySelector(`.tl-head[data-track="${t.id}"]`).style.height = `${laneH * count}px`;
      for (const it of t.items) {
        seen.add(it.id);
        let el = this.els.get(it.id);
        if (!el) {
          el = document.createElement('div');
          el.dataset.id = it.id;
          el.innerHTML = '<div class="tl-fill"></div><span class="tl-label"></span><b class="h-l"></b><b class="h-r"></b>';
          this.els.set(it.id, el);
        }
        if (el.parentNode !== row) row.appendChild(el);
        const w = Math.max(3, dur(it) * this.pps);
        el.className = `tl-item k-${it.type}${t.role ? ` r-${t.role}` : ''}${it.id === selected ? ' sel' : ''}${it.muted ? ' off' : ''}`;
        el.style.left = `${it.start * this.pps}px`;
        el.style.width = `${w}px`;
        el.style.top = `${(lane.get(it.id) || 0) * laneH + 2}px`;
        el.style.height = `${laneH - 4}px`;
        el.querySelector('.tl-label').textContent = this.labelOf(it, t);
        this.fill(el, it, t, w);
      }
    }
    for (const [id, el] of this.els) {
      if (!seen.has(id)) {
        el.remove();
        this.els.delete(id);
      }
    }
    this.setTime(this.app.time());
  }

  labelOf(it, track) {
    if (it.type === 'reaction') {
      const r = this.app.reaction(it.reaction);
      return `${it.place === 'after' ? 'After: ' : ''}${r?.name || it.reaction}${it.kind === 'clip' && !it.sound ? '  (sound off)' : ''}`;
    }
    if (it.type === 'arrow') return 'Arrow';
    if (it.type === 'clip') return `${it.label || it.src.split('/').pop()}  ${dur(it).toFixed(1)} s`;
    if (it.type === 'freeze') return `Hold  ${dur(it).toFixed(1)} s`;
    if (it.type === 'card' || it.type === 'text') return it.text || '';
    const name = it.sound ? this.app.soundName(it.sound) : it.label || it.src.split('/').pop();
    const db = it.gain_db ?? 0;
    return `${name}${Math.abs(db) >= 0.5 ? `  ${db > 0 ? '+' : ''}${db.toFixed(0)} dB` : ''}`;
  }

  /** The picture inside an item: stills for video, a waveform for sound. Redrawn only when it would change. */
  fill(el, it, track, w) {
    const box = el.querySelector('.tl-fill');
    if (it.type === 'reaction') {
      // its still, repeated along it
      const n = clamp(Math.round(w / 60), 1, 8);
      const sig = `${it.still}|${n}`;
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      box.innerHTML = '';
      for (let k = 0; k < n; k++) {
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.draggable = false;
        img.src = `/file?p=${encodeURIComponent(it.still)}`;
        box.appendChild(img);
      }
      return;
    }
    if (it.type === 'clip' || it.type === 'freeze') {
      if (this.drag?.started) return; // stills are refreshed when the drag ends
      const n = clamp(Math.round(w / 44), 1, 14);
      const sig = `${it.src}|${it.in ?? it.at}|${it.out ?? ''}|${n}`;
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      box.innerHTML = '';
      for (let k = 0; k < n; k++) {
        const t = it.type === 'freeze' ? it.at : it.in + ((k + 0.5) / n) * (it.out - it.in);
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.draggable = false;
        img.src = `/api/frame?p=${encodeURIComponent(it.src)}&t=${t.toFixed(1)}&h=140`;
        box.appendChild(img);
      }
    } else if (it.type === 'audio') {
      const sig = `${it.src}|${it.in.toFixed(3)}|${it.out.toFixed(3)}|${Math.round(w)}`;
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      let c = box.querySelector('canvas');
      if (!c) {
        c = document.createElement('canvas');
        box.appendChild(c);
      }
      const h = ROW_H.audio - 6;
      c.width = Math.min(8000, Math.round(w));
      c.height = h;
      const peaks = this.app.peaks(it.src, () => {
        box.dataset.sig = '';
        this.render();
      });
      if (peaks) drawWave(c, peaks, it.in, it.out);
    }
  }

  drawRuler(width, total) {
    const c = this.ruler;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.min(16000, width * dpr);
    c.style.width = `${width}px`;
    const g = c.getContext('2d');
    g.scale(c.width / width, dpr);
    g.clearRect(0, 0, width, 24);
    g.font = '10px -apple-system, sans-serif';
    g.fillStyle = '#9a9ab0';
    g.strokeStyle = '#3a3a52';
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60].find((s) => s * this.pps >= 60) || 60;
    for (let t = 0; t <= width / this.pps; t += step) {
      const x = Math.round(t * this.pps) + 0.5;
      g.beginPath();
      g.moveTo(x, 14);
      g.lineTo(x, 24);
      g.stroke();
      g.fillText(step < 1 ? t.toFixed(step < 0.25 ? 1 : 2).replace(/0$/, '') + 's' : fmtTime(t), x + 3, 11);
    }
    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(total * this.pps, 0, width, 24);
  }

  setTime(t) {
    this.playhead.style.transform = `translateX(${t * this.pps}px)`;
  }

  follow(t) {
    const x = t * this.pps;
    const left = this.scroll.scrollLeft;
    const w = this.scroll.clientWidth;
    if (x < left || x > left + w - 60) this.scroll.scrollLeft = Math.max(0, x - 80);
  }

  // ---- pointer ----
  onDown(e) {
    if (e.button !== 0) return;
    this.app.endTry(); // a Try shows a temporary copy: what gets dragged is the real item
    const itemEl = e.target.closest('.tl-item');
    this.inner.setPointerCapture(e.pointerId);
    if (!itemEl) {
      this.app.select(null);
      this.drag = { kind: 'scrub' };
      this.app.seek(this.timeAt(e.clientX));
      return;
    }
    const id = itemEl.dataset.id;
    if (!findItem(this.app.state.project, id)) return; // it was only in the Try, which is over now
    this.app.select(id);
    const edge = e.target.classList.contains('h-l') ? 'l' : e.target.classList.contains('h-r') ? 'r' : null;
    const { project } = this.app.state;
    const { item, track } = findItem(project, id);
    this.drag = {
      kind: edge ? 'trim' : 'move',
      edge,
      id,
      x0: e.clientX,
      started: false,
      isVideo: track.type === 'video',
      start0: item.start,
      end0: end(item),
      grab: this.timeAt(e.clientX) - item.start,
      points: snapPoints(project, id).concat(this.app.time()),
      pairStart0: item.pair ? findItem(project, item.pair)?.item.start ?? null : null, // a reaction's own paired sound moves with it
    };
  }

  onMove(e) {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'scrub') return this.app.seek(this.timeAt(e.clientX));
    const dx = e.clientX - d.x0;
    if (!d.started) {
      if (Math.abs(dx) < 3) return;
      d.started = true;
      this.app.beginEdit();
    }
    const { linked, snap } = this.app.state;
    const fps = this.app.state.project.fps;
    const tol = snap && !e.altKey ? 8 / this.pps : 0;
    const dt = dx / this.pps;

    if (d.kind === 'trim') {
      this.app.draft((p) => {
        const { item } = findItem(p, d.id);
        if (d.isVideo) {
          editVideo(p, linked, (headTrim) => {
            const applied = trimEdge(item, d.edge, quantize(d.edge === 'l' ? dt : snapTime(d.end0 + dt, d.points, tol) - d.end0, fps));
            if (d.edge === 'l' && item.type === 'clip') headTrim.set(item.id, applied);
          });
        } else {
          const edge0 = d.edge === 'l' ? d.start0 : d.end0;
          trimEdge(item, d.edge, snapTime(edge0 + dt, d.points, tol) - edge0);
          if (item.fit_video && d.edge === 'r') item.fit_video = false; // the owner set where the music ends
          const pair = d.pairStart0 != null ? findItem(p, item.pair) : null; // a reaction's paired sound starts with it
          if (pair) pair.item.start = Math.max(0, d.pairStart0 + item.start - d.start0);
        }
      });
      // show the frame at the edge being cut
      if (d.isVideo) {
        const { item } = findItem(this.app.state.project, d.id);
        this.app.seek(d.edge === 'l' ? item.start : Math.max(item.start, end(item) - 1 / fps), { quiet: true });
      }
    } else if (d.isVideo) {
      const at = this.timeAt(e.clientX);
      this.app.draft((p) => {
        const v = videoTrack(p);
        const from = v.items.findIndex((x) => x.id === d.id);
        // with "Keep sounds with clips" on, a clip's full-screen punchlines move with it
        const n = 1 + (linked ? punchlinesOf(v.items, v.items[from]).length : 0);
        editVideo(p, linked, () => {
          const moved = v.items.splice(from, n);
          // starts still hold the layout from before the drag: the clip lands after every clip whose middle the pointer has passed
          let to = 0;
          for (const other of v.items) if (at > other.start + dur(other) / 2) to++;
          if (linked && moved[0].type !== 'reaction') while (v.items[to]?.type === 'reaction') to++; // never between another clip and its punchline
          v.items.splice(to, 0, ...moved);
        });
      });
    } else {
      this.app.draft((p) => {
        const { item } = findItem(p, d.id);
        let s = d.start0 + dt;
        if (tol) {
          const a = snapTime(s, d.points, tol);
          const b = snapTime(s + dur(item), d.points, tol) - dur(item);
          s = Math.abs(a - s) <= Math.abs(b - s) ? a : b;
        }
        item.start = Math.max(0, Math.round(s * 1000) / 1000);
        if (d.pairStart0 != null) {
          const pair = findItem(p, item.pair);
          if (pair) pair.item.start = Math.max(0, Math.round((d.pairStart0 + item.start - d.start0) * 1000) / 1000);
        }
      });
    }
  }

  onUp(e) {
    const d = this.drag;
    this.drag = null;
    if (this.inner.hasPointerCapture(e.pointerId)) this.inner.releasePointerCapture(e.pointerId);
    if (!d || d.kind === 'scrub' || !d.started) return;
    const label = d.kind === 'trim' ? 'Trim' : d.isVideo ? 'Reorder' : 'Move';
    this.app.commit(label, (before, after) => judge(d, before, after));
    this.render();
  }
}

/** Turn a finished drag into judgment events by comparing the item before and after. */
function judge(d, before, after) {
  const b = findItem(before, d.id);
  const a = findItem(after, d.id);
  if (!a || !b) return [];
  const role = a.track.role;
  if (d.kind === 'trim') {
    if (a.item.type === 'clip') return [{ type: 'clip_trim', src: a.item.src, before: [b.item.in, b.item.out], after: [a.item.in, a.item.out] }];
    if (a.item.type === 'audio') return [{ type: 'cut', role, sound: a.item.sound || null, src: a.item.sound ? undefined : a.item.src, in: a.item.in, out: a.item.out }];
    if (a.item.type === 'reaction') return [{ type: 'reaction_time', reaction: a.item.reaction, place: a.item.place, in: a.item.in, dur: a.item.dur }];
    return [{ type: 'length', kind: a.item.type, before: b.item.dur, after: a.item.dur }];
  }
  if (d.isVideo) {
    return a.index === b.index ? [] : [{ type: 'reorder', from: b.index, to: a.index, label: a.item.label || null }];
  }
  if (a.item.type === 'reaction' && Math.abs(a.item.start - b.item.start) > 0.02) {
    return [{ type: 'reaction_time', reaction: a.item.reaction, place: a.item.place, delta: Math.round((a.item.start - b.item.start) * 1000) / 1000 }];
  }
  if (a.item.type === 'audio' && Math.abs(a.item.start - b.item.start) > 0.02) {
    return [{ type: 'move', role, sound: a.item.sound || null, delta: Math.round((a.item.start - b.item.start) * 1000) / 1000 }];
  }
  return [];
}

/** Draw the part in..out of a sound's loudness outline into a canvas. */
export function drawWave(canvas, peaks, from, to, color = 'rgba(255,255,255,0.55)') {
  const g = canvas.getContext('2d');
  const { width: w, height: h } = canvas;
  g.clearRect(0, 0, w, h);
  g.fillStyle = color;
  const a = from * peaks.per_second;
  const span = (to - from) * peaks.per_second;
  for (let x = 0; x < w; x++) {
    const i0 = Math.floor(a + (x / w) * span);
    const i1 = Math.max(i0 + 1, Math.floor(a + ((x + 1) / w) * span));
    let m = 0;
    for (let i = i0; i < i1 && i < peaks.peaks.length; i++) m = Math.max(m, peaks.peaks[i] || 0);
    const bar = Math.max(1, m * (h - 2));
    g.fillRect(x, (h - bar) / 2, 1, bar);
  }
}

