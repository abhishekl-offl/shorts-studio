// Editing reactions, riders and learning (second review, group B). Run with: node --test
// The model and learning rules are tested directly. The editor page (main.js, with the real timeline, stage and
// side panel code) runs here on a small stand-in for the browser: nothing is drawn, saved or sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as M from '../web/editor/model.js';
import { diffAgainstBaseline, summarise } from '../server/editor/learn.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg || ''} expected ${b}, got ${a}`);
const clone = (o) => JSON.parse(JSON.stringify(o));
const item = (p, id) => M.findItem(p, id).item;
const vids = (p) => M.videoTrack(p).items.map((x) => x.id);

/** Clips A, B and C, 3 s each, with empty text, sound and reaction tracks. */
function reel() {
  const clip = (id) => ({ id, type: 'clip', src: `yt:${id}.mp4`, in: 0, out: 3, srcDur: 10, start: 0 });
  const p = {
    width: 1080,
    height: 1920,
    fps: 30,
    tracks: [
      { id: 'video', type: 'video', items: [clip('A'), clip('B'), clip('C')] },
      { id: 'text', type: 'text', items: [] },
      { id: 'sfx', type: 'audio', role: 'sfx', items: [] },
    ],
  };
  M.normalizeProject(p);
  M.packVideo(p);
  return p;
}

/** A full-screen reaction after `host`, put there the way the editor does it (over the clip's end, then switched). */
function punchline(p, host, fields) {
  const h = item(p, host);
  M.overlayTrack(p).items.push({ type: 'reaction', reaction: 'pic', kind: 'image', src: 'rx:images/pic.png', still: 'rx:images/pic.png', mw: 1080, mh: 1080, in: 0, dur: 1.8, place: 'over', box: { x: 430, y: 270, w: 420, h: 420 }, sound: false, gain_db: -3, slot: { when: [] }, ...fields, start: M.end(h) - 0.01 });
  M.switchPlace(p, fields.id, 'after');
}

// ---- model and learning ----

test('the punchlines of a clip are the full-screen reactions right after it', () => {
  const p = reel();
  punchline(p, 'A', { id: 'rA1' });
  punchline(p, 'A', { id: 'rA2' });
  punchline(p, 'B', { id: 'rB' });
  const v = M.videoTrack(p).items;
  assert.deepEqual(vids(p), ['A', 'rA2', 'rA1', 'B', 'rB', 'C']);
  assert.deepEqual(M.punchlinesOf(v, item(p, 'A')).map((x) => x.id), ['rA2', 'rA1']);
  assert.deepEqual(M.punchlinesOf(v, item(p, 'B')).map((x) => x.id), ['rB']);
  assert.deepEqual(M.punchlinesOf(v, item(p, 'C')), []);
  assert.deepEqual(M.punchlinesOf(v, item(p, 'rA2')), [], 'a reaction has none of its own');
});

test('an arrow that follows a person stays on them when its clip loses its head', () => {
  const arrowOn = (p) => {
    const a = { id: 'g', type: 'arrow', start: 1, dur: 2, keys: [{ t: 0, x: 100, y: 100, angle: 90 }, { t: 1, x: 200, y: 100, angle: 90 }, { t: 2, x: 300, y: 100, angle: 90 }] };
    M.graphicsTrack(p).items.push(a);
    return a; // on clip A, from its footage 1 s to 3 s
  };
  const p = reel();
  const arrow = arrowOn(p);
  const A = item(p, 'A');
  const atFootage = (f) => M.arrowAt(arrow, A.start + (f - A.in)).x;
  M.editVideo(p, true, (headTrim) => headTrim.set('A', M.trimEdge(A, 'l', 2))); // 2 s cut from the head, past the arrow's start
  near(A.in, 2);
  near(arrow.start, 0);
  near(atFootage(2), 200, 'footage 2 s still shows where the person was at 2 s');
  near(atFootage(3), 300);
  near(arrow.dur, 1, 'its first second went with the head');

  const q = reel();
  const b = arrowOn(q);
  M.editVideo(q, true, (headTrim) => headTrim.set('A', M.trimEdge(item(q, 'A'), 'l', 0.5))); // a cut that stays before the arrow
  near(b.start, 0.5);
  assert.deepEqual(b.keys.map((k) => k.t), [0, 1, 2], 'its keys are left alone');
  near(b.dur, 2);
});

test('a punchline put back over the clip takes the words and sounds placed on it along', () => {
  const make = () => {
    const p = reel();
    punchline(p, 'A', { id: 'r1', dur: 2, pair: 's1' }); // A 0-3, r1 3-5, B 5-8, C 8-11
    M.trackOf(p, 'sfx').items.push({ id: 's1', type: 'audio', src: 'sfx:x.mp3', sound: 'x.mp3', start: 3, in: 0, out: 0.8, pair_of: 'r1' });
    M.trackOf(p, 'text').items.push({ id: 'lol', type: 'text', start: 3.5, dur: 1, text: 'LOL' }, { id: 'onB', type: 'text', start: 6, dur: 1, text: 'on B' });
    return p;
  };
  const p = make();
  M.switchPlace(p, 'r1', 'over');
  near(item(p, 'r1').start, 1, 'over the end of A');
  near(item(p, 'lol').start, 1.5, 'still 0.5 s into the reaction');
  near(item(p, 's1').start, 1, 'its paired sound starts with it');
  near(item(p, 'onB').start, 4, 'words on B stay on B');

  const q = make();
  M.switchPlace(q, 'r1', 'over', { linked: false });
  near(item(q, 'lol').start, 3.5, 'with "Keep sounds with clips" off, words stay where they are');
  near(item(q, 's1').start, 1, 'a paired sound always goes with its reaction');
});

test('reaction levels are learned from his exports, the way sound levels are', () => {
  const base = reel();
  const rx = (id, fields) => ({ id, type: 'reaction', reaction: id, kind: 'clip', src: `rx:clips/${id}.mp4`, media_dur: 3, media_has_audio: true, in: 0, dur: 1.5, start: 1, place: 'over', box: { x: 430, y: 270, w: 420, h: 236 }, sound: true, gain_db: -3, ...fields });
  M.overlayTrack(base).items.push(rx('heard', { gain_db: -1 }), rx('sound_off', { sound: false, gain_db: -9 }), rx('picture', { kind: 'image', sound: false, media_has_audio: undefined, gain_db: -20 }));
  punchline(base, 'B', { id: 'after', reaction: 'after', kind: 'clip', media_dur: 3, media_has_audio: true, sound: true, gain_db: 2, dur: 2 });
  const s = diffAgainstBaseline(base, clone(base));
  assert.deepEqual(s.reactions.levels.sort((a, b) => a - b), [-1, 2], 'only reactions whose own sound is in the video');
  const muted = clone(base);
  M.overlayTrack(muted).muted = true; // the reactions row switched off: only the full-screen one is heard
  assert.deepEqual(diffAgainstBaseline(base, muted).reactions.levels, [2]);

  const l = summarise([
    { type: 'export', project: 'p', summary: { reactions: { levels: [-12] } } },
    { type: 'export', project: 'p', summary: s }, // the latest export of p replaces the one before
    { type: 'export', project: 'q', summary: { reactions: { levels: [3] } } },
  ]);
  assert.deepEqual(l.reactions.levels, { median_db: 2, n: 3 });
  assert.equal(summarise([{ type: 'export', project: 'p', summary: { kept: [] } }]).reactions.levels, undefined, 'nothing learned yet: a new reaction keeps the default');
});

// ---- the editor page, on a stand-in for the browser ----

/** Just enough of a DOM element for the side panel and the page's start-up. */
class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.kids = [];
    this.attrs = {};
    this.on = {};
    this.style = {};
    this.dataset = {};
    this.className = '';
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'value') this.value = String(v);
  }
  addEventListener(type, fn) {
    (this.on[type] ||= []).push(fn);
  }
  click() {
    for (const fn of this.on.click || []) fn({ target: this, preventDefault() {} });
  }
  append(...kids) {
    this.kids.push(...kids.map((k) => (k instanceof El ? k : String(k))));
  }
  appendChild(k) {
    this.append(k);
    return k;
  }
  prepend(...kids) {
    this.kids.unshift(...kids);
  }
  remove() {}
  focus() {}
  insertAdjacentHTML() {}
  querySelector() {
    return new El('div');
  }
  querySelectorAll() {
    return [];
  }
  set innerHTML(v) {
    this.kids = v ? [String(v)] : [];
  }
  get innerHTML() {
    return '';
  }
  set textContent(v) {
    this.kids = [String(v)];
  }
  get textContent() {
    return this.kids.map((k) => (k instanceof El ? k.textContent : k)).join('');
  }
  get classList() {
    return { contains: (c) => this.className.split(/\s+/).includes(c), toggle() {}, add() {}, remove() {} };
  }
  all() {
    return [this, ...this.kids.filter((k) => k instanceof El).flatMap((k) => k.all())];
  }
  contains(x) {
    return !!x && this.all().includes(x);
  }
}
globalThis.document = { querySelector: () => new El('div'), querySelectorAll: () => [], createElement: (t) => new El(t), body: new El('body'), activeElement: null, title: '' };
globalThis.window = { addEventListener() {} };
globalThis.location = { search: '' }; // no project in the address: the page lists projects, from the stand-in below
globalThis.fetch = async () => ({ ok: true, json: async () => [] });
await import('../web/editor/main.js');
await new Promise((r) => setTimeout(r, 10));
const app = globalThis.window.app;
const { Inspector } = await import('../web/editor/inspector.js');
const { Timeline } = await import('../web/editor/timeline.js');
const { StageEdit } = await import('../web/editor/stage.js');

// the reaction and sound libraries, as the server hands them to the page
const rxLib = (id, fields) => ({ id, kind: 'clip', name: id, what: '', when: ['Shock', 'Fail aftermath'], score: 70, place: 'both', audio: 'keep', has_sound: 'sound', green: false, src: `rx:clips/${id}.mp4`, alpha: null, still: `rx:stills/${id}.jpg`, seconds: 3, width: 1920, height: 1080, ...fields });
const picture = { kind: 'image', audio: null, has_sound: null, seconds: null };
const RX = [
  rxLib('clip4', { name: 'You gotta be kidding', place: 'after', seconds: 4, when: ['Fail aftermath', 'Laugh'] }),
  rxLib('long', { name: 'Kid laughing', seconds: 11.6, when: ['Fail aftermath', 'Laugh'] }),
  rxLib('green', { name: 'Hands on head, green screen', audio: 'mute', has_sound: 'mute', green: true, alpha: 'rx:alpha/green.webm', seconds: 1.15, lead: 0.2 }),
  rxLib('pic', { ...picture, name: 'Shocked hands', src: 'rx:images/pic.png', still: 'rx:images/pic.png', width: 1080, height: 1080 }),
  rxLib('tall', { ...picture, name: 'Roll safe', src: 'rx:images/tall.png', still: 'rx:images/tall.png', width: 368, height: 400 }),
  rxLib('wide', { name: 'Wide clip', audio: 'mute', has_sound: 'mute' }),
  rxLib('loud', { name: 'Crowd laughs', score: 90, when: ['Fail aftermath', 'Laugh'] }),
  rxLib('loud2', { name: 'Game show laugh', score: 88, when: ['Fail aftermath', 'Laugh'] }),
];
const SOUNDS = [
  { file: 'boom.mp3', name: 'Boom', what: '', kind: 'sfx', score: 90, when: ['Shock', 'Fail aftermath'], place: '', seconds: 1.2 },
  { file: 'laugh.mp3', name: 'Laugh track', what: '', kind: 'sfx', score: 80, when: ['Fail aftermath', 'Laugh'], place: '', seconds: 2 },
  { file: 'bed.mp3', name: 'Music bed', what: '', kind: 'music', score: 99, when: ['Shock', 'Fail aftermath', 'Laugh'], place: '', seconds: 60 },
];
const judged = [];
Object.assign(app, {
  reactions: RX,
  reactionMap: new Map(RX.map((r) => [r.id, r])),
  sounds: SOUNDS,
  soundMap: new Map(SOUNDS.map((s) => [s.file, s])),
  cuts: {},
  learned: null,
  id: 'test',
  judge: (events) => judged.push(...events),
  save() {},
  toast(t) {
    this.lastToast = t;
  },
  updateBar() {},
  timeline: { render() {}, setTime() {}, follow() {}, fit() {} },
  inspector: { render() {}, refreshHead() {}, filter: '' },
  preview: {
    t: 0,
    playing: false,
    onRangeEnd: null,
    play(from, to, cb) {
      this.t = from;
      this.playing = true;
      this.onRangeEnd = cb;
    },
    pause() {
      this.playing = false;
      const cb = this.onRangeEnd;
      this.onRangeEnd = null;
      if (cb) cb(); // the player ends a Try when it stops
    },
    seek(t) {
      this.t = t;
    },
    refresh() {},
    audition() {},
    buffer: () => Promise.resolve(),
  },
});

function open(p) {
  M.normalizeProject(p);
  Object.assign(app.state, { project: p, selected: null, linked: true, snap: true });
  Object.assign(app, { undoStack: [], redoStack: [], editing: null, trying: null });
  Object.assign(app.preview, { t: 0, playing: false, onRangeEnd: null });
  judged.length = 0;
  return p;
}

// the real timeline, driven by pointer events; 100 pixels a second, drawing left out
const tl = new Timeline(new El('div'), app);
tl.render = () => {};
tl.inner = { setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {}, getBoundingClientRect: () => ({ left: 0 }) };
tl.pps = 100;
/** Press on an item (or its left or right edge) at x0 pixels, drag to x1, let go. Alt: no snapping. */
function drag(id, x0, x1, edge = null) {
  const target = { closest: () => ({ dataset: { id } }), classList: { contains: (c) => c === `h-${edge}` } };
  tl.onDown({ button: 0, pointerId: 1, clientX: x0, target });
  tl.onMove({ clientX: x1, altKey: true, target });
  tl.onUp({ pointerId: 1 });
}

/** Run fn with the real side panel in place of the stand-in. */
function withPanel(fn) {
  const stand = app.inspector;
  app.inspector = new Inspector(new El('div'), new El('div'), app);
  try {
    fn();
  } finally {
    app.inspector = stand;
  }
}
const button = (label) => app.inspector.root.all().find((e) => e.tagName === 'BUTTON' && e.textContent === label);

/** A new reaction over the picture, made by the editor itself. */
function over(p, rid, fields = {}) {
  const it = app.reactionItem(app.reaction(rid), { place: 'over', start: 1, ...fields });
  M.overlayTrack(p).items.push(it);
  return it;
}

test('Add after gives a full-screen reaction its own length, from its first frame', () => {
  // the hits' cutaway lengths (REPORT.md): clips up to 1.5 s, pictures 0.8 s, shorter media as long as they are
  for (const [rid, want] of [['clip4', 1.5], ['long', 1.5], ['pic', 0.8], ['green', 1.15]]) {
    open(reel());
    app.preview.t = 1; // the playhead in clip A
    app.addReaction(rid, 'after');
    const it = item(app.state.project, app.state.selected);
    near(it.dur, want, rid);
    assert.equal(it.in, 0, `${rid} plays from its first frame`);
    assert.equal(it.place, 'after');
    assert.deepEqual(vids(app.state.project), ['A', it.id, 'B', 'C'], 'right after the clip at the playhead');
  }
});

/** A first cut: A with a sound and a reaction over it, then A's punchline (a picture with its paired sound, and a
 *  laugh and words placed on it), then B with a sound, then C. */
function scene() {
  const p = reel();
  M.overlayTrack(p).items.push({ id: 'o1', type: 'reaction', reaction: 'loud', kind: 'clip', src: 'rx:clips/loud.mp4', still: 'rx:stills/loud.jpg', mw: 1920, mh: 1080, media_dur: 3, media_has_audio: true, start: 1, in: 0, dur: 1.5, place: 'over', box: { x: 430, y: 270, w: 420, h: 236 }, sound: true, gain_db: -3, slot: { when: ['Laugh'], picked_by: 'claude' } });
  punchline(p, 'A', { id: 'r1', pair: 'pr', slot: { when: ['Shock'], picked_by: 'claude' } }); // A 0-3, r1 3-4.8, B 4.8-7.8, C 7.8-10.8
  const sfx = (id, sound, start, more = {}) => ({ id, type: 'audio', src: `sfx:${sound}`, sound, start, in: 0, out: 0.5, slot: { when: ['Shock'], picked_by: 'claude' }, ...more });
  M.trackOf(p, 'sfx').items.push(sfx('boom', 'boom.mp3', 2), sfx('pr', 'pair.mp3', 3, { pair_of: 'r1' }), sfx('laugh', 'laugh.mp3', 3.5), sfx('z', 'z.mp3', 5));
  M.trackOf(p, 'text').items.push({ id: 'lol', type: 'text', start: 3.2, dur: 1, text: 'LOL', style: 'label' });
  return p;
}

test('deleting a clip takes its punchline along, with what sits on it, in one undo step', () => {
  const base = scene();
  open(clone(base));
  app.remove('A');
  const q = app.state.project;
  assert.deepEqual(vids(q), ['B', 'C']);
  for (const id of ['r1', 'pr', 'laugh', 'lol', 'boom', 'o1']) assert.equal(M.findItem(q, id), null, `${id} went with A`);
  near(item(q, 'z').start, 0.2, 'a sound on B stays on B');
  assert.ok(!judged.some((e) => e.type === 'reaction_remove'), 'the punchline went with its clip: no judgment of it');
  assert.deepEqual(judged.map((e) => [e.type, e.sound, e.with_clip]), [['remove', 'boom.mp3', true], ['remove', 'pair.mp3', true], ['remove', 'laugh.mp3', true]]);

  // the export judgment says they went with the clip, not that he removed them
  const s = diffAgainstBaseline(base, q);
  assert.deepEqual(s.removed, []);
  assert.deepEqual(s.gone_with_clip.sort(), ['boom.mp3', 'laugh.mp3', 'pair.mp3']);
  assert.deepEqual(s.reactions.removed, []);
  assert.deepEqual(s.reactions.gone_with_clip.sort(), ['loud', 'pic']);

  const jid = judged[0].jid;
  app.undo();
  assert.deepEqual(vids(app.state.project), ['A', 'r1', 'B', 'C']);
  for (const id of ['r1', 'pr', 'laugh', 'lol', 'boom', 'o1']) assert.ok(M.findItem(app.state.project, id), `${id} is back`);
  assert.deepEqual(judged.at(-1), { type: 'undo', ref: jid }, 'the undo takes its judgments back');

  open(clone(base));
  app.state.linked = false;
  app.remove('A');
  assert.deepEqual(vids(app.state.project), ['r1', 'B', 'C'], 'with "Keep sounds with clips" off only the clip goes');
});

test('the export judgment keeps what he deleted himself under removed', () => {
  const base = scene();
  const diff = () => diffAgainstBaseline(base, app.state.project);
  open(clone(base));
  app.remove('boom');
  app.remove('o1');
  let s = diff();
  assert.deepEqual([s.removed, s.reactions.removed, s.gone_with_clip, s.reactions.gone_with_clip], [['boom.mp3'], ['loud'], [], []]);

  open(clone(base));
  app.remove('pr'); // the picture stays, silent
  assert.deepEqual(diff().removed, ['pair.mp3']);

  open(clone(base));
  app.remove('r1'); // the punchline itself: his judgment of it; what sat on it went with it
  s = diff();
  assert.deepEqual([s.removed, s.reactions.removed, s.reactions.gone_with_clip], [[], ['pic'], []]);
  assert.deepEqual(s.gone_with_clip.sort(), ['laugh.mp3', 'pair.mp3']);

  open(clone(base));
  app.replaceReaction('r1', 'loud'); // a clip that plays its own sound: the paired sound is dropped for him
  s = diff();
  assert.deepEqual([s.removed, s.gone_with_clip, s.reactions.swapped], [[], ['pair.mp3'], [{ from: 'pic', to: 'loud' }]]);
});

test('dragging a clip takes its punchline along, and a clip never lands between another clip and its punchline', () => {
  const make = () => {
    const p = reel();
    punchline(p, 'B', { id: 'rB', dur: 2, pair: 'pB' }); // A 0-3, B 3-6, rB 6-8, C 8-11
    M.trackOf(p, 'sfx').items.push({ id: 'pB', type: 'audio', src: 'sfx:boom.mp3', sound: 'boom.mp3', start: 6, in: 0, out: 1, pair_of: 'rB' });
    return p;
  };
  const order = () => M.videoTrack(app.state.project).items.map((x) => `${x.id}@${+x.start.toFixed(3)}`);
  open(make());
  drag('B', 450, 20); // B to the front
  assert.deepEqual(order(), ['B@0', 'rB@3', 'A@5', 'C@8']);
  near(item(app.state.project, 'pB').start, 3, 'its paired sound came too');
  assert.deepEqual(judged.map((e) => [e.type, e.from, e.to]), [['reorder', 1, 0]]);
  app.undo();
  assert.deepEqual(vids(app.state.project), ['A', 'B', 'rB', 'C'], 'one undo step');

  drag('A', 150, 650); // A dropped on the first half of B's punchline
  assert.deepEqual(vids(app.state.project), ['B', 'rB', 'A', 'C']);
  app.undo();
  drag('rB', 700, 1050); // the punchline itself moves alone
  assert.deepEqual(vids(app.state.project), ['A', 'B', 'C', 'rB']);

  open(make());
  app.state.linked = false;
  drag('B', 450, 20);
  assert.deepEqual(vids(app.state.project), ['B', 'A', 'rB', 'C'], 'with "Keep sounds with clips" off only the clip moves');
});

test('dragging the reaction box during a Try moves the real reaction, in its own shape', () => {
  const p = open(reel());
  const real = over(p, 'wide'); // 1920 x 1080
  const box0 = { ...real.box };
  app.select(real.id);
  app.tryReaction(real.id, 'tall'); // 368 x 400: the copy being tried gets a taller box
  assert.notEqual(item(app.state.project, real.id).box.h, box0.h);
  app.preview.t = real.start + 0.3; // while it plays
  const layer = { addEventListener() {}, setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {} };
  const se = new StageEdit({ querySelector: () => layer, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1080, height: 1920 }) }, app);
  const ev = (x, y) => ({ target: { dataset: { role: 'move' } }, button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
  se.down(ev(500, 600));
  se.move(ev(520, 600));
  se.up(ev(520, 600));
  assert.equal(app.trying, null, 'the Try is over');
  const now = item(app.state.project, real.id);
  assert.equal(now.reaction, 'wide');
  assert.deepEqual(now.box, { ...box0, x: box0.x + 20 }, 'moved 20 px, its own shape');
  assert.equal(judged.at(-1).reaction, 'wide');
});

test('a timeline drag during a Try moves the real reaction with its paired sound', () => {
  const p = open(reel());
  const pic = over(p, 'pic');
  app.attachPairSound(p, pic); // a picture gets a matching sound
  const pair0 = item(p, pic.pair).start;
  app.tryReaction(pic.id, 'loud'); // plays its own sound: the copy being tried has no paired sound
  assert.equal(item(app.state.project, pic.id).pair, undefined);
  drag(pic.id, 150, 200); // 0.5 s later
  assert.equal(app.trying, null);
  near(item(app.state.project, pic.id).start, 1.5);
  near(item(app.state.project, pic.pair).start, pair0 + 0.5, 'its paired sound moved with it');
});

test('pressing the sound that only a Try brought ends the Try and does nothing else', () => {
  const p = open(reel());
  const clip = over(p, 'loud'); // plays its own sound: no paired sound
  app.select(clip.id);
  app.tryReaction(clip.id, 'pic'); // a picture: the copy being tried brings a matching sound
  const temp = item(app.state.project, clip.id).pair;
  assert.ok(temp && M.findItem(app.state.project, temp));
  drag(temp, 120, 180);
  assert.equal(app.trying, null);
  assert.equal(M.findItem(app.state.project, temp), null);
  assert.equal(app.state.selected, clip.id, 'the selection stays');
  assert.deepEqual(judged, []);
});

test('panel actions pressed during a Try act on the real reaction', () => {
  let p = open(reel());
  const pic = over(p, 'pic', { slot: { when: ['Shock'], moment: 'It lands', alts: [], picked_by: 'claude' } });
  app.select(pic.id);
  app.tryReaction(pic.id, 'tall');
  app.remove(pic.id);
  assert.equal(app.trying, null);
  assert.equal(M.findItem(app.state.project, pic.id), null);
  assert.equal(judged.find((e) => e.type === 'reaction_remove').reaction, 'pic', 'the reaction he deleted, not the one he was trying');
  const l = summarise(judged.map((e) => ({ ...e, project: 'p' })));
  assert.equal(l.reactions.items.pic.removed, 1);
  assert.equal(l.reactions.items.tall, undefined);

  p = open(reel());
  const clip = over(p, 'loud', { slot: { when: ['Laugh'], alts: [], picked_by: 'claude' } });
  clip.sound = false; // he had switched its own sound off
  app.tryReaction(clip.id, 'loud2'); // the one being tried plays its own sound
  assert.equal(item(app.state.project, clip.id).sound, true);
  app.setReactionSound(clip.id, true);
  assert.equal(app.trying, null);
  assert.equal(item(app.state.project, clip.id).sound, true, 'the click took effect');
  assert.deepEqual(judged.map((e) => [e.type, e.reaction, e.on]), [['reaction_sound', 'loud', true]]);

  p = open(reel());
  const pic2 = over(p, 'pic');
  app.tryReaction(pic2.id, 'tall');
  app.setReactionPlace(pic2.id, 'after');
  assert.equal(item(app.state.project, pic2.id).place, 'after');
  assert.deepEqual(judged.map((e) => [e.type, e.reaction, e.to]), [['reaction_place', 'pic', 'after']]);
});

test('cutting the start of a reaction over the clip keeps its paired sound with it', () => {
  let p = open(reel());
  let pic = over(p, 'pic');
  app.attachPairSound(p, pic);
  app.preview.t = 1.6;
  app.trimToPlayhead(pic.id, 'l'); // Start here, the [ key
  near(item(app.state.project, pic.id).start, 1.6);
  near(item(app.state.project, pic.pair).start, 1.6);

  p = open(reel());
  pic = over(p, 'pic');
  app.attachPairSound(p, pic);
  drag(pic.id, 100, 160, 'l'); // its left edge on the timeline, 0.6 s later
  near(item(app.state.project, pic.id).start, 1.6);
  near(item(app.state.project, pic.pair).start, 1.6);
  assert.deepEqual(judged.map((e) => [e.type, e.reaction]), [['reaction_time', 'pic']]);
});

test('Louder on a reaction records which reaction it was', () => {
  const p = open(reel());
  const clip = over(p, 'loud');
  withPanel(() => {
    app.select(clip.id);
    button('Louder').click();
  });
  assert.deepEqual(judged.map(({ jid, ...e }) => e), [{ type: 'gain', role: 'reaction', reaction: 'loud', from_db: -3, to_db: -1 }]);
});

test('Mute on a reaction switches its own sound off and brings a matching sound, as Sound off does', () => {
  const p = open(reel());
  const clip = over(p, 'loud');
  withPanel(() => {
    app.select(clip.id);
    button('Mute').click();
    const it = item(app.state.project, clip.id);
    assert.equal(it.sound, false);
    assert.equal(M.reactionAudio(it), null, 'its own sound is off');
    assert.equal(item(app.state.project, it.pair).sound, 'laugh.mp3', 'a matching sound plays instead');
    assert.equal(button('Mute'), undefined, 'the panel shows it as sound off');
    assert.ok(app.inspector.root.textContent.includes('Laugh track'), 'and names the sound that goes with it');
    assert.match(tl.labelOf(it, M.overlayTrack(app.state.project)), /\(sound off\)/);
  });
  const ev = judged.find((e) => e.type === 'reaction_sound');
  assert.deepEqual([ev.reaction, ev.on], ['loud', false]);
  app.undo();
  assert.deepEqual(judged.at(-1), { type: 'undo', ref: ev.jid }, 'an undo takes the judgment back');
  assert.equal(item(app.state.project, clip.id).sound, true);
  assert.equal(summarise(judged.map((e) => ({ ...e, project: 'p' }))).reactions.sound.off, 0);
});
