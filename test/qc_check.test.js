// The export check's pure parts: reading ffmpeg's report, and finding what we placed under YouTube's buttons.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg } from '../server/lib/config.js';
import { clock, covered, latestExport, parseBlack, parseFreeze, parseLoudness, parseSilence, placedBoxes, textBox, zoneProblems } from '../server/qc/check.js';

test('clock times', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(74.9), '1:14');
  assert.equal(clock(null), '');
});

test('black picture', () => {
  const out = `[blackdetect @ 0x1] black_start:0 black_end:0.5 black_duration:0.5\n[blackdetect @ 0x1] black_start:12.4 black_end:12.73 black_duration:0.33`;
  assert.deepEqual(parseBlack(out), [
    { start: 0, end: 0.5, dur: 0.5 },
    { start: 12.4, end: 12.73, dur: 0.33 },
  ]);
  assert.deepEqual(parseBlack('nothing here'), []);
});

test('still picture, including one that lasts to the end', () => {
  const out = [
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 5.1',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3.2',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_end: 8.3',
    '[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 37',
  ].join('\n');
  assert.deepEqual(parseFreeze(out, 40.25), [
    { start: 5.1, end: 8.3, dur: 3.2 },
    { start: 37, end: 40.25, dur: 3.25 },
  ]);
});

test('silence, including one at the start (ffmpeg may print a tiny negative start)', () => {
  const out = [
    '[silencedetect @ 0x1] silence_start: -0.002',
    '[silencedetect @ 0x1] silence_end: 0.9 | silence_duration: 0.902',
    '[silencedetect @ 0x1] silence_start: 14.2',
    '[silencedetect @ 0x1] silence_end: 16.3 | silence_duration: 2.1',
    '[silencedetect @ 0x1] silence_start: 39',
  ].join('\n');
  assert.deepEqual(parseSilence(out, 40), [
    { start: 0, end: 0.9, dur: 0.9 },
    { start: 14.2, end: 16.3, dur: 2.1 },
    { start: 39, end: 40, dur: 1 },
  ]);
});

test('loudness summary', () => {
  const out = `[Parsed_ebur128_1 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -14.0 LUFS\n    Threshold: -24.6 LUFS\n\n  Loudness range:\n    LRA:         5.2 LU\n\n  True peak:\n    Peak:       -0.4 dBFS\n`;
  assert.deepEqual(parseLoudness(out), { lufs: -14, true_peak: -0.4 });
  assert.deepEqual(parseLoudness('no summary'), { lufs: null, true_peak: null });
  assert.equal(parseLoudness('Summary:\n    I:         -inf LUFS\n').lufs, -Infinity);
});

const layout = {
  frame: { w: 1080, h: 1920 },
  ui_zones: [
    { name: 'title, channel and description', x: 0, y: 1520, w: 1080, h: 400 },
    { name: 'like, comment and share buttons', x: 930, y: 860, w: 150, h: 1060 },
  ],
  title: { x: 540, y: 300, w: 960, size: 84 },
  label: { x: 540, y: 1440, w: 900, size: 60 },
  rank: { x: 90, y: 560, size: 150 },
  arrow: { length: 260 },
};

test('boxes for words, reactions and arrows', () => {
  const b = textBox({ text: 'Hi', style: 'title' }, layout);
  assert.ok(b[0] > 400 && b[0] + b[2] < 700 && b[1] < 300 && b[1] + b[3] > 300);
  const project = {
    tracks: [
      { type: 'text', items: [{ text: 'Down here', start: 2, style: 'label', y: 1700 }] },
      { type: 'overlay', items: [{ type: 'reaction', start: 5, box: { x: 900, y: 1000, w: 180, h: 120 }, name: 'Confused cat' }] },
      { type: 'graphics', items: [{ type: 'arrow', start: 1, keys: [{ t: 0, x: 540, y: 900 }, { t: 1, x: 1000, y: 1200 }], size: 1 }] }, // size is a scale: 1 is normal
      { type: 'text', muted: true, items: [{ text: 'Off', start: 0, y: 1800 }] },
    ],
    captions: { style: 'diary' },
  };
  const boxes = placedBoxes(project, layout);
  assert.equal(boxes.length, 5); // text, reaction, two arrow keys, diary page (the muted track is left out)
  const probs = zoneProblems(project, layout);
  const msgs = probs.map((p) => p.message);
  assert.ok(msgs.some((m) => m.startsWith('Text "Down here" at 0:02 goes under YouTube\'s title, channel and description')));
  assert.ok(msgs.some((m) => m.startsWith('Reaction Confused cat at 0:05 goes under YouTube\'s like, comment and share buttons')));
  assert.ok(msgs.some((m) => m.startsWith('Arrow at 0:02 goes under')));
  assert.ok(!msgs.some((m) => m.startsWith('Diary page'))); // the diary page sits clear of both
  assert.ok(covered([0, 0, 10, 10], [5, 5, 10, 10]) === 0.25);
});

test('the newest export of a project, and not of a project whose name starts the same', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-exports-'));
  const keep = cfg.exportsDir;
  cfg.exportsDir = dir;
  try {
    const make = (name, ms) => {
      fs.writeFileSync(path.join(dir, name), 'x');
      fs.utimesSync(path.join(dir, name), ms / 1000, ms / 1000);
    };
    make('dogs_20261128_100000.mp4', 1000000);
    make('dogs_20261128_120000.mp4', 2000000);
    make('dogs_2_20261128_130000.mp4', 3000000);
    make('dogs_20261128_120000.mp4.check.json', 4000000);
    assert.equal(path.basename(latestExport('dogs')), 'dogs_20261128_120000.mp4');
    assert.equal(path.basename(latestExport('dogs_2')), 'dogs_2_20261128_130000.mp4');
    assert.equal(latestExport('cats'), null);
  } finally {
    cfg.exportsDir = keep;
  }
});
