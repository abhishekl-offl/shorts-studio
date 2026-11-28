// The right-hand panel: settings for the selected item and, for sounds, the list of sounds to swap in.
// With nothing selected it shows the whole sound library, to add a sound at the playhead.
import { dur, editVideo, end, findItem, fitMusic, retimeCaption } from './model.js';
import { TEXT_STYLES } from './overlays.js';
import { rankAlternatives } from './rank.js';
import { drawWave } from './timeline.js';

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
};
const sec = (v) => `${v.toFixed(2)} s`;
const TIER_TITLE = { next: 'Next best', fits: 'Also fits this moment', other: 'Other sounds', untagged: 'Not tagged by you yet' };

export class Inspector {
  /** root: settings of the selected item. listRoot: the sound list beside it (swap list or whole library). */
  constructor(root, listRoot, app) {
    this.root = root;
    this.listRoot = listRoot;
    this.app = app;
    this.filter = '';
    this.libKind = 'sfx';
    this.shownFor = null;
  }

  /** Rebuild the panel. Skipped while the user is typing in it, so the cursor is not lost. */
  render(force = false) {
    const { project, selected } = this.app.state;
    if (!project) return;
    const active = document.activeElement;
    if (!force && (this.root.contains(active) || this.listRoot.contains(active)) && ['INPUT', 'TEXTAREA'].includes(active.tagName) && this.shownFor === selected) return;
    this.shownFor = selected;
    const found = selected ? findItem(project, selected) : null;
    this.root.innerHTML = '';
    this.listRoot.innerHTML = '';
    this.listRoot.append(found?.item.type === 'audio' && found.item.sound ? this.alternatives(found.item, found.track) : this.library());
    if (!found) {
      this.root.append(
        h('div', { class: 'insp-head' }, h('h2', {}, 'Nothing selected')),
        h('p', { class: 'muted' }, 'Click a clip, a text or a sound on the timeline to change it. Drag its edges to make it shorter or longer. Drag it to move it.'),
        h('p', { class: 'muted small' }, 'Space plays. Left and right arrows step one frame. [ and ] cut the selected item at the playhead. Cmd Z undoes.'),
      );
      return;
    }
    const { item, track } = found;
    const title = { clip: 'Clip', freeze: 'Hold (frozen frame)', card: 'Text screen', text: 'Text', audio: { voice: 'Voice line', music: 'Music', sfx: 'Sound effect' }[track.role] || 'Sound' }[item.type];
    this.root.append(h('div', { class: 'insp-head' }, h('h2', {}, title), h('span', { class: 'muted small', 'data-role': 'times' }, this.times(item))));
    if (item.type === 'clip') this.root.append(...this.clip(item));
    if (item.type === 'freeze') this.root.append(this.lengthField(item, 'Hold for'));
    if (item.type === 'card') this.root.append(this.textBox(item), this.lengthField(item, 'Show for'));
    if (item.type === 'text') this.root.append(this.textBox(item), ...this.textLook(item), this.lengthField(item, 'Show for'));
    if (item.type === 'audio') this.root.append(...this.audio(item, track));
    this.root.append(h('div', { class: 'row', style: 'margin-top:14px' }, h('button', { class: 'btn danger small', onclick: () => this.app.remove(item.id) }, 'Delete')));
  }

  times(item) {
    return `${sec(item.start)} to ${sec(end(item))}  (${sec(dur(item))})`;
  }

  /** After an edit made in one of the panel's own boxes: bring the times line up to date without rebuilding. */
  refreshHead() {
    const found = this.shownFor ? findItem(this.app.state.project, this.shownFor) : null;
    const line = this.root.querySelector('[data-role="times"]');
    if (found && line) line.textContent = this.times(found.item);
  }

  // ---- fields ----
  /** A number box that edits live and makes one undo step per change. */
  number(label, value, { step = 0.05, min, max, unit = 's', apply, judge }) {
    const input = h('input', { class: 'input', type: 'number', step, min, max, value: Number(value.toFixed(3)) });
    let editing = false;
    input.addEventListener('input', () => {
      const v = Number(input.value);
      if (input.value.trim() === '' || Number.isNaN(v)) return; // an emptied box is being retyped, not set to 0
      if (!editing) {
        this.app.beginEdit(label, judge);
        editing = true;
      }
      this.app.draft((p) => apply(p, v));
    });
    input.addEventListener('change', () => {
      if (!editing) return;
      editing = false;
      this.app.commit(label, judge, { keepPanel: true });
    });
    return h('label', { class: 'field' }, h('span', {}, `${label} (${unit})`), input);
  }

  lengthField(item, label) {
    return this.number(label, item.dur, {
      min: 0.1,
      step: 0.1,
      apply: (p, v) => {
        const f = findItem(p, item.id);
        if (f.track.type === 'video') editVideo(p, this.app.state.linked, () => (f.item.dur = Math.max(0.1, v)));
        else f.item.dur = Math.max(0.1, v);
      },
      judge: (before, after) => [{ type: 'length', kind: item.type, before: findItem(before, item.id).item.dur, after: findItem(after, item.id).item.dur }],
    });
  }

  textBox(item, { get = (it) => it.text, set = (it, v) => (it.text = v), label = 'Words on screen' } = {}) {
    const ta = h('textarea', { class: 'input', rows: 3, 'data-role': 'text' });
    ta.value = get(item) || '';
    let editing = false;
    const judge = (before, after) => {
      const b = get(findItem(before, item.id).item) || '';
      const a = get(findItem(after, item.id).item) || '';
      return a === b ? [] : [{ type: 'text', before: b, after: a, style: item.style || item.type }];
    };
    ta.addEventListener('input', () => {
      if (!editing) {
        this.app.beginEdit('Edit text', judge);
        editing = true;
      }
      this.app.draft((p) => set(findItem(p, item.id).item, ta.value));
    });
    ta.addEventListener('change', () => {
      if (!editing) return;
      editing = false;
      this.app.commit('Edit text', judge, { keepPanel: true });
    });
    return h('label', { class: 'field' }, h('span', {}, label), ta);
  }

  textLook(item) {
    const style = h(
      'select',
      { class: 'input', onchange: (e) => this.app.edit('Text style', (p) => (findItem(p, item.id).item.style = e.target.value)) },
      Object.entries(TEXT_STYLES)
        .filter(([k]) => k !== 'card')
        .map(([k, s]) => h('option', { value: k, selected: (item.style || 'label') === k }, s.name)),
    );
    const base = TEXT_STYLES[item.style] || TEXT_STYLES.label;
    return [
      h('label', { class: 'field' }, h('span', {}, 'Look'), style),
      h(
        'div',
        { class: 'row' },
        this.number('Size', item.size ?? base.size, { step: 2, min: 16, max: 400, unit: '16 small, 400 huge', apply: (p, v) => (findItem(p, item.id).item.size = v) }),
        this.number('Height on screen', item.y ?? base.y, { step: 10, min: 0, max: 1920, unit: '0 top, 1920 bottom', apply: (p, v) => (findItem(p, item.id).item.y = v) }),
      ),
    ];
  }

  volume(item, role) {
    const db = item.gain_db ?? 0;
    const readout = h('span', { class: 'badge' }, `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`);
    const judge = (before, after) => [{ type: 'gain', role, sound: item.sound || null, src: item.sound ? undefined : item.src, from_db: findItem(before, item.id).item.gain_db ?? 0, to_db: findItem(after, item.id).item.gain_db ?? 0 }];
    const now = () => findItem(this.app.state.project, item.id)?.item.gain_db ?? 0; // the level right now
    const set = (v, label = 'Volume') => this.app.edit(label, (p) => (findItem(p, item.id).item.gain_db = Math.max(-40, Math.min(12, Math.round(v * 10) / 10))), judge);
    const slider = h('input', { type: 'range', min: -40, max: 12, step: 0.5, value: db, class: 'slider' });
    let editing = false;
    slider.addEventListener('input', () => {
      if (!editing) {
        this.app.beginEdit('Volume', judge);
        editing = true;
      }
      this.app.draft((p) => (findItem(p, item.id).item.gain_db = Number(slider.value)));
      readout.textContent = `${Number(slider.value) > 0 ? '+' : ''}${Number(slider.value).toFixed(1)} dB`;
    });
    slider.addEventListener('change', () => {
      editing = false;
      this.app.commit('Volume', judge, { keepPanel: true });
    });
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'small muted' }, 'Loudness'),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn small', onclick: () => set(now() - 2, 'Quieter') }, 'Quieter'),
        slider,
        h('button', { class: 'btn small', onclick: () => set(now() + 2, 'Louder') }, 'Louder'),
        readout,
        h('button', { class: `btn small${item.muted ? ' on' : ''}`, onclick: () => this.app.edit('Mute', (p) => { const it = findItem(p, item.id).item; it.muted = !it.muted; }) }, item.muted ? 'Muted' : 'Mute'),
      ),
    );
  }

  clip(item) {
    const info = this.app.state.srcInfo[item.src] || {};
    const trimTo = (edge) => this.app.trimToPlayhead(item.id, edge);
    const { width, height } = this.app.state.project;
    const shapeDiffers = info.width && Math.abs(info.width / info.height - width / height) > 0.03;
    const whole = item.fit === 'contain';
    const setFit = (fit) => this.app.edit('Framing', (p) => (findItem(p, item.id).item.fit = fit));
    return [
      h('div', { class: 'muted small', style: 'margin-bottom:8px' }, `${item.label || ''} uses ${sec(item.in)} to ${sec(item.out)} of a ${sec(info.duration || 0)} clip`),
      h(
        'div',
        { class: 'row', style: 'margin-bottom:10px' },
        h('button', { class: 'btn small', onclick: () => trimTo('l'), title: 'Shortcut: [' }, 'Start here (at playhead)'),
        h('button', { class: 'btn small', onclick: () => trimTo('r'), title: 'Shortcut: ]' }, 'End here (at playhead)'),
      ),
      shapeDiffers && !item.view
        ? h(
            'div',
            { class: 'field' },
            h('span', { class: 'small muted' }, 'This clip is not the shape of a Short'),
            h(
              'div',
              { class: 'row' },
              h('button', { class: `btn small${whole ? '' : ' on'}`, onclick: () => setFit('cover') }, 'Fill the frame (crops the sides)'),
              h('button', { class: `btn small${whole ? ' on' : ''}`, onclick: () => setFit('contain') }, 'Show the whole picture'),
            ),
          )
        : null,
      info.hasAudio ? this.volume(item, 'clip') : h('div', { class: 'muted small' }, 'This clip has no sound of its own.'),
      info.hasAudio && findItem(this.app.state.project, item.id).track.muted ? h('div', { class: 'muted small' }, 'The clips\' own sound is switched off for this reel. Turn it on with the button on the Video row.') : null,
    ];
  }

  audio(item, track) {
    const out = [];
    const sound = item.sound ? this.app.sound(item.sound) : null;
    if (sound) {
      out.push(
        h('div', { style: 'margin-bottom:8px' }, h('b', {}, sound.name), ' ', h('span', { class: 'badge score' }, `score ${sound.score}`)),
        h('div', { class: 'muted small', style: 'margin-bottom:8px' }, sound.when.length ? `For: ${sound.when.join(', ')}` : 'Not tagged by you yet'),
      );
      if (item.slot?.moment) out.push(h('div', { class: 'small', style: 'margin-bottom:8px' }, h('span', { class: 'muted' }, 'Placed for: '), item.slot.moment));
    }
    if (item.caption) {
      out.push(
        this.textBox(item, {
          label: 'Words written on the diary page',
          get: (it) => it.caption.words.map((w) => w.w).join(' '),
          set: (it, v) => (it.caption = retimeCaption(it.caption, v, [it.in, it.out])),
        }),
      );
    }
    out.push(this.volume(item, track.role));
    out.push(this.cutEditor(item, track, sound));
    out.push(
      h(
        'div',
        { class: 'row' },
        this.number('Fade in', item.fade_in || 0, { step: 0.05, min: 0, max: 10, apply: (p, v) => (findItem(p, item.id).item.fade_in = Math.max(0, v)) }),
        this.number('Fade out', item.fade_out || 0, { step: 0.05, min: 0, max: 10, apply: (p, v) => (findItem(p, item.id).item.fade_out = Math.max(0, v)) }),
      ),
    );
    return out;
  }

  /** The whole sound as a waveform with the used part marked. Drag the two edges to choose the part. */
  cutEditor(item, track, sound) {
    const total = item.srcDur || this.app.state.srcInfo[item.src]?.duration || item.out;
    const W = 320;
    const canvas = h('canvas', { width: W, height: 54, class: 'cut-wave' });
    const region = h('div', { class: 'cut-region' }, h('b', { class: 'c-l' }), h('b', { class: 'c-r' }));
    const box = h('div', { class: 'cut-box', style: `width:${W}px` }, canvas, region);
    const place = (it) => {
      region.style.left = `${(it.in / total) * W}px`;
      region.style.width = `${Math.max(2, ((it.out - it.in) / total) * W)}px`;
    };
    place(item);
    const peaks = this.app.peaks(item.src, () => this.render(true));
    if (peaks) drawWave(canvas, peaks, 0, total, 'rgba(255,255,255,0.45)');

    let drag = null;
    box.addEventListener('pointerdown', (e) => {
      const edge = e.target.classList.contains('c-l') ? 'l' : e.target.classList.contains('c-r') ? 'r' : null;
      if (!edge) return;
      box.setPointerCapture(e.pointerId);
      drag = { edge, x0: e.clientX, in0: item.in, out0: item.out };
      this.app.beginEdit('Cut sound');
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dt = ((e.clientX - drag.x0) / W) * total;
      this.app.draft((p) => {
        const it = findItem(p, item.id).item;
        // here the sound stays where it is on the timeline: only the part of the file that plays changes
        if (drag.edge === 'l') {
          // music that runs to the end of the video keeps doing so: moving its start picks a later part of the track
          it.in = Math.max(0, Math.min((it.fit_video ? it.max_out || total : it.out) - 0.03, drag.in0 + dt));
          if (it.fit_video) fitMusic(p);
        } else it.out = Math.max(it.in + 0.03, Math.min(total, drag.out0 + dt));
        if (it.fit_video && drag.edge === 'r') it.fit_video = false;
        place(it);
      });
    });
    const finish = () => {
      if (!drag) return;
      drag = null;
      this.app.commit('Cut sound', (before, after) => {
        const a = findItem(after, item.id).item;
        return [{ type: 'cut', role: track.role, sound: a.sound || null, src: a.sound ? undefined : a.src, in: a.in, out: a.out }];
      });
    };
    box.addEventListener('pointerup', finish);
    box.addEventListener('pointercancel', finish);

    const saved = item.sound ? this.app.cuts[item.sound] : null;
    const isSaved = saved && Math.abs(saved.in - item.in) < 0.002 && (item.fit_video || Math.abs(saved.out - item.out) < 0.002);
    const rows = [
      h('span', { class: 'small muted' }, `Part of the sound that plays: ${sec(item.in)} to ${sec(item.out)} of ${sec(total)}`),
      box,
      h(
        'div',
        { class: 'row wrap' },
        h('button', { class: 'btn small', onclick: () => { const it = findItem(this.app.state.project, item.id)?.item || item; this.app.preview.audition(it.src, { from: it.in, to: it.out, gainDb: it.gain_db ?? 0 }); } }, 'Play this part'),
        item.in > 0.001 || (!item.fit_video && item.out < total - 0.001) ? h('button', { class: 'btn small', onclick: () => this.app.useWholeSound(item.id) }, 'Use whole sound') : null,
      ),
    ];
    if (item.sound) {
      rows.push(
        h(
          'label',
          { class: 'remember' },
          h('input', { type: 'checkbox', checked: isSaved, onchange: (e) => this.app.rememberCut(item.id, e.target.checked) }),
          h('span', {}, 'Always use this cut for this sound'),
        ),
        saved && !isSaved ? h('div', { class: 'small muted' }, `Saved cut for this sound: ${sec(saved.in)} to ${sec(saved.out)}. `, h('a', { href: '#', onclick: (e) => (e.preventDefault(), this.app.applySavedCut(item.id)) }, 'Use it')) : null,
      );
    }
    return h('div', { class: 'field cut' }, rows);
  }

  // ---- sound lists ----
  soundRow(s, { action, onAction, why, tryInContext }) {
    const cut = this.app.cuts[s.file];
    return h(
      'div',
      { class: 'snd', title: [s.what, s.place].filter(Boolean).join('\n') },
      h('button', { class: 'btn small', title: 'Hear it on its own. Click again to stop', onclick: () => this.app.preview.audition(`sfx:${s.file}`, cut ? { from: cut.in, to: cut.out } : {}) }, '▶'),
      tryInContext ? h('button', { class: 'btn small', title: 'Hear it in the reel, in place of the current sound', onclick: tryInContext }, 'Try') : null,
      h(
        'div',
        { class: 'snd-main' },
        h('div', {}, h('b', {}, s.name), ' ', h('span', { class: 'badge score' }, s.score), ' ', h('span', { class: 'muted small' }, `${s.seconds.toFixed(1)} s${cut ? ', cut saved' : ''}`)),
        h('div', { class: 'muted small' }, why || s.when.join(', ') || 'no tags'),
      ),
      h('button', { class: 'btn small primary', onclick: onAction }, action),
    );
  }

  search(onChange) {
    const input = h('input', { class: 'input', placeholder: 'Search sounds', value: this.filter });
    input.addEventListener('input', () => {
      this.filter = input.value;
      onChange();
    });
    return input;
  }

  matches(s) {
    const q = this.filter.trim().toLowerCase();
    return !q || `${s.name} ${s.file} ${s.when.join(' ')} ${s.what}`.toLowerCase().includes(q);
  }

  alternatives(item, track) {
    const kind = track.role === 'music' ? 'music' : 'sfx';
    const current = this.app.sound(item.sound);
    const slot = item.slot?.when?.length || item.slot?.alts?.length ? item.slot : { when: current?.when || [], alts: [] };
    const ranked = rankAlternatives({ sounds: this.app.sounds, kind, slot, current: item.sound, learned: this.app.learned });
    const list = h('div', { class: 'snd-list' });
    const fill = () => {
      list.innerHTML = '';
      let tier = null;
      ranked.forEach((r, rank) => {
        const s = this.app.sound(r.file);
        if (!this.matches(s)) return;
        if (r.tier !== tier) {
          tier = r.tier;
          list.append(h('h3', {}, TIER_TITLE[tier]));
        }
        list.append(
          this.soundRow(s, {
            action: 'Use',
            why: r.why,
            onAction: () => this.app.replaceSound(item.id, r.file, { tier: r.tier, rank }),
            tryInContext: () => this.app.tryInContext(item.id, r.file),
          }),
        );
      });
    };
    fill();
    return h('div', { class: 'alts' }, h('h2', {}, 'Swap this sound'), h('div', { class: 'muted small', style: 'margin:2px 0 8px' }, 'Best matches first. ▶ plays a sound alone, Try plays it in the reel.'), this.search(fill), list);
  }

  library() {
    const list = h('div', { class: 'snd-list' });
    const fill = () => {
      list.innerHTML = '';
      const sounds = this.app.sounds.filter((s) => s.kind === this.libKind && this.matches(s)).sort((a, b) => (b.when.length > 0) - (a.when.length > 0) || b.score - a.score);
      let untagged = false;
      for (const s of sounds) {
        if (!s.when.length && !untagged) {
          untagged = true;
          list.append(h('h3', {}, TIER_TITLE.untagged));
        }
        list.append(this.soundRow(s, { action: 'Add', onAction: () => this.app.addSound(s.file) }));
      }
    };
    const tab = (kind, label) =>
      h(
        'button',
        {
          class: `btn small${this.libKind === kind ? ' on' : ''}`,
          onclick: () => {
            this.libKind = kind;
            this.render(true);
          },
        },
        label,
      );
    fill();
    return h(
      'div',
      { class: 'alts' },
      h('h2', {}, 'Sound library'),
      h('div', { class: 'muted small', style: 'margin:2px 0 8px' }, `${this.libKind === 'music' ? 'Add music under the whole reel, from the start.' : 'Add a sound at the playhead.'} Click a sound on the timeline to see what could replace it.`),
      h('div', { class: 'row', style: 'margin-bottom:8px' }, tab('sfx', 'Sound effects'), tab('music', 'Music')),
      this.search(fill),
      list,
    );
  }
}

