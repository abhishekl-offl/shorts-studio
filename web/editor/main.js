// The editor page: holds the project, undo history, saving, judgments, and wires the player, the timeline
// and the side panel together. Every change to the project goes through beginEdit / draft / commit here.
import { Inspector } from './inspector.js';
import * as M from './model.js';
import { assets, loadAssets } from './overlays.js';
import { pickPairSound } from './rank.js';
import { StageEdit } from './stage.js';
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
    const [loaded, lib, rx] = await Promise.all([api('GET', `/api/projects/${this.id}`), api('GET', '/api/sounds'), api('GET', '/api/reactions'), loadAssets()]);
    M.normalizeProject(loaded.project);
    this.reactions = rx.items;
    this.reactionMap = new Map(rx.items.map((r) => [r.id, r]));
    this.sounds = lib.sounds;
    this.soundMap = new Map(lib.sounds.map((s) => [s.file, s]));
    this.cuts = lib.cuts;
    this.learned = lib.learned;
    // see-through reaction clips get their start point measured in the background on a first run: take the
    // measured list as soon as it is ready
    if (rx.items.some((r) => r.alpha && r.lead == null)) {
      api('GET', '/api/reactions?wait=1').then(
        (all) => {
          this.reactions = all.items;
          this.reactionMap = new Map(all.items.map((r) => [r.id, r]));
        },
        () => {},
      );
    }
    // a reaction over the clip written without a box gets the box the player and the export show, so it can be dragged
    for (const it of M.overlayTrack(loaded.project)?.items || []) if (it.type === 'reaction' && !it.box) it.box = M.defaultBox(assets.layout, it.mw, it.mh, undefined, loaded.project);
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
    this.stageEdit = new StageEdit(stage, this);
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
    for (const t of loaded.project.tracks) for (const it of t.items) if (t.type === 'audio' || M.reactionAudio(it)) this.preview.buffer(it.src).catch(() => {});
    // Leaving, reloading or closing: finish the open edit, then send what is not on disk yet, at once.
    window.addEventListener('pagehide', () => {
      this.flushEdit();
      this.endTry();
      if (this.unsaved) this.saveNow(true);
      this.sendJudgments(true);
    });
  }

  /** The project list: each project with its channel's logo and a picture of every library clip it uses, in order. */
  async listProjects() {
    // the clip library is the other half of the app: without it the projects still list, without pictures
    const [list, lib] = await Promise.all([api('GET', '/api/projects'), api('GET', '/api/clips').catch(() => ({ clips: [] }))]);
    const byFile = new Map((lib.clips || []).map((c) => [c.file, c]));
    $('#editor').hidden = true;
    document.body.classList.add('listing'); // the list scrolls as a page; the editor keeps the window fixed
    const box = $('#projects');
    box.hidden = false;
    box.innerHTML = '<h1>Projects</h1>' + (list.length ? '' : '<p class="muted">No projects yet. Give Claude the clips and it will build the first cut here.</p>');
    for (const p of list) {
      const a = document.createElement('a');
      a.className = 'card proj';
      a.href = `/editor/?p=${encodeURIComponent(p.id)}`;
      a.innerHTML = `<div class="ptop"><b></b></div><span class="muted small"></span><div class="pclips"></div>`;
      if (p.mark) {
        const logo = document.createElement('img');
        logo.className = `logo ${p.channel || ''}`;
        logo.src = p.mark;
        logo.alt = '';
        logo.title = p.channel_name || '';
        a.querySelector('.ptop').prepend(logo);
      }
      a.querySelector('b').textContent = p.name;
      a.querySelector('span').textContent = `${p.seconds.toFixed(1)} s · last changed ${new Date(p.updated).toLocaleString()}`;
      const strip = a.querySelector('.pclips');
      for (const file of p.clips || []) {
        const c = byFile.get(file);
        const pic = document.createElement(c?.thumb_url ? 'img' : 'span');
        pic.className = c?.thumb_url ? 'pic' : 'pic none';
        if (c?.thumb_url) {
          pic.src = c.thumb_url;
          pic.alt = '';
          pic.loading = 'lazy';
        }
        pic.title = c ? c.id : `${file.split('/').pop()} is not in the clip library any more`;
        strip.appendChild(pic);
      }
      if (!p.clips?.length) strip.innerHTML = '<span class="muted small">No clips from the clip library.</span>';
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
  reaction(id) {
    return this.reactionMap?.get(id) || null;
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
    $('#stage').style.setProperty('--inv', String(1 / k)); // handles keep the same size on screen at any zoom
    wrap.style.width = `${width * k}px`;
    wrap.style.height = `${height * k}px`;
    this.timeline?.render();
  }

  tick(t, playing) {
    this.timeline.setTime(t);
    this.stageEdit?.update(t);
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
    this.endTry(); // a Try shows a temporary copy: what is deleted and judged is the real item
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
        // the sounds, words and voice that sit on this clip go with it, and so do its full-screen punchlines with what sits on them
        const punch = this.state.linked ? M.punchlinesOf(track.items, item) : [];
        const riders = this.state.linked ? new Set([item, ...punch].flatMap((x) => M.itemsOn(p, x))) : new Set();
        for (const t of p.tracks) {
          if (t.type === 'video') continue;
          t.items = t.items.filter((it) => {
            if (!riders.has(it.id)) return true;
            note(it, t, true); // it went with its clip: no judgment of the sound itself
            return false;
          });
        }
        M.editVideo(p, this.state.linked, () => (track.items = track.items.filter((x) => x.id !== id && !punch.includes(x))));
      } else {
        note(item, track);
        track.items = track.items.filter((x) => x.id !== id);
      }
      for (const t of p.tracks) {
        // a reaction's own sound goes with it; a reaction whose sound was deleted no longer points at it
        t.items = t.items.filter((x) => !(x.pair_of && !M.findItem(p, x.pair_of)));
        for (const x of t.items) if (x.pair && !M.findItem(p, x.pair)) delete x.pair;
      }
    });
    if (f.item.type === 'reaction') events.push({ type: 'reaction_remove', reaction: f.item.reaction, place: f.item.place, placed_by: f.item.slot?.picked_by || 'owner', slot: { when: f.item.slot?.when || [], moment: f.item.slot?.moment || '' } });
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
          const s0 = item.start;
          M.trimEdge(item, edge, delta);
          const pr = item.pair ? M.findItem(p, item.pair)?.item : null; // a reaction's paired sound starts with it
          if (pr) pr.start = Math.max(0, pr.start + item.start - s0);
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

  /** Where a sound really starts: an effect's attack lands on the moment it is placed at; music skips a quiet fade-in. */
  leadOf(s) {
    return s.lead && s.lead < s.seconds - 0.1 ? s.lead : 0;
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

  // ---- reactions ----
  /** A new timeline item for reaction r. Its own sound follows the owner's setting for it (keep, mute, either). */
  reactionItem(r, { start = 0, place = 'over', dur, slot, box } = {}) {
    const clip = r.kind === 'clip';
    const hasAudio = clip && r.has_sound !== 'mute';
    const sound = clip && hasAudio && (r.audio === 'keep' || (r.audio === 'either' && r.has_sound === 'sound'));
    // over the picture a see-through clip starts where something shows (some start empty)
    const lead = clip && place === 'over' && r.alpha ? r.lead || 0 : 0;
    // full-screen cutaways are short
    const length = dur ?? (clip ? Math.min((r.seconds || 2) - lead, place === 'after' ? 1.5 : 3.5) : place === 'after' ? 0.8 : 1.5);
    const it = {
      id: M.newId('r'),
      type: 'reaction',
      reaction: r.id,
      kind: r.kind,
      src: r.src,
      ...(r.alpha ? { alpha: r.alpha } : {}),
      still: r.still,
      mw: r.width || 1920,
      mh: r.height || 1080,
      ...(clip ? { media_dur: r.seconds, media_has_audio: hasAudio } : {}),
      start,
      in: lead,
      dur: Math.round(length * 1000) / 1000,
      place,
      sound,
      gain_db: this.learned?.reactions?.levels?.median_db ?? -3,
      slot: slot || { when: r.when, moment: '', alts: [], picked_by: 'owner' },
    };
    if (place === 'over') it.box = box || this.overBox(r);
    return it;
  }

  /** Where a reaction goes over the picture by default: the layout's corner; a green-screen cut-out a bit bigger. */
  overBox(r, corner) {
    const b = M.defaultBox(assets.layout, r.width || 1920, r.height || 1080, corner, this.state.project);
    if (!r.alpha) return b;
    const w = Math.round(b.w * 1.25);
    return M.refitBox({ ...b, w, x: b.x - (corner || assets.layout.reaction_over?.corner || 'top-right').endsWith('right') * (w - b.w) }, r.width, r.height);
  }

  /** Add the best matching sound effect for a silent reaction, starting with it, and link the two. */
  attachPairSound(p, it) {
    const r = this.reaction(it.reaction);
    const s = pickPairSound({ sounds: this.sounds, when: it.slot?.when || r?.when || [], reactionWhen: r?.when || [], learned: this.learned });
    if (!s) return null;
    const cut = this.cuts[s.file];
    const sfx = p.tracks.find((t) => t.type === 'audio' && t.role === 'sfx');
    const item = {
      id: M.newId('a'),
      type: 'audio',
      sound: s.file,
      src: `sfx:${s.file}`,
      srcDur: s.seconds,
      start: it.start,
      in: cut ? cut.in : this.leadOf(s),
      out: cut ? cut.out : s.seconds,
      ...(cut ? { max_out: cut.out } : {}),
      gain_db: this.learned?.sounds?.[s.file]?.level_db ?? -6,
      pair_of: it.id,
      slot: { when: it.slot?.when || r?.when || [], moment: `The sound for ${r?.name || 'a reaction'}`, alts: [], picked_by: 'claude' },
    };
    sfx.items.push(item);
    it.pair = item.id;
    return item;
  }

  dropPairSound(p, it) {
    if (!it.pair) return;
    for (const t of p.tracks) t.items = t.items.filter((x) => x.id !== it.pair);
    delete it.pair;
  }

  addReaction(rid, place) {
    const r = this.reaction(rid);
    if (!r) return;
    let newId = null;
    this.edit(
      'Add reaction',
      (p) => {
        const t = this.time();
        if (place === 'after') {
          const host = M.videoItemAt(p, t) || M.videoTrack(p).items.at(-1);
          // full screen it gets the after rule's length and plays from its first frame; switchPlace puts it after the host
          const full = this.reactionItem(r, { place: 'after' });
          const it = this.reactionItem(r, { place: 'over', start: host ? M.end(host) - 0.01 : 0, dur: full.dur });
          it.in = full.in;
          M.overlayTrack(p).items.push(it);
          M.switchPlace(p, it.id, 'after', { linked: this.state.linked });
          if (!it.sound) this.attachPairSound(p, it);
          newId = it.id;
        } else {
          const it = this.reactionItem(r, { place: 'over', start: t });
          M.overlayTrack(p).items.push(it);
          if (!it.sound) this.attachPairSound(p, it);
          newId = it.id;
        }
      },
      () => [{ type: 'reaction_add', reaction: rid, place, at: Math.round(this.time() * 10) / 10, slot: { when: r.when } }],
    );
    this.select(newId);
  }

  /** Swap a reaction: same time, place and size. A silent newcomer gets (or keeps) a matching sound. */
  swapReactionInto(p, it, rid) {
    const r = this.reaction(rid);
    const fresh = this.reactionItem(r, { start: it.start, place: it.place, dur: it.dur, slot: it.slot });
    const keep = { id: it.id, start: it.start, dur: it.dur, place: it.place, slot: it.slot, pair: it.pair, gain_db: it.gain_db };
    for (const k of Object.keys(it)) delete it[k];
    Object.assign(it, fresh, keep); // the caller refits the old box to the new picture's shape
    return r;
  }

  replaceReaction(id, rid, meta = {}) {
    this.endTry();
    const before = M.findItem(this.state.project, id)?.item;
    if (!before) return;
    this.edit(
      'Swap reaction',
      (p) => {
        const it = M.findItem(p, id).item;
        const oldBox = it.box;
        this.swapReactionInto(p, it, rid);
        if (it.place === 'over') it.box = oldBox ? M.refitBox(oldBox, it.mw, it.mh, { w: p.width, h: p.height }) : this.overBox(this.reaction(rid));
        it.slot = { ...(it.slot || {}), picked_by: 'owner' };
        // its own sound plays: no paired sound. Silent (a picture, or sound off): keep the paired sound, or pick one.
        if (it.sound) this.dropPairSound(p, it);
        else if (!it.pair) this.attachPairSound(p, it);
      },
      () => [{ type: 'reaction_replace', from: before.reaction, to: rid, place: before.place, to_tier: meta.tier, to_rank: meta.rank, slot: { when: before.slot?.when || [], moment: before.slot?.moment || '' } }],
    );
    this.toast(`Now using ${this.reaction(rid)?.name || rid}.`);
  }

  /** Play the reel around a reaction with another one in its place, then put the original back. */
  tryReaction(id, rid) {
    this.flushEdit();
    this.endTry();
    const before = this.state.project;
    const p = clone(before);
    const it = M.findItem(p, id).item;
    const oldBox = it.box;
    this.swapReactionInto(p, it, rid);
    if (it.place === 'over') it.box = oldBox ? M.refitBox(oldBox, it.mw, it.mh, { w: p.width, h: p.height }) : this.overBox(this.reaction(rid));
    if (it.sound) this.dropPairSound(p, it);
    else if (!it.pair) this.attachPairSound(p, it);
    this.trying = { before };
    this.setProject(p);
    this.preview.play(Math.max(0, it.start - 1.2), M.end(it) + 0.8, () => this.endTry());
  }

  setReactionPlace(id, place) {
    this.endTry(); // the reaction to switch and judge is the real one, not the one being tried
    const it = M.findItem(this.state.project, id)?.item;
    if (!it || it.place === place) return;
    const r = this.reaction(it.reaction);
    this.edit(
      place === 'after' ? 'Reaction after the clip' : 'Reaction over the clip',
      (p) => M.switchPlace(p, id, place, { linked: this.state.linked, box: r ? this.overBox(r) : undefined }),
      () => [{ type: 'reaction_place', reaction: it.reaction, from: it.place, to: place }],
    );
    this.seek(M.findItem(this.state.project, id).item.start + 0.05);
  }

  setReactionSound(id, on) {
    this.endTry(); // the reaction to switch and judge is the real one, not the one being tried
    const it = M.findItem(this.state.project, id)?.item;
    if (!it || !!it.sound === on) return;
    this.edit(
      on ? 'Reaction sound on' : 'Reaction sound off',
      (p) => {
        const x = M.findItem(p, id).item;
        x.sound = on && !!x.media_has_audio;
        if (x.sound) this.dropPairSound(p, x);
        else if (!x.pair) this.attachPairSound(p, x); // a silent reaction gets a matching sound; delete it to keep silence
      },
      () => [{ type: 'reaction_sound', reaction: it.reaction, on }],
    );
  }

  pairSound(id) {
    this.edit('Add a sound to the reaction', (p) => {
      const x = M.findItem(p, id).item;
      if (!x.pair && !this.attachPairSound(p, x)) this.toast('No sound in your library fits this moment by its tags.');
    });
  }

  reactionToCorner(id, corner) {
    this.edit('Move reaction', (p) => {
      const x = M.findItem(p, id).item;
      const r = this.reaction(x.reaction);
      const b = r ? this.overBox(r, corner) : M.defaultBox(assets.layout, x.mw, x.mh, corner, p);
      x.box = { ...b, w: x.box?.w || b.w, h: Math.round(((x.box?.w || b.w) * x.mh) / x.mw) };
      const fresh = M.defaultBox(assets.layout, x.mw, x.mh, corner, p);
      // keep the size, move to the corner
      x.box.x = corner.endsWith('left') ? fresh.x : p.width - (p.width - fresh.x - fresh.w) - x.box.w;
      x.box.y = corner.startsWith('top') ? fresh.y : fresh.y + fresh.h - x.box.h;
    }, () => [{ type: 'reaction_box', reaction: M.findItem(this.state.project, id)?.item.reaction, corner }]);
  }

  // ---- arrows ----
  addArrow() {
    const id = M.newId('g');
    const t = this.time();
    const v = M.videoItemAt(this.state.project, t);
    const len = assets.layout.arrow?.default_dur || 1.2; // a pointer shows briefly, then gets out of the way
    const until = v ? Math.min(M.end(v), t + len) : t + len;
    const area = M.clipArea(assets.layout, this.state.project);
    this.edit('Add arrow', (p) => M.graphicsTrack(p).items.push({ id, type: 'arrow', start: t, dur: Math.max(0.5, until - t), size: 1, keys: [{ t: 0, x: 540, y: Math.max(700, area.y + 240), angle: 135 }] }), () => [{ type: 'arrow_add', at: Math.round(t * 10) / 10 }]);
    this.select(id);
    this.toast('Drag the round handle onto the person. Then press Follow this person.');
  }

  clearArrowKeys(id) {
    this.edit('Keep the arrow still', (p) => {
      const it = M.findItem(p, id).item;
      const at = M.arrowAt(it, Math.max(it.start, Math.min(M.end(it), this.time())));
      it.keys = [{ t: 0, x: Math.round(at.x), y: Math.round(at.y), angle: Math.round(at.angle) }];
    });
  }

  /** Ask the server to follow the person under the arrow's tip through the clip, from the arrow's first moment. */
  async trackArrow(id) {
    this.flushEdit();
    await this.saveNow();
    this.toast('Following the person. This takes a few seconds.');
    try {
      const r = await api('POST', `/api/projects/${this.id}/track`, { arrow: id, from: this.time() });
      this.edit('Follow the person', (p) => {
        const it = M.findItem(p, id)?.item;
        if (it) it.keys = r.keys;
      }, () => [{ type: 'arrow_track', keys: r.keys.length }]);
      this.toast(r.lost ? `Followed until ${r.lost.toFixed(1)} s, then lost the person. Drag the tip there to correct it.` : `Done: ${r.keys.length} positions. Drag the tip at any moment to correct it.`);
    } catch (err) {
      this.toast(`Could not follow: ${err.message}`);
    }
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
    $('#add-arrow').onclick = () => this.addArrow();
    $('#export').onclick = () => this.export();
    $('#review').onclick = () => this.showReview();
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

  /** Measured checks of the latest export: gaps, silence, loudness, other creators' marks, text under YouTube's buttons. */
  async checkVideo(box, btn) {
    btn.disabled = true;
    box.textContent = 'Checking. This takes a little while.';
    try {
      const r = await api('POST', '/api/qc/check', { project: this.id });
      const list = (title, items, cls) => (items?.length ? `<h3 style="margin-top:10px">${title}</h3><ul class="${cls}">${items.map((x) => `<li>${String(x.message || x).replace(/</g, '&lt;')}</li>`).join('')}</ul>` : '');
      box.innerHTML = `<p><b>${r.hard_fails?.length ? 'Fix before posting' : 'No problems found'}</b>${r.measures?.lufs != null ? ` <span class="muted">Loudness ${r.measures.lufs.toFixed(1)} LUFS, ${r.measures.seconds?.toFixed?.(1) ?? ''} s</span>` : ''}</p>${list('Must fix', r.hard_fails, 'bad')}${list('Worth a look', r.warnings, '')}${list('For information', r.info, 'muted')}`;
    } catch (err) {
      box.textContent = err.message.includes('Not found') ? 'The checks are not installed yet.' : `Could not check: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  /** Claude's retention review of the last export, from projects/<id>/review/review.json. */
  async showReview() {
    const modal = $('#modal');
    modal.hidden = false;
    const close = '<button class="btn" id="x-close">Close</button>';
    modal.innerHTML = '<div class="card modal-box wide"><h2>Review</h2><p class="muted">Loading.</p></div>';
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    try {
      const { review: r, sheets } = await api('GET', `/api/projects/${this.id}/review`);
      if (!r) {
        modal.innerHTML = `<div class="card modal-box"><h2>No review yet</h2><p class="muted">Export the reel, then ask Claude in the chat: <b>Review ${esc(this.id)}</b>. Claude looks at the frames and the measured checks and writes its verdict here.</p>${close}</div>`;
      } else {
        const rows = (r.scores || []).map((x) => `<tr><td>${esc(x.name || x.id)}</td><td><b>${esc(x.score)}</b>/10</td><td class="muted">${esc(x.evidence)}${x.fix ? `<br><span style="color:var(--warn)">Fix: ${esc(x.fix)}</span>` : ''}</td></tr>`).join('');
        const fixes = (r.top_fixes || []).filter(Boolean).map((f) => `<li>${esc(f)}</li>`).join('');
        const fails = (r.hard_checks || []).filter((h) => !h.pass).map((h) => `<li>${esc(h.id)}: ${esc(h.evidence)}</li>`).join('');
        const p = r.predicted || {};
        modal.innerHTML = `<div class="card modal-box wide">
          <h2>${esc(r.verdict)} <span class="muted small">score ${esc(r.total)} of 100, reviewed ${esc((r.reviewed_at || '').slice(0, 10))}</span></h2>
          <p>${esc(r.summary || '')}</p>
          ${fails ? `<h3>Must fix</h3><ul>${fails}</ul>` : ''}
          ${fixes ? `<h3>Top fixes</h3><ol>${fixes}</ol>` : ''}
          <p class="small"><b>Likely swiped away in the first 2 seconds:</b> ${r.swipe_test?.likely_swiped ? 'yes' : 'no'}${r.swipe_test?.reasons?.length ? ` (${esc(r.swipe_test.reasons.join('; '))})` : ''}<br>
          <b>Expected:</b> stayed to watch ${esc(p.stayed_to_watch || 'not estimated')}, average viewed ${esc(p.avg_viewed || 'not estimated')}<br>
          <b>Original enough:</b> ${esc(r.originality_verdict || 'not judged')}</p>
          <table class="small rev"><tbody>${rows}</tbody></table>
          <div class="row wrap" style="margin-top:10px">${sheets.map((s) => `<a href="/file?p=${encodeURIComponent(s)}" target="_blank" class="btn small">${esc(s.split('/').pop().replace('.jpg', '').replace(/_/g, ' '))}</a>`).join('')}</div>
          <div class="row" style="margin-top:12px">${close}</div></div>`;
      }
    } catch (err) {
      modal.innerHTML = `<div class="card modal-box"><h2>Review</h2><p class="muted">${esc(err.message)}</p>${close}</div>`;
    }
    modal.querySelector('#x-close').onclick = () => (modal.hidden = true);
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
          modal.innerHTML = `<div class="card modal-box"><h2>Exported</h2><p class="muted small" id="x-name"></p><video controls src="/api/exports/${job}/video"></video><div class="row" style="margin-top:12px"><button class="btn primary" id="x-reveal">Show in Finder</button><button class="btn" id="x-check">Check it</button><button class="btn" id="x-close">Close</button></div><div id="x-report" class="small"></div></div>`;
          modal.querySelector('#x-name').textContent = s.name;
          modal.querySelector('#x-reveal').onclick = () => api('POST', `/api/exports/${job}/reveal`);
          modal.querySelector('#x-close').onclick = () => (modal.hidden = true);
          modal.querySelector('#x-check').onclick = () => this.checkVideo(modal.querySelector('#x-report'), modal.querySelector('#x-check'));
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
