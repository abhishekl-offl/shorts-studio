// The list format of a ranking: the list 1, 2, 3, 6, 4 filled from the bottom row up (ranking.numbers), how it is
// drawn and where its words are for the checks, the title's line break and colours, the length check and the side
// panel's Numbers choice. A ranking without ranking.numbers numbers as before.
// Throwaway folders only. Run with: node --test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { cfg } from '../server/lib/config.js';
import { run } from '../server/lib/ff.js';
import { checkVideo, ownTextSpans } from '../server/qc/check.js';
import { Inspector } from '../web/editor/inspector.js';
import * as M from '../web/editor/model.js';
import { TEXT_STYLES, assets, drawOverlays, ownTextBoxes, richWords } from '../web/editor/overlays.js';

const layout = JSON.parse(fs.readFileSync(new URL('../data/layout.json', import.meta.url), 'utf8'));
const TITLE = 'Ranking _Funniest_\n*Dog Scare* Moments';

/** A ranking of k clips, 4 s each, labelled L1, L2... in play order; the list 1, 2, 3, 6, 4 unless `ranking` says otherwise. */
function reel(k, ranking = { numbers: M.LIST_NUMBERS }) {
  const items = Array.from({ length: k }, (_, i) => ({ id: `v${i + 1}`, type: 'clip', src: `clip:media/${i + 1}.mp4`, in: 0, out: 4, start: i * 4, rank_label: `L${i + 1}`, label_at: 0.1 }));
  return M.normalizeProject({
    id: 'x', format: 'ranking', channel: 'unreal', width: 1080, height: 1920, fps: 30,
    ranking: { title: TITLE, style: 'list', ...ranking },
    tracks: [{ id: 'video', type: 'video', items }, { id: 'text', type: 'text', items: [] }],
  });
}
const numbers = (p) => M.rankEntries(p).map((e) => e.n);
const rows = (p) => M.rankRows(p).map((r) => `${r.n}:${r.entry?.id || '-'}`);

// ---------------------------------------------------------------- the numbers
test('the list 1, 2, 3, 6, 4 fills from the bottom row up: 5 clips play 4, 6, 3, 2, 1', () => {
  const p = reel(5);
  assert.deepEqual(numbers(p), [4, 6, 3, 2, 1]);
  assert.deepEqual(M.rankEntries(p).map((e) => e.row), [4, 3, 2, 1, 0]); // row 0 is the top row
  assert.deepEqual(rows(p), ['1:v5', '2:v4', '3:v3', '6:v2', '4:v1']);
});

test('with 4 clips the top row "1." stays empty for the whole Short', () => {
  const p = reel(4);
  assert.deepEqual(numbers(p), [4, 6, 3, 2]);
  assert.deepEqual(M.rankEntries(p).map((e) => e.row), [4, 3, 2, 1]);
  assert.deepEqual(rows(p), ['1:-', '2:v4', '3:v3', '6:v2', '4:v1']);
});

test('more clips than numbers: the list gets longer at the bottom (6 clips: 1, 2, 3, 6, 4, 7)', () => {
  const p = reel(6);
  assert.deepEqual(numbers(p), [7, 4, 6, 3, 2, 1]);
  assert.deepEqual(M.rankEntries(p).map((e) => e.row), [5, 4, 3, 2, 1, 0]);
  assert.deepEqual(M.rankRows(p).map((r) => r.n), [1, 2, 3, 6, 4, 7]);
  assert.deepEqual(M.LIST_NUMBERS, [1, 2, 3, 6, 4], 'the list itself is never changed');
});

test('with this list, count and tease change nothing', () => {
  for (const extra of [{ count: 'up' }, { count: 'down', tease: false }]) assert.deepEqual(numbers(reel(5, { numbers: M.LIST_NUMBERS, ...extra })), [4, 6, 3, 2, 1]);
});

test('without ranking.numbers the rows are the old numbering: a countdown from one more, tease off, or counting up', () => {
  const down = reel(4, { count: 'down' });
  assert.deepEqual(numbers(down), [5, 4, 3, 2]);
  assert.deepEqual(rows(down), ['1:-', '2:v4', '3:v3', '4:v2', '5:v1']);
  assert.deepEqual(rows(reel(4, { count: 'down', tease: false })), ['1:v4', '2:v3', '3:v2', '4:v1']);
  assert.deepEqual(rows(reel(4, { count: 'up' })), ['1:v1', '2:v2', '3:v3', '4:v4']);
  // an empty list is no list; every old entry sits on the row of its number
  assert.deepEqual(numbers(reel(3, { numbers: [] })), [4, 3, 2]);
  for (const p of [down, reel(4, { count: 'up' }), reel(3, { numbers: [] })]) for (const e of M.rankEntries(p)) assert.equal(e.row, e.n - 1);
});

// ---------------------------------------------------------------- where the list is, for the checks and the reaction box
test('the list with 4 clips has 5 rows of our own words, the same rows and reaction box as a countdown of 4', () => {
  const p = reel(4);
  const boxes = ownTextBoxes(p, 1, layout);
  assert.equal(boxes.length, 1 + 5 + 1, JSON.stringify(boxes)); // the title, five rows ("1." empty), the mark
  assert.deepEqual(boxes, ownTextBoxes(reel(4, { count: 'down' }), 1, layout));
  assert.deepEqual(M.defaultBox(layout, 16, 9, 'top-right', p), M.defaultBox(layout, 16, 9, 'top-right', reel(4, { count: 'down' })));
});

test('the checks know each label is ours on its own row: the first clip on the bottom row ("4.")', () => {
  const L = layout.rank_list;
  const labels = ownTextSpans(reel(4), layout, 16).slice(1); // after the title, top to bottom
  assert.deepEqual(labels.map((s) => s.from), [12, 8, 4, 0]); // L4 on "2.", L3 on "3.", L2 on "6.", L1 on "4."
  const middle = (s) => Math.round((s.box[1] + s.box[3] / 2) * 1920);
  assert.deepEqual(labels.map(middle), [1, 2, 3, 4].map((row) => L.y0 + row * L.gap));
});

// ---------------------------------------------------------------- what is drawn
/** A stand-in canvas that notes every word it is asked to fill, with its colour and how see-through it is. */
function recorder() {
  const drawn = [];
  const g = {
    fillStyle: '', strokeStyle: '', font: '', globalAlpha: 1, lineWidth: 1, textAlign: '', textBaseline: '', lineJoin: '',
    save() {}, restore() {}, translate() {}, scale() {}, clearRect() {}, beginPath() {}, rect() {}, clip() {}, strokeText() {},
    measureText: (s) => ({ width: String(s).length * 20 }),
    fillText(text, x, y) {
      drawn.push({ text, x, y, color: this.fillStyle, alpha: this.globalAlpha });
    },
  };
  return { g, drawn };
}
const drawAt = (p, t) => {
  assets.layout = layout;
  const { g, drawn } = recorder();
  drawOverlays(g, p, t);
  return drawn;
};
const isNumber = (d) => /^\d+\.$/.test(d.text);

test('the list draws 1, 2, 3, 6, 4 down the left, empty from frame 0: 1, 2, 3 in their colours, 6 and 4 white', () => {
  const first = drawAt(reel(4), 0);
  const nums = first.filter(isNumber);
  assert.deepEqual(nums.map((d) => d.text), ['1.', '2.', '3.', '6.', '4.']);
  assert.ok(nums.every((d, i) => i === 0 || d.y > nums[i - 1].y), 'top to bottom');
  assert.deepEqual(nums.map((d) => d.color), [...layout.rank_list.colors, '#FFFFFF', '#FFFFFF']);
  assert.ok(!first.some((d) => /^L\d$/.test(d.text)), 'no label before its moment');
  // in the last clip: each label on its own row, past numbers faded, "1." never reached and never faded
  const late = drawAt(reel(4), 13);
  const y = new Map(late.filter(isNumber).map((d) => [d.text, d.y]));
  const alpha = new Map(late.filter(isNumber).map((d) => [d.text, d.alpha]));
  assert.deepEqual(['L1', 'L2', 'L3', 'L4'].map((l) => late.find((d) => d.text === l).y), ['4.', '6.', '3.', '2.'].map((n) => y.get(n)));
  assert.equal(alpha.get('4.'), layout.rank_list.past_number_opacity);
  assert.equal(alpha.get('2.'), 1, 'the clip playing now');
  assert.equal(alpha.get('1.'), 1, 'no clip reaches it');
});

test('the title: a new line is a line break; _the adjective_ is red and *the subject* cyan', () => {
  assert.deepEqual(richWords(TITLE), [{ w: 'Ranking', c: 0 }, { w: 'Funniest', c: 2 }, { br: true }, { w: 'Dog', c: 1 }, { w: 'Scare', c: 1 }, { w: 'Moments', c: 0 }]);
  assert.deepEqual([layout.title.accent, layout.title.accent2], ['#00FFFF', '#F21A17']);
  // labels and text screens keep their own accents
  for (const s of [TEXT_STYLES.label, TEXT_STYLES.card]) assert.deepEqual([s.accent, s.accent2], ['#00E5FF', '#FF2BD6']);
  assert.ok(!layout.label.accent && !layout.label.accent2);
  // drawn as the page draws it once the layout is in (loadAssets): two lines, though the words fit on one
  Object.assign(TEXT_STYLES.title, { accent: layout.title.accent, accent2: layout.title.accent2 });
  const drawn = drawAt(reel(5), 1);
  const word = (w) => drawn.find((d) => d.text === w);
  assert.ok(TITLE.replace('\n', ' ').length * 20 < layout.formats.ranking.title.w, 'one line would fit');
  assert.equal(word('Ranking').y, word('Funniest').y);
  assert.equal(word('Dog').y, word('Moments').y);
  assert.ok(word('Dog').y > word('Ranking').y, 'the subject is on the second line');
  assert.deepEqual(['Ranking', 'Funniest', 'Dog', 'Scare', 'Moments'].map((w) => word(w).color), ['#FFFFFF', '#F21A17', '#00FFFF', '#00FFFF', '#FFFFFF']);
});

// ---------------------------------------------------------------- the length check, on tiny real videos
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-list-'));
cfg.reactionLibrary = work; // the check reads reaction names from here, never from the real library
const noFfmpeg = [cfg.ffmpeg, cfg.ffprobe].some((cmd) => spawnSync(cmd, ['-version']).error) && 'needs ffmpeg and ffprobe';
after(() => {
  for (const f of fs.readdirSync(work)) fs.unlinkSync(path.join(work, f));
  fs.rmdirSync(work);
});
async function still(seconds) {
  const file = path.join(work, `still_${seconds}.mp4`);
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=gray:s=64x112:r=30:d=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  assert.equal(r.code, 0, r.stderr.slice(-400));
  return file;
}
const lengthFails = async (file, project) => (await checkVideo(file, { project, save: false, marks: false })).hard_fails.filter((p) => p.check === 'length');

test('a ranking over 32 s must be fixed; 31 s passes; a reel that is not a ranking is not held to it', { skip: noFfmpeg }, async () => {
  const [v31, v33] = [await still(31), await still(33)];
  assert.deepEqual(await lengthFails(v31, reel(5)), []);
  const fails = await lengthFails(v33, reel(5));
  assert.equal(fails.length, 1);
  assert.match(fails[0].message, /^It is 33\.0 s long\. A ranking is 32 s at most/);
  const plain = reel(5);
  delete plain.ranking;
  assert.deepEqual(await lengthFails(v33, plain), []);
  assert.deepEqual(await lengthFails(v33, null), []);
});

test('an Oops Diary ranking may run to 35 s; over 35 s must be fixed', { skip: noFfmpeg }, async () => {
  const [v34, v36] = [await still(34), await still(36)];
  const oops = { ...reel(5), channel: 'oops', format: 'oops_ranking' };
  assert.deepEqual(await lengthFails(v34, oops), []);
  const fails = await lengthFails(v36, oops);
  assert.equal(fails.length, 1);
  assert.match(fails[0].message, /^It is 36\.0 s long\. A ranking is 35 s at most/);
});

// ---------------------------------------------------------------- the side panel's Numbers choice (a stand-in page)
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.kids = [];
    this.on = {};
    this.className = '';
  }
  addEventListener(type, fn) {
    this.on[type] = fn;
  }
  setAttribute() {}
  append(...kids) {
    this.kids.push(...kids);
  }
  get textContent() {
    return this.kids.map((k) => (k instanceof El ? k.textContent : String(k))).join('');
  }
  all() {
    return [this, ...this.kids.filter((k) => k instanceof El).flatMap((k) => k.all())];
  }
}

/** The ranking part of the side panel, for an app where each click is one edit (one undo step, one save). */
function panel(project) {
  globalThis.document = { createElement: (tag) => new El(tag), activeElement: null };
  const app = {
    state: { project },
    edits: [],
    edit(label, fn) {
      const p = structuredClone(this.state.project);
      fn(p);
      this.edits.push(label);
      this.state.project = p;
    },
  };
  const insp = new Inspector(new El('div'), new El('div'), app);
  const buttons = () => insp.rankingSettings().flatMap((e) => e.all()).filter((e) => e.tagName === 'BUTTON');
  const button = (label) => buttons().find((b) => b.textContent === label);
  const on = () => buttons().filter((b) => b.className.split(' ').includes('on')).map((b) => b.textContent);
  return { app, button, on, click: (label) => button(label).on.click() };
}

test('"Make this a ranking" starts with that list and the format\'s look; the Numbers choice shows which is on', () => {
  assets.layout = layout;
  for (const [format, style] of [['ranking', 'list'], ['oops_ranking', 'list'], ['oops_diary', 'big']]) {
    const p = { ...reel(4), format, name: 'Dog scares' };
    delete p.ranking;
    const ui = panel(p);
    ui.click('Make this a ranking');
    assert.deepEqual(ui.app.state.project.ranking, { title: 'Dog scares', style, count: 'down', numbers: [1, 2, 3, 6, 4] }, format);
  }
  const p = reel(4);
  const ui = panel(p);
  // the list is on at a glance; counting up or down does nothing with it, so that choice is not shown
  assert.deepEqual(ui.on(), ['List that fills in', '1 2 3 6 4']);
  assert.equal(ui.button('Count up'), undefined);
  ui.click('Count down');
  assert.equal(ui.app.state.project.ranking.numbers, undefined);
  assert.deepEqual(ui.on(), ['List that fills in', 'Count down']);
  ui.click('Count up');
  assert.deepEqual(ui.on(), ['List that fills in', 'Count up']);
  ui.click('1 2 3 6 4');
  assert.deepEqual(ui.app.state.project.ranking.numbers, M.LIST_NUMBERS);
  assert.deepEqual(numbers(ui.app.state.project), [4, 6, 3, 2]);
  assert.deepEqual(ui.app.edits, ['Ranking numbers', 'Ranking style', 'Ranking numbers'], 'each click is one edit');
});
