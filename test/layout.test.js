// The frame layout: clip area and band per format, how a picture is fitted, the reaction box, title colour marks,
// and where our own words are (for the checks). Run with: node --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as M from '../web/editor/model.js';
import { markBox, ownTextBoxes, plainText, richWords } from '../web/editor/overlays.js';
import { hasMark } from '../server/editor/projects.js';

const layout = JSON.parse(fs.readFileSync(new URL('../data/layout.json', import.meta.url), 'utf8'));
const inside = (b, z) => b.x >= z.x && b.y >= z.y && b.x + b.w <= z.x + z.w && b.y + b.h <= z.y + z.h;
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const box = ([x, y, w, h]) => ({ x, y, w, h });

function ranking({ after = false, card = false } = {}) {
  const clip = (id, start, dur, label) => ({ id, type: 'clip', src: `clip:media/${id}.mp4`, in: 0, out: dur, start, rank_label: label });
  const items = [clip('a', 0, 3, 'First'), clip('b', 3, 4, 'Second'), clip('c', 7, 4, 'Third')];
  if (after) items.push({ id: 'r1', type: 'reaction', kind: 'clip', src: 'rx:clips/1.mp4', start: 11, in: 0, dur: 2, place: 'after', mw: 1920, mh: 1080 });
  if (card) items.push({ id: 'k1', type: 'card', start: 11, dur: 2, text: 'Wait for it' });
  return M.normalizeProject({
    id: 'x', format: 'ranking', channel: 'unreal', width: 1080, height: 1920, fps: 30,
    ranking: { title: 'Worst *kitchen fails*, ranked', style: 'list', count: 'down' },
    tracks: [{ id: 'video', type: 'video', items }, { id: 'text', type: 'text', items: [] }],
  });
}

test('a ranking has a title band and the clip below it; a diary reel uses the whole frame', () => {
  const p = ranking();
  assert.deepEqual(M.clipArea(layout, p), { x: 0, y: 460, w: 1080, h: 1460 });
  assert.equal(M.bandColor(layout, p), '#0B0B12');
  assert.deepEqual(M.clipArea(layout, { ...p, format: 'oops_diary' }), { x: 0, y: 0, w: 1080, h: 1920 });
  assert.equal(M.bandColor(layout, { ...p, format: 'oops_diary' }), null);
  assert.deepEqual(M.clipArea(layout, { ...p, format: undefined }), { x: 0, y: 0, w: 1080, h: 1920 });
  // the format's watermark is merged over the shared one
  assert.equal(M.layoutFor(layout, p).watermark.corner, 'bottom-center');
  assert.equal(M.layoutFor(layout, { format: 'oops_diary' }).watermark.corner, 'top-left');
});

test('a picture much wider than the area is shown whole; a phone clip fills it; an explicit fit wins', () => {
  const area = { x: 0, y: 460, w: 1080, h: 1460 };
  assert.equal(M.fitMode({}, { width: 1920, height: 1080 }, area), 'contain');
  assert.equal(M.fitMode({}, { width: 720, height: 1280 }, area), 'cover');
  assert.equal(M.fitMode({ fit: 'cover' }, { width: 1920, height: 1080 }, area), 'cover');
  assert.equal(M.fitMode({ fit: 'contain' }, { width: 720, height: 1280 }, area), 'contain');
  assert.equal(M.fitMode({}, null, area), 'cover');
  // a feed-shaped clip (4:5) fills a ranking's area; a 3:4 clip in a full-frame diary reel would lose a quarter: whole
  assert.equal(M.fitMode({}, { width: 720, height: 900 }, area), 'cover');
  assert.equal(M.fitMode({}, { width: 1080, height: 1440 }, { x: 0, y: 0, w: 1080, h: 1920 }), 'contain');
});

test('a clip with another creator\'s mark (found, or maybe) is shown whole unless he said there is none', () => {
  assert.equal(hasMark({ watermark: { status: 'found', by: 'auto' } }), true);
  assert.equal(hasMark({ watermark: { status: 'unsure', by: 'auto' } }), true);
  assert.equal(hasMark({ watermark: { status: 'found', by: 'owner' } }), true);
  assert.equal(hasMark({ watermark: { status: 'none', by: 'owner' } }), false);
  assert.equal(hasMark({ watermark: { status: 'none', by: 'auto' } }), false);
  assert.equal(hasMark({}), false);
});

test('only a clip owns the punchlines right after it; a hold or a text screen owns none', () => {
  const items = [
    { id: 'v1', type: 'clip' }, { id: 'p1', type: 'reaction' }, { id: 'h1', type: 'freeze' }, { id: 'p2', type: 'reaction' }, { id: 'c1', type: 'card' }, { id: 'p3', type: 'reaction' },
  ];
  assert.deepEqual(M.punchlinesOf(items, items[0]).map((x) => x.id), ['p1']);
  assert.deepEqual(M.punchlinesOf(items, items[2]), []);
  assert.deepEqual(M.punchlinesOf(items, items[4]), []);
});

test('the default reaction box stays clear of YouTube and inside the clip area', () => {
  const zones = layout.ui_zones.map((z) => ({ x: z.x, y: z.y, w: z.w, h: z.h }));
  for (const format of ['ranking', 'oops_diary']) {
    const p = { ...ranking(), format };
    const area = M.clipArea(layout, p);
    for (const corner of ['top-right', 'top-left', 'bottom-right', 'bottom-left']) {
      for (const [mw, mh] of [[1920, 1080], [680, 659], [1080, 1920]]) {
        const b = M.defaultBox(layout, mw, mh, corner, p);
        assert.ok(inside(b, area), `${format} ${corner} ${mw}x${mh} inside the clip area: ${JSON.stringify(b)}`);
        for (const z of zones) assert.ok(!overlaps(b, z), `${format} ${corner} ${mw}x${mh} clear of ${JSON.stringify(z)}: ${JSON.stringify(b)}`);
        if (format === 'ranking') for (const row of ownTextBoxes(p, 1, layout).slice(1, -1).map(box)) assert.ok(!overlaps(b, row), `${corner} ${mw}x${mh} clear of the rank list row ${JSON.stringify(row)}: ${JSON.stringify(b)}`);
      }
    }
  }
});

test('stars and underscores colour words and are not shown', () => {
  assert.deepEqual(richWords('Worst *kitchen fails*, _ranked_!'), [
    { w: 'Worst', c: 0 },
    { w: 'kitchen', c: 1 },
    { w: 'fails,', c: 1 },
    { w: 'ranked!', c: 2 },
  ]);
  assert.equal(plainText('Worst *kitchen fails*, _ranked_!'), 'Worst kitchen fails, ranked!');
  assert.equal(plainText('@some_user was here'), '@some_user was here'); // an underscore inside a word stays
  assert.equal(plainText('Line one\n*Line* two'), 'Line one\nLine two');
});

test('the mark in a ranking sits centred near the bottom, translucent, above YouTube\'s title area', () => {
  const p = ranking();
  const m = markBox(p); // markBox reads the loaded layout in the browser; here give it the same through ownTextBoxes
  assert.ok(m.h > 0);
  const boxes = ownTextBoxes(p, 1, layout).map(box);
  const mark = boxes[boxes.length - 1];
  assert.ok(Math.abs(mark.x + mark.w / 2 - 540) < 2, `centred: ${JSON.stringify(mark)}`);
  assert.ok(mark.y > 1300 && mark.y + mark.h <= 1520 + 8, `near the bottom, above YouTube's title area: ${JSON.stringify(mark)}`);
  assert.ok(M.layoutFor(layout, p).watermark.opacity < 1, 'translucent');
});

test('our own words: title, one row per entry and the mark; the rows stay over a punchline and step aside for a text screen', () => {
  const p = ranking({ after: true });
  const during = ownTextBoxes(p, 5, layout);
  assert.equal(during.length, 1 + 4 + 1, JSON.stringify(during)); // 3 clips: rows 1 to 4 (number 1 is never reached)
  const rows = during.slice(1, 5).map(box);
  for (const r of rows) assert.ok(r.x >= 60 && r.x + r.w <= 900, JSON.stringify(r));
  assert.ok(rows[3].y + rows[3].h <= 1520, 'the last row is above YouTube\'s description');
  assert.equal(ownTextBoxes(p, 12, layout).length, 1 + 4 + 1, 'a full-screen reaction keeps the list on top, as in the hits');
  const withCard = ownTextBoxes(ranking({ card: true }), 12, layout);
  assert.equal(withCard.length, 1 + 1 + 1, JSON.stringify(withCard)); // the card's words, the title and the mark
});
