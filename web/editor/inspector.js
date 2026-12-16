// The right-hand panel: settings for the selected item and, for sounds, the list of sounds to swap in.
// With nothing selected it shows the whole sound library, to add a sound at the playhead.
import { LIST_NUMBERS, clipArea, dur, editVideo, end, findItem, fitMode, fitMusic, layoutFor, retimeCaption } from './model.js';
import { TEXT_STYLES, assets } from './overlays.js';
import { rankReactionSwaps, rankSoundSwaps } from './rank.js';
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
const TIER_TITLE = { next: 'Next best', fits: 'Closest matches', other: 'Other sounds', untagged: 'Not tagged by you yet' };
const RX_TIER_TITLE = { next: 'Next best', fits: 'Closest matches', other: 'Other reactions' };
// "Matches: Crash · also Impact" on a row that matches by its tags (rank.js rankSwaps), so the order explains itself
const matchNote = (hits, tags) => {
  if (!hits?.length) return '';
  const rest = (tags || []).filter((t) => !hits.includes(t));
  return `Matches: ${hits.join(', ')}${rest.length ? ` · also ${rest.join(', ')}` : ''}`;
};
const SOUND_BADGE = { sound: 'Sound', quiet: 'Quiet sound', mute: 'No sound' };
const fileUrl = (src) => `/file?p=${encodeURIComponent(src)}`;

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
    this.listRoot.append(
      found?.item.type === 'audio' && found.item.sound ? this.alternatives(found.item, found.track) : found?.item.type === 'reaction' ? this.reactionAlternatives(found.item) : this.library(),
    );
    if (!found) {
      this.root.append(
        h('div', { class: 'insp-head' }, h('h2', {}, 'Nothing selected')),
        h('p', { class: 'muted' }, 'Click a clip, a text or a sound on the timeline to change it. Drag its edges to make it shorter or longer. Drag it to move it.'),
        h('p', { class: 'muted small' }, 'Space plays. Left and right arrows step one frame. [ and ] cut the selected item at the playhead. Cmd Z undoes.'),
        ...this.rankingSettings(),
      );
      return;
    }
    const { item, track } = found;
    const title = {
      clip: 'Clip',
      freeze: 'Hold (frozen frame)',
      card: 'Text screen',
      text: 'Text',
      arrow: 'Arrow',
      reaction: item.place === 'after' ? 'Reaction after the clip' : 'Reaction over the clip',
      audio: { voice: 'Voice line', music: 'Music', sfx: item.pair_of ? 'Sound for a reaction' : 'Sound effect' }[track.role] || 'Sound',
    }[item.type];
    this.root.append(h('div', { class: 'insp-head' }, h('h2', {}, title), h('span', { class: 'muted small', 'data-role': 'times' }, this.times(item))));
    if (item.type === 'clip') this.root.append(...this.clip(item));
    if (item.type === 'freeze') this.root.append(this.lengthField(item, 'Hold for'));
    if (item.type === 'card') this.root.append(this.textBox(item), this.lengthField(item, 'Show for'));
    if (item.type === 'text') this.root.append(this.textBox(item), ...this.textLook(item), this.lengthField(item, 'Show for'));
    if (item.type === 'audio') this.root.append(...this.audio(item, track));
    if (item.type === 'reaction') this.root.append(...this.reaction(item));
    if (item.type === 'arrow') this.root.append(...this.arrow(item));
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
    // a reaction is named by its id (its `sound` only says whether its own sound plays)
    const who = item.type === 'reaction' ? { reaction: item.reaction } : { sound: item.sound || null, src: item.sound ? undefined : item.src };
    const judge = (before, after) => [{ type: 'gain', role, ...who, from_db: findItem(before, item.id).item.gain_db ?? 0, to_db: findItem(after, item.id).item.gain_db ?? 0 }];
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
        // on a reaction, Mute is its Sound off switch: a matching sound from the library takes over, and it is recorded
        h('button', { class: `btn small${item.muted ? ' on' : ''}`, onclick: () => (item.type === 'reaction' ? this.app.setReactionSound(item.id, false) : this.app.edit('Mute', (p) => { const it = findItem(p, item.id).item; it.muted = !it.muted; })) }, item.muted ? 'Muted' : 'Mute'),
      ),
    );
  }

  rankLabel(item) {
    const input = h('input', { class: 'input', value: item.rank_label || '', placeholder: 'For example: Pancake flip' });
    let editing = false;
    input.addEventListener('input', () => {
      if (!editing) {
        this.app.beginEdit('Ranking label');
        editing = true;
      }
      this.app.draft((p) => (findItem(p, item.id).item.rank_label = input.value));
    });
    input.addEventListener('change', () => {
      editing = false;
      this.app.commit('Ranking label', null, { keepPanel: true });
    });
    return input;
  }

  /** The reel's ranking: a title and numbers worked out from the clip order. */
  rankingSettings() {
    const R = this.app.state.project.ranking;
    const set = (label, fn) => this.app.edit(label, (p) => fn(p));
    if (!R)
      return [
        h('h3', { style: 'margin-top:16px' }, 'Ranking'),
        h('p', { class: 'muted small' }, 'Number the clips (the list 1, 2, 3, 6, 4, filled from the bottom in the clip order) and show a title.'),
        // the format's look (a list in a ranking) and the usual list of numbers
        h('button', { class: 'btn small primary', onclick: () => set('Ranking on', (p) => (p.ranking = { title: p.name || '', style: layoutFor(assets.layout, p).rank_style || 'big', count: 'down', numbers: [...LIST_NUMBERS] })) }, 'Make this a ranking'),
      ];
    const title = h('textarea', { class: 'input', rows: 2, 'data-role': 'text' });
    title.value = R.title || '';
    let editing = false;
    title.addEventListener('input', () => {
      if (!editing) {
        this.app.beginEdit('Ranking title');
        editing = true;
      }
      this.app.draft((p) => (p.ranking.title = title.value));
    });
    title.addEventListener('change', () => {
      editing = false;
      this.app.commit('Ranking title', null, { keepPanel: true });
    });
    const opt = (key, value, label) => h('button', { class: `btn small${(R[key] || (key === 'style' ? 'big' : 'down')) === value ? ' on' : ''}`, onclick: () => set('Ranking style', (p) => (p.ranking[key] = value)) }, label);
    // the list 1, 2, 3, 6, 4 or a countdown; counting up or down only matters without the list
    const list = R.numbers?.length > 0;
    const numbers = (label, on, fn) => h('button', { class: `btn small${on ? ' on' : ''}`, onclick: () => set('Ranking numbers', fn) }, label);
    return [
      h('h3', { style: 'margin-top:16px' }, 'Ranking'),
      h('label', { class: 'field' }, h('span', {}, 'Title at the top'), title),
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'small muted' }, 'Numbers'),
        h(
          'div',
          { class: 'row wrap' },
          opt('style', 'big', 'One big number'),
          opt('style', 'list', 'List that fills in'),
          numbers('1 2 3 6 4', list, (p) => (p.ranking.numbers = [...LIST_NUMBERS])),
          numbers('Count down', !list && (R.count || 'down') === 'down', (p) => {
            delete p.ranking.numbers;
            p.ranking.count = 'down';
          }),
          !list && opt('count', 'up', 'Count up'),
        ),
      ),
      h('p', { class: 'muted small' }, 'Each clip is one entry. Click a clip to give it a label for the list.'),
      h('button', { class: 'btn small danger', onclick: () => set('Ranking off', (p) => delete p.ranking) }, 'Not a ranking'),
    ];
  }

  clip(item) {
    const info = this.app.state.srcInfo[item.src] || {};
    const trimTo = (edge) => this.app.trimToPlayhead(item.id, edge);
    const area = clipArea(assets.layout, this.app.state.project); // the clip fills this part of the frame
    const shapeDiffers = info.width && Math.abs(info.width / info.height - area.w / area.h) > 0.03;
    const whole = fitMode(item, info, area) === 'contain'; // what the picture shows now, set by hand or not
    const setFit = (fit) => this.app.edit('Framing', (p) => (findItem(p, item.id).item.fit = fit));
    const rank = this.app.state.project.ranking ? h('label', { class: 'field' }, h('span', {}, 'Label in the ranking list'), this.rankLabel(item)) : null;
    return [
      h('div', { class: 'muted small', style: 'margin-bottom:8px' }, `${item.label || ''} uses ${sec(item.in)} to ${sec(item.out)} of a ${sec(info.duration || 0)} clip`),
      rank,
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

  search(onChange, placeholder = 'Search sounds') {
    const input = h('input', { class: 'input', placeholder, value: this.filter });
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
    const current = this.app.sound(item.sound);
    // its own bucket: music swaps only with music, a sound effect only with sound effects
    const kind = current?.kind || (track.role === 'music' ? 'music' : 'sfx');
    const slot = item.slot?.when?.length || item.slot?.alts?.length ? item.slot : { when: current?.when || [], alts: [] };
    const ranked = rankSoundSwaps({ sounds: this.app.sounds, kind, slot, current: item.sound, learned: this.app.learned });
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
            why: r.why || matchNote(r.hits, s.when),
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
      if (this.libKind === 'reactions') return this.reactionLibrary(list);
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
      h('h2', {}, this.libKind === 'reactions' ? 'Reaction library' : 'Sound library'),
      h('div', { class: 'muted small', style: 'margin:2px 0 8px' }, this.libKind === 'reactions' ? 'Add a reaction at the playhead: over the clip, or full screen after it. Click one on the timeline to see what could replace it.' : `${this.libKind === 'music' ? 'Add music under the whole reel, from the start.' : 'Add a sound at the playhead.'} Click a sound on the timeline to see what could replace it.`),
      h('div', { class: 'row', style: 'margin-bottom:8px' }, tab('sfx', 'Sound effects'), tab('music', 'Music'), tab('reactions', 'Reactions')),
      this.search(fill, this.libKind === 'reactions' ? 'Search reactions' : 'Search sounds'),
      list,
    );
  }

  // ---- reactions ----
  /** One reaction as a row: its still, name, length, badges; buttons given by the caller. */
  reactionRow(r, { why, buttons }) {
    const badges = [
      r.kind === 'image' ? h('span', { class: 'badge' }, 'Picture') : h('span', { class: 'badge' }, SOUND_BADGE[r.has_sound] || 'Sound'),
      r.green ? h('span', { class: 'badge green' }, 'Green screen') : null,
      r.place !== 'both' ? h('span', { class: 'badge' }, r.place === 'over' ? 'Over only' : 'After only') : null,
      h('span', { class: 'badge score' }, r.score),
    ];
    return h(
      'div',
      { class: 'rxrow', title: [r.what, `For: ${r.when.join(', ')}`].join('\n') },
      h('img', { class: 'rxstill', src: fileUrl(r.still), loading: 'lazy', alt: '' }),
      h(
        'div',
        { class: 'snd-main' },
        h('div', {}, h('b', {}, r.name), ' ', h('span', { class: 'muted small' }, r.kind === 'image' ? 'picture' : `${(r.seconds || 0).toFixed(1)} s`)),
        h('div', { class: 'row wrap', style: 'gap:4px;margin:3px 0' }, badges),
        h('div', { class: 'muted small' }, why || r.when.join(', ')),
      ),
      h('div', { class: 'col', style: 'gap:4px' }, buttons),
    );
  }

  matchesReaction(r) {
    const q = this.filter.trim().toLowerCase();
    return !q || `${r.name} ${r.id} ${r.when.join(' ')} ${r.what}`.toLowerCase().includes(q);
  }

  /** The ranked replacements for a placed reaction (rank.js rankReactionSwaps). */
  reactionAlternatives(item) {
    const ranked = rankReactionSwaps({ reactions: this.app.reactions, slot: item.slot || { when: [] }, current: item.reaction, place: item.place, learned: this.app.learned });
    const list = h('div', { class: 'snd-list' });
    const fill = () => {
      list.innerHTML = '';
      let tier = null;
      ranked.forEach((x, rank) => {
        const r = this.app.reaction(x.id);
        if (!r || !this.matchesReaction(r)) return;
        if (x.tier !== tier) {
          tier = x.tier;
          list.append(h('h3', {}, RX_TIER_TITLE[tier]));
        }
        list.append(
          this.reactionRow(r, {
            why: x.why || matchNote(x.hits, r.when) || r.when.join(', '),
            buttons: [
              h('button', { class: 'btn small', title: 'See and hear it in the reel, in this place, then go back', onclick: () => this.app.tryReaction(item.id, r.id) }, 'Try'),
              h('button', { class: 'btn small primary', onclick: () => this.app.replaceReaction(item.id, r.id, { tier: x.tier, rank }) }, 'Use'),
            ],
          }),
        );
      });
    };
    fill();
    return h(
      'div',
      { class: 'alts' },
      h('h2', {}, 'Swap this reaction'),
      h('div', { class: 'muted small', style: 'margin:2px 0 8px' }, 'Best matches first. Try plays it in the reel, then goes back. Use keeps its time, place and size. A picture brings a sound with it.'),
      this.search(fill, 'Search reactions'),
      list,
    );
  }

  /** The reaction library, to add one at the playhead (on the Reactions tab of the library list). */
  reactionLibrary(list) {
    const items = this.app.reactions.filter((r) => this.matchesReaction(r)).sort((a, b) => b.score - a.score);
    for (const r of items) {
      list.append(
        this.reactionRow(r, {
          buttons: [
            r.place !== 'after' ? h('button', { class: 'btn small primary', onclick: () => this.app.addReaction(r.id, 'over') }, 'Add over') : null,
            r.place !== 'over' ? h('button', { class: 'btn small', onclick: () => this.app.addReaction(r.id, 'after') }, 'Add after') : null,
          ],
        }),
      );
    }
  }

  reaction(item) {
    const r = this.app.reaction(item.reaction) || { name: item.reaction, when: [], what: '', score: 0, place: 'both' };
    const out = [];
    out.push(
      h('div', { class: 'rxhead' }, h('img', { class: 'rxstill big', src: fileUrl(item.still), alt: '' }), h('div', {}, h('b', {}, r.name), ' ', h('span', { class: 'badge score' }, `score ${r.score}`), h('div', { class: 'muted small' }, r.what))),
    );
    if (item.slot?.moment) out.push(h('div', { class: 'small', style: 'margin:8px 0 2px' }, h('span', { class: 'muted' }, 'Chosen for: '), item.slot.moment));
    out.push(h('div', { class: 'muted small', style: 'margin-bottom:10px' }, `Its tags: ${r.when.join(', ')}`));
    // the two one-click switches
    const can = (place) => r.place === 'both' || r.place === place;
    out.push(
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'small muted' }, 'Where'),
        h(
          'div',
          { class: 'row' },
          h('button', { class: `btn small${item.place === 'over' ? ' on' : ''}`, disabled: !can('over') && item.place !== 'over', title: can('over') ? 'Small, over the clip while it plays' : 'You set this one for after only', onclick: () => this.app.setReactionPlace(item.id, 'over') }, 'Over the clip'),
          h('button', { class: `btn small${item.place === 'after' ? ' on' : ''}`, disabled: !can('after') && item.place !== 'after', title: can('after') ? 'Full screen, once the clip has ended' : 'You set this one for over only', onclick: () => this.app.setReactionPlace(item.id, 'after') }, 'After the clip'),
        ),
      ),
    );
    if (item.kind === 'clip') {
      out.push(
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'small muted' }, `Its own sound${r.audio ? ` (you set: ${{ keep: 'keep it', mute: 'mute it', either: 'either' }[r.audio]})` : ''}`),
          h(
            'div',
            { class: 'row' },
            h('button', { class: `btn small${item.sound ? ' on' : ''}`, disabled: !item.media_has_audio, onclick: () => this.app.setReactionSound(item.id, true) }, 'Sound on'),
            h('button', { class: `btn small${!item.sound ? ' on' : ''}`, onclick: () => this.app.setReactionSound(item.id, false) }, 'Sound off'),
          ),
        ),
      );
      if (item.sound && item.media_has_audio) out.push(this.volume(item, 'reaction'));
    }
    const pair = item.pair ? findItem(this.app.state.project, item.pair)?.item : null;
    out.push(
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'small muted' }, 'Sound that goes with it'),
        pair
          ? h('div', { class: 'row' }, h('span', {}, this.app.soundName(pair.sound)), h('button', { class: 'btn small', onclick: () => this.app.select(pair.id) }, 'Change'))
          : h('div', { class: 'muted small' }, item.kind === 'image' ? 'None yet.' : item.sound ? 'Its own sound plays.' : 'None.'),
        !pair ? h('button', { class: 'btn small', style: 'margin-top:6px', onclick: () => this.app.pairSound(item.id) }, 'Add a matching sound') : null,
      ),
    );
    if (item.place === 'over') {
      const b = item.box || { x: 0, y: 0, w: 420, h: 236 };
      const setBox = (key) => (p, v) => {
        const it = findItem(p, item.id).item;
        const nb = { ...it.box };
        if (key === 'w') {
          nb.h = Math.round((v * (it.mh || 9)) / (it.mw || 16));
          nb.w = v;
        } else nb[key] = v;
        it.box = nb;
      };
      const corner = (c) => h('button', { class: 'btn small', onclick: () => this.app.reactionToCorner(item.id, c) }, { 'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right' }[c]);
      out.push(
        h('div', { class: 'field' }, h('span', { class: 'small muted' }, 'Place it (or drag it on the picture; the round handle resizes)'), h('div', { class: 'row wrap' }, corner('top-left'), corner('top-right'), corner('bottom-left'), corner('bottom-right'))),
        h(
          'div',
          { class: 'row' },
          this.number('Left', b.x, { step: 10, unit: 'px', apply: setBox('x') }),
          this.number('Top', b.y, { step: 10, unit: 'px', apply: setBox('y') }),
          this.number('Width', b.w, { step: 10, min: 80, max: 1080, unit: 'px', apply: setBox('w') }),
        ),
      );
    }
    out.push(
      h(
        'div',
        { class: 'row' },
        item.place === 'over'
          ? this.number('Starts at', item.start, {
              step: 0.05,
              min: 0,
              apply: (p, v) => {
                const it = findItem(p, item.id).item;
                const d = Math.max(0, v) - it.start;
                it.start += d;
                const pr = it.pair ? findItem(p, it.pair)?.item : null;
                if (pr) pr.start = Math.max(0, pr.start + d);
              },
            })
          : null,
        this.number('Length', item.dur, {
          step: 0.1,
          min: 0.1,
          apply: (p, v) => {
            const f = findItem(p, item.id);
            if (f.track.type === 'video') editVideo(p, this.app.state.linked, () => (f.item.dur = Math.max(0.1, v)));
            else f.item.dur = Math.max(0.1, v);
          },
        }),
      ),
    );
    if (item.kind === 'clip' && item.media_dur && item.dur > item.media_dur - item.in + 0.05) out.push(h('div', { class: 'muted small' }, 'Longer than the clip: its last frame is held.'));
    return out;
  }

  arrow(item) {
    return [
      h('p', { class: 'muted small' }, 'Drag the round handle at the tip onto the person, at any moment: the arrow moves there at that moment and glides between the moments you set. Drag the pink handle to turn it.'),
      h(
        'div',
        { class: 'row wrap', style: 'margin-bottom:10px' },
        h('button', { class: 'btn small primary', title: 'Starting from where the tip is now, follow the person through the clip', onclick: () => this.app.trackArrow(item.id) }, 'Follow this person'),
        h('button', { class: 'btn small', onclick: () => this.app.clearArrowKeys(item.id) }, 'Keep it still'),
      ),
      h('div', { class: 'muted small', style: 'margin-bottom:8px' }, `${(item.keys || []).length} position${(item.keys || []).length === 1 ? '' : 's'} set.`),
      h(
        'div',
        { class: 'row' },
        this.number('Size', item.size || 1, { step: 0.1, min: 0.3, max: 3, unit: '1 is normal', apply: (p, v) => (findItem(p, item.id).item.size = Math.max(0.3, v)) }),
        this.lengthField(item, 'Show for'),
      ),
    ];
  }
}

