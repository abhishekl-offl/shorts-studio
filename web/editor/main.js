// The editor page: holds the project, undo history, saving, judgments, and wires the player, the timeline
// and the side panel together. Every change to the project goes through beginEdit / draft / commit here.
import { Inspector } from './inspector.js';
import * as M from './model.js';
import { loadFonts } from './overlays.js';
import { Preview } from './preview.js';
import { Timeline } from './timeline.js';

const $ = (s) => document.querySelector(s);
const clone = (o) => JSON.parse(JSON.stringify(o));
const round1 = (v) => Math.round(v * 10) / 10;
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

async function api(method, url, body, keepalive = false) {
  const text = body ? JSON.stringify(body) : undefined;
  // keepalive lets a request finish after the page has gone; browsers allow it only for small bodies (64 KB in all)
  const r = await fetch(url, { method, keepalive: keepalive && (!text || text.length < 60000), headers: body ? { 'Content-Type': 'application/json' } : {}, body: text }).catch(() => {
    throw new Error('Shorts Studio is not running. Start it again.');
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

class App {
  state = { project: null, srcInfo: {}, rev: 0, selected: null, linked: true, snap: true };
  undoStack = [];
  redoStack = [];
  editing = null; // an open gesture: {before, label, judge}
  trying = null; // a temporary swap being auditioned: {before}
  sounds = [];
  cuts = {};
  learned = null;
  peaksCache = new Map();
  pendingJudgments = [];

  async init() {
    this.id = new URLSearchParams(location.search).get('p');
    // the id goes into request addresses: take only a plain project name
    if (this.id && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(this.id)) this.id = null;
    if (!this.id) return this.listProjects();
    const [loaded, lib] = await Promise.all([api('GET', `/api/projects/${this.id}`), api('GET', '/api/sounds'), loadFonts()]);
    this.sounds = lib.sounds;
    this.soundMap = new Map(lib.sounds.map((s) => [s.file, s]));
    this.cuts = lib.cuts;
    this.learned = lib.learned;
    this.state.project = loaded.project;
    this.state.srcInfo = loaded.srcInfo;
    for (const t of loaded.project.tracks) for (const it of t.items) if (it.src && loaded.srcInfo[it.src]?.duration) it.srcDur = loaded.srcInfo[it.src].duration;
    $('#project-name').textContent = loaded.project.name || this.id;
    document.title = `${loaded.project.name || this.id} · Shorts Studio`;

    const stage = $('#stage');
    stage.style.width = `${loaded.project.width}px`;
    stage.style.height = `${loaded.project.height}px`;
    const canvas = stage.querySelector('canvas');
    canvas.width = loaded.project.width;
    canvas.height = loaded.project.height;
    this.preview = new Preview({ stage, getState: () => this.state, onTick: (t, playing) => this.tick(t, playing) });
    this.timeline = new Timeline($('#timeline'), this);
    this.inspector = new Inspector($('#inspector'), $('#sounds'), this);
    this.layout();
    // keep the whole reel in view until the owner zooms by hand; also covers a pane that opens at zero size
    new ResizeObserver(() => {
      this.layout();
      if (!this.zoomedByHand) this.timeline.fit();
    }).observe($('#editor'));
    this.inspector.render(true);
    this.bindBar();
    this.bindKeys();
    // warm up the sounds so the first play is complete
    for (const t of loaded.project.tracks) if (t.type === 'audio') for (const it of t.items) this.preview.buffer(it.src).catch(() => {});
    // Leaving, reloading or closing: finish the open edit, then send what is not on disk yet, at once.
    window.addEventListener('pagehide', () => {
      this.flushEdit();
      this.endTry();
      if (this.unsaved) this.saveNow(true);
      this.sendJudgments(true);
    });
  }

  async listProjects() {
    const list = await api('GET', '/api/projects');
    $('#editor').hidden = true;
    const box = $('#projects');
    box.hidden = false;
    box.innerHTML = '<h1>Projects</h1>' + (list.length ? '' : '<p class="muted">No projects yet. Give Claude the clips and it will build the first cut here.</p>');
    for (const p of list) {
      const a = document.createElement('a');
      a.className = 'card proj';
      a.href = `/editor/?p=${encodeURIComponent(p.id)}`;
      a.innerHTML = `<b></b><span class="muted small"></span>`;
      a.querySelector('b').textContent = p.name;
      a.querySelector('span').textContent = `${p.seconds.toFixed(1)} s · last changed ${new Date(p.updated).toLocaleString()}`;
      box.appendChild(a);
    }
  }

  // ---- small helpers the timeline and panel use ----
  time() {
    return this.preview ? this.preview.t : 0;
  }
  sound(file) {
    return this.soundMap.get(file) || null;
  }
  soundName(file) {
    return this.sound(file)?.name || file;
  }
  peaks(src, onLoad) {
    const hit = this.peaksCache.get(src);
    if (hit && !(hit instanceof Promise)) return hit;
    if (!hit) {
      const p = api('GET', `/api/peaks?p=${encodeURIComponent(src)}`).then(
        (data) => {
          this.peaksCache.set(src, data);
          onLoad?.();
        },
        () => this.peaksCache.delete(src),
      );
      this.peaksCache.set(src, p);
    }
    return null;
  }

  layout() {
    const wrap = $('#stage-wrap');
    const area = $('.ed-player');
    const { width, height } = this.state.project;
    const k = Math.min((area.clientWidth - 24) / width, (area.clientHeight - 24) / height);
    $('#stage').style.transform = `scale(${k})`;
    wrap.style.width = `${width * k}px`;
    wrap.style.height = `${height * k}px`;
    this.timeline?.render();
  }

  tick(t, playing) {
    this.timeline.setTime(t);
    if (playing) this.timeline.follow(t);
    const label = `${fmt(t)} / ${fmt(M.totalDuration(this.state.project))}`;
    if (label !== this.lastLabel) $('#time').textContent = this.lastLabel = label;
    if (playing !== this.lastPlaying) {
      this.lastPlaying = playing;
      $('#play').textContent = playing ? 'Pause' : 'Play';
    }
  }

  // ---- selection and transport ----
  select(id) {
    if (id === this.state.selected) return;
    this.flushEdit();
    this.state.selected = id;
    this.inspector.filter = ''; // a search typed for one sound must not hide the list of the next
    this.timeline.render();
    this.inspector.render(true);
  }

  seek(t) {
    this.endTry();
    this.preview.seek(t);
  }

  focusText(id) {
    this.select(id);
    this.inspector.root.querySelector('[data-role="text"]')?.focus();
  }

  // ---- the edit cycle ----
  /** Start a gesture. label and judge are used if the gesture is cut short (for example by clicking away). */
  beginEdit(label = 'Edit', judge = null) {
    this.flushEdit();
    this.endTry();
    this.editing = { before: clone(this.state.project), label, judge };
  }

  /** Redo the open gesture from its starting point. */
  draft(fn) {
    if (!this.editing) return;
    const p = clone(this.editing.before);
    fn(p);
    M.fitMusic(p); // music that runs to the end of the video keeps doing so, whatever was edited
    this.setProject(p);
    this.save(); // words and numbers are on disk while they are typed, not only when the box is left
  }

  /** keepPanel: the edit came from a box in the side panel, so the panel is left alone and the cursor stays. */
  commit(label, judge, { keepPanel = false } = {}) {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    const after = this.state.project;
    if (JSON.stringify(e.before) === JSON.stringify(after)) return;
    const events = (judge || e.judge)?.(e.before, after) || [];
    const jid = events.length ? M.newId('j') : null; // lets an undo take these judgments back
    for (const ev of events) ev.jid = jid;
    this.undoStack.push({ project: e.before, jid });
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
    this.judge(events);
    this.afterCut(e.before, after);
    this.save();
    if (keepPanel) this.inspector.refreshHead();
    else this.inspector.render(true);
    this.timeline.render();
    this.updateBar();
  }

  flushEdit() {
    if (this.editing) this.commit(this.editing.label, this.editing.judge);
  }

  /** One-step edit. */
  edit(label, fn, judge) {
    this.beginEdit(label, judge);
    this.draft(fn);
    this.commit(label, judge);
  }

  setProject(p) {
    this.state.project = p;
    this.state.rev++;
    this.timeline.render();
    this.preview.refresh();
  }

  undo() {
    this.flushEdit();
    this.endTry();
    if (!this.undoStack.length) return;
    const step = this.undoStack.pop();
    this.redoStack.push({ project: this.state.project, jid: step.jid });
    if (step.jid) this.judge([{ type: 'undo', ref: step.jid }]);
    this.setProject(step.project);
    this.afterHistory();
  }

  redo() {
    this.flushEdit();
    this.endTry();
    if (!this.redoStack.length) return;
    const step = this.redoStack.pop();
    this.undoStack.push({ project: this.state.project, jid: step.jid });
    if (step.jid) this.judge([{ type: 'redo', ref: step.jid }]);
    this.setProject(step.project);
    this.afterHistory();
  }

  afterHistory() {
    if (this.state.selected && !M.findItem(this.state.project, this.state.selected)) this.state.selected = null;
    this.save();
    this.inspector.render(true);
    this.timeline.render();
    this.updateBar();
  }

  // ---- saving ----
  save() {
    this.unsaved = (this.unsaved || 0) + 1; // changes that are not on disk yet
    $('#saved').textContent = 'Saving';
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  async saveNow(leaving = false) {
    clearTimeout(this.saveTimer);
    const upTo = this.unsaved;
    try {
      // while a sound is being tried the page shows a temporary copy: the real cut is what gets saved
      await api('PUT', `/api/projects/${this.id}`, this.trying ? this.trying.before : this.state.project, leaving);
      if (this.unsaved === upTo) {
        this.unsaved = 0;
        $('#saved').textContent = 'Saved';
      }
    } catch (err) {
      $('#saved').textContent = `Not saved: ${err.message}`;
    }
  }

  // ---- judgments: what the owner's edits teach ----
  judge(events) {
    if (!events.length) return;
    this.pendingJudgments.push(...events);
    clearTimeout(this.judgeTimer);
    this.judgeTimer = setTimeout(() => this.sendJudgments(), 600);
  }

  async sendJudgments(leaving = false) {
    clearTimeout(this.judgeTimer);
    const batch = this.pendingJudgments.splice(0);
    if (!batch.length) return;
    try {
      const r = await api('POST', '/api/judgments', { project: this.id, events: batch }, leaving);
      if (r.learned) this.learned = r.learned;
    } catch (err) {
      console.warn('judgments not saved', err);
      this.pendingJudgments.unshift(...batch);
    }
  }

  /** After a sound's used part changed: offer to save the new cut. A saved cut changes only when he asks. */
  afterCut(before, after) {
    for (const t of after.tracks) {
      if (t.type !== 'audio') continue;
      for (const it of t.items) {
        if (!it.sound || it.fit_video) continue;
        const b = M.findItem(before, it.id)?.item;
        if (!b || b.sound !== it.sound || (Math.abs(b.in - it.in) < 0.002 && Math.abs(b.out - it.out) < 0.002)) continue;
        this.toast(`Cut changed for ${this.soundName(it.sound)}.`, { action: 'Always use this cut', onAction: () => this.rememberCut(it.id, true) });
      }
    }
  }

  async rememberCut(id, on) {
    this.endTry(); // while a sound is being tried the page holds a temporary copy: the cut to save is the real one
    const f = M.findItem(this.state.project, id);
    if (!f?.item.sound) return;
    const { item, track } = f;
    const url = `/api/cuts/${encodeURIComponent(item.sound)}`;
    // Music that runs to the end of the video stops where this reel stops, which he did not choose:
    // only its starting point is remembered.
    const out = item.fit_video ? item.srcDur || item.out : item.out;
    this.cuts = on ? await api('PUT', url, { in: item.in, out, project: this.id }) : await api('DELETE', url);
    if (on) this.judge([{ type: 'cut', role: track.role, sound: item.sound, in: item.in, out, remembered: true }]);
    this.toast(on ? `Saved. ${this.soundName(item.sound)} will always use this cut.` : `Removed the saved cut for ${this.soundName(item.sound)}.`);
    this.inspector.render(true);
  }

  useWholeSound(id) {
    this.edit('Use whole sound', (p) => {
      const it = M.findItem(p, id).item;
      it.in = 0;
      it.out = it.srcDur || it.out;
      M.fitMusic(p); // music that runs to the end of the video still ends there
    });
  }

  applySavedCut(id) {
    this.edit('Use saved cut', (p) => {
      const it = M.findItem(p, id).item;
      const c = this.cuts[it.sound];
      it.in = c.in;
      it.out = c.out;
      it.max_out = c.out;
    });
  }

  // ---- edits ----
  toggleMute(trackId) {
    this.edit('Track on or off', (p) => {
      const t = M.trackOf(p, trackId);
      t.muted = !t.muted;
    });
  }

  remove(id) {
    const f = M.findItem(this.state.project, id);
    if (!f) return;
    const events = [];
    const note = (it, track, withClip = false) => {
      if (it.type === 'audio' && it.sound) events.push({ type: 'remove', role: track.role, sound: it.sound, placed_by: it.slot?.picked_by || 'owner', ...(withClip ? { with_clip: true } : {}), slot: { when: it.slot?.when || [], moment: it.slot?.moment || '' } });
    };
    this.beginEdit('Delete');
    this.draft((p) => {
      const { item, track } = M.findItem(p, id);
      if (track.type === 'video') {
        // the sounds, words and voice that sit on this clip go with it
        const riders = this.state.linked ? new Set(M.itemsOn(p, item)) : new Set();
        for (const t of p.tracks) {
          if (t.type === 'video') continue;
          t.items = t.items.filter((it) => {
            if (!riders.has(it.id)) return true;
            note(it, t, true); // it went with its clip: no judgment of the sound itself
            return false;
          });
        }
        M.editVideo(p, this.state.linked, () => (track.items = track.items.filter((x) => x.id !== id)));
      } else {
        note(item, track);
        track.items = track.items.filter((x) => x.id !== id);
      }
    });
    this.state.selected = null;
    this.commit('Delete', () => events);
  }

  trimToPlayhead(id, edge) {
    const t = this.time();
    const f = M.findItem(this.state.project, id);
    if (!f || t <= f.item.start + 0.01 || t >= M.end(f.item) - 0.01) return this.toast('Move the playhead inside the item first.');
    const fps = this.state.project.fps;
    this.edit(
      edge === 'l' ? 'Start here' : 'End here',
      (p) => {
        const { item, track } = M.findItem(p, id);
        const delta = edge === 'l' ? t - item.start : t - M.end(item);
        if (track.type === 'video') {
          M.editVideo(p, this.state.linked, (headTrim) => {
            const applied = M.trimEdge(item, edge, M.quantize(delta, fps));
            if (edge === 'l' && item.type === 'clip') headTrim.set(item.id, applied);
          });
        } else {
          M.trimEdge(item, edge, delta);
          if (item.fit_video && edge === 'r') item.fit_video = false; // he set where the music ends
        }
      },
      (before, after) => {
        const b = M.findItem(before, id).item;
        const a = M.findItem(after, id);
        if (a.item.type === 'clip') return [{ type: 'clip_trim', src: a.item.src, before: [b.in, b.out], after: [a.item.in, a.item.out] }];
        if (a.item.type === 'audio') return [{ type: 'cut', role: a.track.role, sound: a.item.sound || null, in: a.item.in, out: a.item.out }];
        return [{ type: 'length', kind: a.item.type, before: b.dur, after: a.item.dur }];
      },
    );
    if (edge === 'l') this.seek(M.findItem(this.state.project, id).item.start);
  }

  /** Where a sound effect really starts: playing from here puts its attack on the moment it is placed at. */
  leadOf(s) {
    return s.kind === 'sfx' && s.lead && s.lead < s.seconds - 0.1 ? s.lead : 0;
  }

  /** Put `file` in an audio item, with its saved cut and at about the loudness of the sound it replaces. */
  swapInto(item, track, file) {
    const s = this.sound(file);
    const old = this.sound(item.sound);
    const length = M.dur(item);
    const cut = this.cuts[file];
    item.sound = file;
    item.src = `sfx:${file}`;
    item.srcDur = s.seconds;
    item.in = cut ? cut.in : this.leadOf(s);
    // music keeps its length. A sound effect uses its saved cut; without one it keeps the length of the place
    // it goes into when the old sound had been cut short to fit there, else it plays whole.
    const fitted = old && length < old.seconds - this.leadOf(old) - 0.05; // from where it really starts to its end is whole, not cut short
    const last = cut ? cut.out : s.seconds; // a saved cut also says where the sound must stop
    if (track.role === 'music' || (fitted && !cut)) item.out = Math.min(last, item.in + length);
    else item.out = last;
    if (cut) item.max_out = cut.out;
    else delete item.max_out;
    const learnedDb = this.learned?.sounds?.[file]?.level_db;
    if (learnedDb != null) item.gain_db = learnedDb;
    else if (old?.mean_db != null && s.mean_db != null) {
      const matched = (item.gain_db ?? 0) + (old.mean_db - s.mean_db);
      const ceiling = s.peak_db != null ? 0 - s.peak_db : Infinity; // the level at which its loudest point reaches full scale
      item.gain_db = M.clamp(round1(Math.min(matched, ceiling)), -40, 12);
    }
  }

  replaceSound(id, file, meta) {
    this.endTry();
    this.edit(
      'Swap sound',
      (p) => {
        const { item, track } = M.findItem(p, id);
        this.swapInto(item, track, file);
        item.slot = { ...(item.slot || {}), picked_by: 'owner' };
        M.fitMusic(p);
      },
      (before) => {
        const b = M.findItem(before, id);
        return [{ type: 'replace', role: b.track.role, from: b.item.sound, to: file, to_tier: meta.tier, to_rank: meta.rank, slot: { when: b.item.slot?.when || [], moment: b.item.slot?.moment || '' } }];
      },
    );
    this.toast(`Now using ${this.soundName(file)}.`);
  }

  /** Play the reel around a sound with another sound in its place, then put the original back. */
  tryInContext(id, file) {
    this.flushEdit();
    this.endTry();
    const before = this.state.project;
    const p = clone(before);
    const { item, track } = M.findItem(p, id);
    this.swapInto(item, track, file);
    M.fitMusic(p);
    this.trying = { before };
    this.setProject(p);
    const from = Math.max(0, item.start - 1.5);
    const to = track.role === 'music' ? item.start + 8 : M.end(item) + 1.2;
    this.preview.play(from, to, () => this.endTry());
  }

  endTry() {
    if (!this.trying) return;
    const { before } = this.trying;
    this.trying = null;
    if (this.preview.playing) this.preview.pause();
    this.setProject(before);
  }

  addSound(file) {
    const s = this.sound(file);
    const role = s.kind === 'music' ? 'music' : 'sfx';
    const id = M.newId('a');
    this.edit(
      'Add sound',
      (p) => {
        const track = p.tracks.find((t) => t.type === 'audio' && t.role === role);
        const cut = this.cuts[file];
        const start = role === 'music' ? 0 : this.time();
        const item = { id, type: 'audio', sound: file, src: `sfx:${file}`, srcDur: s.seconds, start, in: cut ? cut.in : this.leadOf(s), out: cut ? cut.out : s.seconds, gain_db: this.learned?.sounds?.[file]?.level_db ?? this.learned?.levels?.[role]?.median_db ?? (role === 'music' ? -16 : -6), slot: { when: s.when, moment: '', alts: [], picked_by: 'owner' } };
        if (cut) item.max_out = cut.out;
        if (role === 'music') {
          item.fit_video = true;
          item.fade_out = 0.8;
        }
        track.items.push(item);
        M.fitMusic(p);
      },
      () => [{ type: 'add', role, sound: file, at: role === 'music' ? 0 : round1(this.time()), slot: { when: s.when } }],
    );
    this.select(id);
  }

  addText() {
    const id = M.newId('t');
    this.edit('Add text', (p) => p.tracks.find((t) => t.type === 'text').items.push({ id, type: 'text', start: this.time(), dur: 2, text: 'New text', style: 'label' }));
    this.focusText(id);
  }

  addCard() {
    const id = M.newId('v');
    const at = M.videoItemAt(this.state.project, this.time());
    this.edit('Add text screen', (p) => {
      const v = M.videoTrack(p);
      const i = at ? v.items.findIndex((x) => x.id === at.id) + 1 : v.items.length;
      M.editVideo(p, this.state.linked, () => v.items.splice(i, 0, { id, type: 'card', start: 0, dur: 1.5, text: 'New text screen', style: 'card' }));
    });
    this.focusText(id);
  }

  // ---- toolbar, keys, messages ----
  bindBar() {
    $('#play').onclick = () => {
      if (this.preview.auditioning) return this.preview.stopAudition(); // a sound playing alone: stop it, nothing else
      this.endTry();
      this.preview.toggle();
    };
    $('#to-start').onclick = () => this.seek(0);
    $('#undo').onclick = () => this.undo();
    $('#redo').onclick = () => this.redo();
    const zoom = (k) => {
      this.zoomedByHand = true;
      this.timeline.setZoom(this.timeline.pps * k);
    };
    $('#zoom-out').onclick = () => zoom(1 / 1.3);
    $('#zoom-in').onclick = () => zoom(1.3);
    $('#zoom-fit').onclick = () => {
      this.zoomedByHand = false;
      this.timeline.fit();
    };
    $('#linked').onclick = () => {
      this.state.linked = !this.state.linked;
      this.updateBar();
    };
    $('#snap').onclick = () => {
      this.state.snap = !this.state.snap;
      this.updateBar();
    };
    $('#add-text').onclick = () => this.addText();
    $('#add-card').onclick = () => this.addCard();
    $('#export').onclick = () => this.export();
    this.updateBar();
  }

  updateBar() {
    $('#undo').disabled = !this.undoStack.length;
    $('#redo').disabled = !this.redoStack.length;
    $('#linked').classList.toggle('on', this.state.linked);
    $('#snap').classList.toggle('on', this.state.snap);
  }

  bindKeys() {
    window.addEventListener('keydown', (e) => {
      const el = document.activeElement;
      const typing = el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable) && el.type !== 'range' && el.type !== 'checkbox';
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        if (typing) return;
        e.preventDefault();
        return e.shiftKey ? this.redo() : this.undo();
      }
      if (typing || mod) return;
      const fps = this.state.project.fps;
      const step = (n) => this.seek(M.quantize(this.time(), fps) + n / fps);
      const sel = this.state.selected || M.videoItemAt(this.state.project, this.time())?.id;
      // not while a button, slider or box in the side panel has the keyboard: there the key belongs to that control
      const removeSelected = () => this.state.selected && !(el && el.closest && el.closest('.ed-side')) && this.remove(this.state.selected);
      const keys = {
        ' ': () => $('#play').click(),
        ArrowLeft: () => step(e.shiftKey ? -10 : -1),
        ArrowRight: () => step(e.shiftKey ? 10 : 1),
        Home: () => this.seek(0),
        End: () => this.seek(M.totalDuration(this.state.project)),
        Delete: () => removeSelected(),
        Backspace: () => removeSelected(),
        '[': () => sel && this.trimToPlayhead(sel, 'l'),
        ']': () => sel && this.trimToPlayhead(sel, 'r'),
        '=': () => $('#zoom-in').click(),
        '+': () => $('#zoom-in').click(),
        '-': () => $('#zoom-out').click(),
        Escape: () => this.select(null),
      };
      if (keys[e.key]) {
        e.preventDefault();
        keys[e.key]();
      }
    });
  }

  toast(text, { action, onAction } = {}) {
    document.querySelector('.toast')?.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.append(text);
    if (action) {
      const b = document.createElement('button');
      b.className = 'btn small primary';
      b.style.marginLeft = '10px';
      b.textContent = action;
      b.onclick = () => {
        el.remove();
        onAction();
      };
      el.append(b);
    }
    document.body.append(el);
    setTimeout(() => el.remove(), action ? 7000 : 2600);
  }

  // ---- export ----
  async export() {
    this.flushEdit();
    this.endTry();
    if (this.preview.playing) this.preview.pause();
    await this.saveNow();
    const modal = $('#modal');
    modal.hidden = false;
    modal.innerHTML = '<div class="card modal-box"><h2>Exporting</h2><div class="bar"><i></i></div><p class="muted" id="x-note">Starting.</p></div>';
    try {
      const { job } = await api('POST', `/api/projects/${this.id}/export`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        const s = await api('GET', `/api/exports/${job}`);
        modal.querySelector('.bar i').style.width = `${Math.round(s.progress * 100)}%`;
        modal.querySelector('#x-note').textContent = `${Math.round(s.progress * 100)}%`;
        if (s.state === 'failed') throw new Error(s.error);
        if (s.state === 'done') {
          modal.innerHTML = `<div class="card modal-box"><h2>Exported</h2><p class="muted small" id="x-name"></p><video controls src="/api/exports/${job}/video"></video><div class="row" style="margin-top:12px"><button class="btn primary" id="x-reveal">Show in Finder</button><button class="btn" id="x-close">Close</button></div></div>`;
          modal.querySelector('#x-name').textContent = s.name;
          modal.querySelector('#x-reveal').onclick = () => api('POST', `/api/exports/${job}/reveal`);
          modal.querySelector('#x-close').onclick = () => (modal.hidden = true);
          return;
        }
      }
    } catch (err) {
      modal.innerHTML = '<div class="card modal-box"><h2>Export failed</h2><pre class="small" id="x-err"></pre><button class="btn" id="x-close">Close</button></div>';
      modal.querySelector('#x-err').textContent = err.message;
      modal.querySelector('#x-close').onclick = () => (modal.hidden = true);
    }
  }
}

const app = new App();
window.app = app; // handy when testing from the console
app.init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<div class="toast bad">Could not open the editor: ${String(err.message).replace(/</g, '&lt;')}</div>`);
});
