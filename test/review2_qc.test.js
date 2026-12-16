// Export and watermark checks: a mark on one clip of a reel, a rank number that hid marks with the
// same digit, photos and very short clips, faint words across a moving picture, a logo over a still camera, camera
// labels and number plates that are not sure marks, his own "No watermark" answer in the export check, and the
// "under YouTube's buttons" check for arrows and for reactions whose sound is off. Also:
// a reaction's own words and art are the joke (only an @handle, an app name or a logo on a moving picture
// count there), words that move with a person are not a mark, a reaction with no box is checked where the export
// draws it, and our own mark is left out where the format puts it.
// Throwaway folders only: the real clip library, reaction library, data and exports are never touched.
// The tests on real video need ffmpeg (with drawtext) and the Swift compiler that builds the text reader; without
// them they are skipped. Run with: node --test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { cfg, ROOT } from '../server/lib/config.js';
import { run } from '../server/lib/ff.js';
import { arrowBox, checkVideo, clipSpans, ownerSaidNone, ownMark, ownTextSpans, reactionSpans, zoneProblems } from '../server/qc/check.js';
import { checkVideoForMarks, describeMarks, dropOwnWords, groupTexts, judgeMarks, kindOfText, sampleFrames, staticRegions } from '../server/qc/watermark.js';
import { defaultBox } from '../web/editor/model.js';
import { assets, markBox } from '../web/editor/overlays.js';

const made = [];
const tmp = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ss-r2qc-${name}-`));
  made.push(dir);
  return dir;
};
// leave nothing behind: the throwaway folders this file made, emptied file by file
const empty = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) empty(p);
    else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
};
after(() => made.filter((d) => fs.existsSync(d)).forEach(empty));

// everything this file writes goes to throwaway folders; the layout and the channel marks are copied, read only
const realLocal = cfg.localDir;
Object.assign(cfg, { clipLibrary: tmp('clips'), reactionLibrary: tmp('rx'), exportsDir: tmp('exports'), dataDir: tmp('data'), localDir: tmp('local') });
for (const f of ['layout.json', 'channels.json']) fs.copyFileSync(path.join(ROOT, 'data', f), path.join(cfg.dataDir, f));
// the text reader: a copy of the built one when there is one (otherwise it is built in the throwaway folder)
fs.mkdirSync(path.join(cfg.localDir, 'bin'), { recursive: true });
for (const f of ['ocr', 'ocr.source-sha1']) if (fs.existsSync(path.join(realLocal, 'bin', f))) fs.copyFileSync(path.join(realLocal, 'bin', f), path.join(cfg.localDir, 'bin', f));

const word = (t, box, c = 0.95) => ({ t, c, box });
const frames = (n, fn) => Array.from({ length: n }, (_, i) => ({ text: fn(i) }));
const N = 16;
const times = Array.from({ length: N }, (_, i) => i);

// ---------------------------------------------------------------- made-up video (ffmpeg draws the words)
const FONT = '/System/Library/Fonts/Supplemental/Arial Bold.ttf';
const noFont = !fs.existsSync(FONT) && 'needs the Arial Bold font that comes with macOS';
const noFfmpeg = [cfg.ffmpeg, cfg.ffprobe].some((cmd) => spawnSync(cmd, ['-version']).error) && 'needs ffmpeg and ffprobe';
// some builds of ffmpeg leave drawtext out; the app works without it, these tests do not
const noDrawtext = !noFfmpeg && !/ drawtext /.test(spawnSync(cfg.ffmpeg, ['-hide_banner', '-filters']).stdout) && 'needs an ffmpeg with the drawtext filter';
// asked this way because swiftc itself opens an install window when the tools are not there
const noSwift = spawnSync('xcode-select', ['-p']).status !== 0 && 'needs the Xcode command line tools (the text reader is written in Swift)';
const noVideo = noFfmpeg || noDrawtext || noFont || noSwift;
const esc = (s) => s.replace(/:/g, '\\:').replace(/'/g, "\\'");
// white with a thin black outline, as such marks are usually drawn
const words = (t, x, y, size, extra = '') => `drawtext=fontfile='${FONT}':text='${esc(t)}':x=${x}:y=${y}:fontsize=${size}:fontcolor=white:borderw=2:bordercolor=black${extra}`;
const MOVING = (secs) => `testsrc2=s=540x960:r=30:d=${secs},hue=h=t*40,rotate=a=0.1*sin(t*2):fillcolor=gray`;
async function make(file, args) {
  const r = await run(cfg.ffmpeg, ['-hide_banner', '-nostdin', '-y', ...args, file]);
  assert.equal(r.code, 0, r.stderr.slice(-800));
  return file;
}
const work = tmp('media');

// ---------------------------------------------------------------- 1. a mark on one clip of a reel
test('the reel is checked clip by clip: same-file clips and holds in a row are one stretch, text screens and reactions are not', () => {
  const project = {
    tracks: [
      {
        type: 'video',
        items: [
          { id: 'a', type: 'clip', src: 'clip:media/a.mp4', clip_id: 'a', in: 0, out: 3, start: 0 },
          { id: 'a2', type: 'freeze', src: 'clip:media/a.mp4', at: 3, dur: 1, start: 3 },
          { id: 'c', type: 'card', text: 'Next', dur: 1, start: 4 },
          { id: 'b', type: 'clip', src: 'clip:media/b.mp4', in: 2, out: 4, start: 5 },
          { id: 'r', type: 'reaction', reaction: '7', kind: 'clip', src: 'rx:clips/7.mp4', in: 0.5, dur: 2, media_dur: 2, start: 7, place: 'after' },
        ],
      },
      { type: 'overlay', items: [{ id: 'o', type: 'reaction', reaction: 'img_x', kind: 'image', src: 'rx:images/x.png', in: 0, dur: 1, start: 1, place: 'over', box: { x: 600, y: 300, w: 420, h: 236 } }] },
    ],
  };
  assert.deepEqual(clipSpans(project, 9), [
    { from: 0, to: 4, src: 'clip:media/a.mp4', clip_id: 'a' },
    { from: 5, to: 7, src: 'clip:media/b.mp4', clip_id: null },
  ]);
  assert.deepEqual(clipSpans(project, 6).at(-1), { from: 5, to: 6, src: 'clip:media/b.mp4', clip_id: null }); // the export is shorter
  const rx = reactionSpans(project, 8.5);
  assert.deepEqual(
    rx.map((r) => [r.item.id, r.start, r.from, r.len]),
    [
      ['r', 7, 0.5, 1.5], // what is left of the file after `in`, and of the export
      ['o', 1, 0, null], // a picture: one frame
    ],
  );
});

// ---------------------------------------------------------------- 2. our own words, by place and time only
test('a rank number on screen does not hide a mark with the same digit; our own words are left out by place and time', () => {
  const layout = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'layout.json'), 'utf8'));
  const project = {
    width: 1080,
    height: 1920,
    tracks: [
      { type: 'video', items: [{ id: 'v1', type: 'clip', src: 'clip:media/a.mp4', in: 0, out: 16, start: 0 }] },
      { type: 'text', items: [{ id: 't1', text: '#1', style: 'rank', start: 0, dur: 16 }, { id: 't2', text: '@unrealshorts', style: 'label', start: 0, dur: 8 }] },
    ],
  };
  const own = ownTextSpans(project, layout, 16);
  assert.equal(own.length, 2);
  const label = own[1].box;
  const inLabel = [label[0] + label[2] * 0.3, label[1] + label[3] * 0.3, label[2] * 0.4, label[3] * 0.3];
  // another creator's handle with a 1 in it, bottom right in every frame; our own label word while it is on screen
  const f = frames(N, () => [word('@daily.fails1', [0.62, 0.9, 0.3, 0.02]), word('@unrealshorts', inLabel)]);
  const kept = dropOwnWords(f, times, own);
  assert.deepEqual(kept[2].text.map((w) => w.t), ['@daily.fails1']); // our label is ours from 0 to 8 s
  assert.deepEqual(kept[12].text.map((w) => w.t), ['@daily.fails1', '@unrealshorts']); // after 8 s it is not on screen, so the word is someone else's
  const v = judgeMarks(groupTexts(kept), null, { times });
  assert.equal(v.status, 'found');
  assert.ok(v.items.some((i) => i.text === '@daily.fails1'));
  // and a short name given to judgeMarks is only ever matched whole: "1" no longer hides "@daily.fails1"
  assert.equal(judgeMarks(groupTexts(frames(N, () => [word('@fails_2021', [0.62, 0.9, 0.3, 0.02])])), null, { ignoreText: ['#2', '#1', 'Unreal Shorts'] }).status, 'found');
  assert.equal(judgeMarks(groupTexts(frames(N, () => [word('Unreal Shorts', [0.1, 0.1, 0.3, 0.02])])), null, { ignoreText: ['Unreal Shorts TV'] }).status, 'none');
});

test("a ranking's title, its list labels and the diary page are ours where and while they are drawn", () => {
  const layout = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'layout.json'), 'utf8'));
  const clip = (id, start) => ({ id, type: 'clip', src: `clip:media/${id}.mp4`, in: 0, out: 4, start, rank_label: `Label of ${id}` });
  const project = {
    width: 1080,
    height: 1920,
    format: 'ranking',
    ranking: { title: 'Worst kitchen fails, ranked', style: 'list', count: 'down' },
    captions: { style: 'diary' },
    tracks: [{ type: 'video', items: [clip('a', 0), clip('b', 4), clip('c', 8)] }],
  };
  const own = ownTextSpans(project, layout, 12);
  assert.equal(own.length, 5); // title, three labels, diary page
  assert.deepEqual([own[0].from, own[0].to], [0, 12]);
  // a countdown: the first clip is number 3, the last row; its label shows from 0 s, the second clip's from 4 s
  const rows = own.slice(1, 4);
  assert.ok(rows[2].box[1] > rows[0].box[1]);
  assert.deepEqual(rows.map((r) => r.from), [8, 4, 0]);
  for (const r of rows) assert.ok(r.box[0] < 0.1 && r.box[0] + r.box[2] < 0.82, JSON.stringify(r.box)); // the list on the left, clear of the buttons
});

// ---------------------------------------------------------------- 3. photos, very short clips, faint words, still cameras
test('a photo is one frame and its words count', () => {
  const one = [{ text: [word('TikTok', [0.04, 0.87, 0.16, 0.04]), word('@daily.fails', [0.04, 0.93, 0.26, 0.04])] }];
  const groups = groupTexts(one, { minFrac: 0 });
  assert.equal(groups.length, 2);
  assert.equal(judgeMarks(groups, null, { times: [0] }).status, 'found');
  assert.equal(groupTexts(frames(N, (i) => (i === 3 ? [word('@once', [0.1, 0.1, 0.1, 0.02])] : []))).length, 0); // one frame of sixteen is not enough
});

test('small unclear words count anywhere when the picture moves around them or shows through them, never on a still scene', () => {
  const w = 96;
  const h = 160;
  // per-pixel change, 0 to 255: a still picture, and the same with the picture changing inside a word's box
  const still = { w, h, std: new Float32Array(w * h), moving: 0, still_scene: true, regions: [] };
  const box = [0.22, 0.48, 0.4, 0.03]; // across the middle
  const through = { ...still, std: new Float32Array(w * h), moving: 0.53, still_scene: false };
  for (let y = Math.floor(box[1] * h); y < Math.ceil((box[1] + box[3]) * h); y++) for (let x = Math.floor(box[0] * w); x < Math.ceil((box[0] + box[2]) * w); x += 4) through.std[y * w + x] = 30;
  const around = { ...still, std: new Float32Array(w * h).fill(40), moving: 0.9, still_scene: false };
  const faint = groupTexts(frames(N, (i) => (i % 4 === 3 ? [] : [word('dailyfailsclub', box)])));
  assert.equal(kindOfText(faint[0]), 'maybe');
  assert.equal(judgeMarks(faint, through).status, 'unsure'); // a faint handle laid across a moving picture
  assert.equal(judgeMarks(faint, around).status, 'unsure');
  assert.equal(judgeMarks(faint, still).status, 'none'); // the same words on a still scene: a sign or a label
  assert.equal(judgeMarks(faint, null).status, 'none'); // nothing to compare: only words near the edge count
});

function stillScene({ w = 96, h = 160, n = 16, shape }) {
  return {
    w,
    h,
    frames: Array.from({ length: n }, (_, k) => {
      const f = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = 120 + ((x * 7 + y) % 13);
      // a person walking across the middle, as in a fixed-camera clip
      for (let y = 60; y < 100; y++) for (let x = 10 + k * 2; x < 30 + k * 2; x++) f[y * w + x] = 40;
      shape(f, w);
      return f;
    }),
  };
}

test('over a still camera, a shape tucked into a corner that stands out is a maybe; lines and shapes that blend in are not', () => {
  const logo = (f, w) => {
    for (let y = 140; y < 152; y++) for (let x = 80; x < 92; x++) f[y * w + x] = y === 140 || y === 151 || x === 80 || x === 91 ? 0 : 255;
  };
  const r = staticRegions(stillScene({ shape: logo }));
  assert.equal(r.still_scene, true);
  assert.equal(r.regions.length, 1);
  assert.equal(judgeMarks([], r).items[0].where, 'bottom right');
  // a table edge running into the bottom corner: a line, part of the room
  const line = (f, w) => {
    for (let x = 70; x < 92; x++) for (let y = 146; y < 149; y++) f[y * w + x] = 30;
  };
  assert.equal(staticRegions(stillScene({ shape: line })).regions.length, 0);
  // a shape in the corner that is hardly brighter or darker than the room around it
  const faint = (f, w) => {
    for (let y = 140; y < 152; y++) for (let x = 80; x < 92; x++) f[y * w + x] = (x + y) % 2 ? 170 : 90;
  };
  assert.equal(staticRegions(stillScene({ shape: faint })).regions.length, 0);
  // the same logo halfway down the side, not in a corner
  const side = (f, w) => {
    for (let y = 74; y < 86; y++) for (let x = 80; x < 92; x++) f[y * w + x] = y === 74 || y === 85 || x === 80 || x === 91 ? 0 : 255;
  };
  assert.equal(staticRegions(stillScene({ shape: side })).regions.length, 0);
});

test('a photo and a clip shorter than 0.6 s are read, every frame they have', { skip: noVideo }, async () => {
  const marks = `${words('TikTok', 30, 850, 40)},${words('@daily.fails', 30, 895, 36)}`;
  const photo = await make(path.join(work, 'photo.jpg'), ['-f', 'lavfi', '-i', `testsrc2=s=540x960:r=1:d=1,${marks}`, '-frames:v', '1', '-q:v', '2']);
  const short = await make(path.join(work, 'short.mp4'), ['-f', 'lavfi', '-i', `${MOVING(0.5)},${marks},format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  const dir = tmp('frames');
  const s = await sampleFrames(short, { dir });
  assert.equal(s.jpgs.length, 15); // 0.5 s at 30 frames a second
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  fs.rmdirSync(dir);
  for (const file of [photo, short]) {
    const v = await checkVideoForMarks(file);
    assert.equal(v.status, 'found', `${path.basename(file)}: ${JSON.stringify(v.items)}`);
    assert.ok(v.items.some((i) => i.text === 'TikTok' && i.sure));
  }
});

// ---------------------------------------------------------------- 4. sure marks, and his own answer
test('camera labels, number plates, shop signs and captions that mention an app are not sure marks', () => {
  const kind = (t, box = [0.04, 0.03, 0.15, 0.02]) => kindOfText(groupTexts(frames(N, () => [word(t, box)]))[0]);
  for (const t of ['CAM01', '7ABC123', 'Pizza4U', 'LATER...']) assert.equal(kind(t), 'maybe', t);
  for (const t of ['Funniest reels of the week', 'When YouTube removes your video']) assert.equal(kind(t, [0.1, 0.12, 0.8, 0.03]), 'caption', t);
  for (const t of ['TikTok', 'Made with CapCut', 'fail.daily', 'El_montanan', '@someone']) assert.equal(kind(t), 'mark', t);
  // a user name made of a word and a number, at the edge of the frame, is still a sure mark;
  // the same letters in the middle of the picture are only a maybe
  assert.equal(kind('Clipsdaily67', [0.14, 0.93, 0.34, 0.025]), 'mark');
  assert.equal(kind('Clipsdaily67', [0.33, 0.45, 0.34, 0.025]), 'maybe');
});

test("his answer in the clip library is found by clip id or by file", () => {
  fs.writeFileSync(
    path.join(cfg.clipLibrary, 'clips.json'),
    JSON.stringify({
      version: 1,
      clips: [
        { id: 'no_by_him', file: 'media/no_by_him.mp4', watermark: { status: 'none', by: 'owner', items: [] } },
        { id: 'no_by_check', file: 'media/no_by_check.mp4', watermark: { status: 'none', by: 'auto', items: [] } },
        { id: 'yes_by_him', file: 'media/yes_by_him.mp4', watermark: { status: 'found', by: 'owner', items: [] } },
      ],
    }),
  );
  const said = ownerSaidNone();
  assert.equal(said({ clip_id: 'no_by_him', src: 'clip:media/no_by_him.mp4' }), true);
  assert.equal(said({ clip_id: null, src: 'clip:media/no_by_him.mp4' }), true); // a cut written by hand has no clip_id
  assert.equal(said({ clip_id: 'no_by_check', src: 'clip:media/no_by_check.mp4' }), false); // only his own word counts
  assert.equal(said({ clip_id: 'yes_by_him', src: 'clip:media/yes_by_him.mp4' }), false);
  assert.equal(said({ clip_id: null, src: 'proj:x/media/x.mp4' }), false);
  fs.rmSync(path.join(cfg.clipLibrary, 'clips.json'));
});

test('the export check finds a mark on one clip of five and on a reaction, and his "No watermark" answer turns only his clip into a note', { skip: noVideo }, async () => {
  // five 2 s clips; only the third (4 s to 6 s) carries another creator's mark: a fifth of the reel
  const mark = `${words('TikTok', 30, 850, 40, ":enable='between(t,4,6)'")},${words('@fails_2021', 30, 895, 36, ":enable='between(t,4,6)'")}`;
  const reel = await make(path.join(cfg.exportsDir, 'reel_20261128_120000.mp4'), ['-f', 'lavfi', '-i', `${MOVING(10)},${mark},format=yuv420p`, '-f', 'lavfi', '-i', 'sine=f=330:d=10:sample_rate=48000', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest']);
  // a reaction clip with its maker's handle, in the reaction library
  fs.mkdirSync(path.join(cfg.reactionLibrary, 'clips'), { recursive: true });
  await make(path.join(cfg.reactionLibrary, 'clips', 'r9.mp4'), ['-f', 'lavfi', '-i', `${MOVING(2)},${words('@meme.page', 250, 890, 36)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  fs.writeFileSync(path.join(cfg.reactionLibrary, 'reactions.json'), JSON.stringify({ items: [{ id: 'r9', name: 'Shocked cat', kind: 'clip', file: 'clips/r9.mp4', when: ['shock'] }] }));
  const project = {
    id: 'reel',
    channel: 'unreal',
    width: 1080,
    height: 1920,
    tracks: [
      { id: 'video', type: 'video', items: [1, 2, 3, 4, 5].map((n) => ({ id: `v${n}`, type: 'clip', src: `clip:media/c${n}.mp4`, clip_id: `c${n}`, in: 0, out: 2, start: (n - 1) * 2 })) },
      { id: 'reactions', type: 'overlay', muted: true, items: [{ id: 'rx', type: 'reaction', reaction: 'r9', kind: 'clip', src: 'rx:clips/r9.mp4', in: 0, dur: 1.5, start: 1, place: 'over', box: { x: 560, y: 300, w: 420, h: 236 } }] },
      { id: 'text', type: 'text', items: [1, 2, 3, 4, 5].map((n) => ({ id: `t${n}`, text: `#${6 - n}`, style: 'rank', start: (n - 1) * 2, dur: 2 })) },
    ],
  };
  const lines = (rep) => [...rep.hard_fails.map((p) => `FIX ${p.message}`), ...rep.warnings.map((p) => `CHECK ${p.message}`), ...rep.info.map((p) => `NOTE ${p.message}`)].join('\n');

  let rep = await checkVideo(reel, { project, save: false });
  let text = lines(rep);
  assert.match(text, /FIX Another creator's mark \(TikTok\) at the bottom left from 0:04 to 0:05\./, text);
  assert.match(text, /FIX Another creator's mark \(@fails_2021\) at the bottom left from 0:04 to 0:05\./, text); // the rank "#3" on screen does not hide it
  assert.match(text, /FIX The reaction Shocked cat at 0:01 carries another creator's mark \(@meme\.page, bottom (centre|right)\)\./, text);
  assert.equal(rep.marks.status, 'found');

  // he said in the clip library that the third clip has no watermark: that clip's marks become a note
  fs.writeFileSync(path.join(cfg.clipLibrary, 'clips.json'), JSON.stringify({ version: 1, clips: [{ id: 'c3', file: 'media/c3.mp4', watermark: { status: 'none', by: 'owner', items: [] } }] }));
  rep = await checkVideo(reel, { project, save: false });
  text = lines(rep);
  assert.doesNotMatch(text, /FIX Another creator's mark/, text);
  assert.match(text, /NOTE The check saw TikTok \(bottom left\) from 0:04 to 0:05, on a clip you said has no watermark\./, text);
  assert.match(text, /FIX The reaction Shocked cat/, text); // a reaction is not his clip: still a must-fix
  const his = rep.marks.items.filter((i) => ['TikTok', '@fails_2021'].includes(i.text));
  assert.equal(his.length, 2);
  assert.ok(his.every((i) => i.owner_said_none));
  fs.rmSync(path.join(cfg.clipLibrary, 'clips.json'));
});

// ---------------------------------------------------------------- 5. under YouTube's buttons: arrows and reactions
const layout = {
  frame: { w: 1080, h: 1920 },
  ui_zones: [
    { name: 'title, channel and description', x: 0, y: 1520, w: 1080, h: 400 },
    { name: 'like, comment and share buttons', x: 880, y: 720, w: 200, h: 1200 },
  ],
  label: { x: 488, y: 1380, w: 780, size: 58 },
  arrow: { length: 230, width: 150, stroke_w: 4, edge_depth: 14 },
};

test('an arrow is checked as it is drawn: from its tip back along its angle, its size a scale', () => {
  const box = arrowBox({ x: 800, y: 1300, angle: 135 }, 1, layout.arrow);
  // the tail (about 963, 1137) runs up and to the right of the tip
  assert.ok(box[0] < 800 && box[0] > 780 && box[0] + box[2] > 960 && box[1] < 1140 && box[1] + box[3] > 1300, JSON.stringify(box));
  const half = arrowBox({ x: 800, y: 1300, angle: 135 }, 0.5, layout.arrow);
  assert.ok(half[2] < box[2] * 0.6);
  const arrow = (keys, size) => ({ tracks: [{ type: 'graphics', items: [{ type: 'arrow', start: 2, dur: 2, ...(size ? { size } : {}), keys }] }] });
  for (const size of [1, 0.8, undefined]) {
    const probs = zoneProblems(arrow([{ t: 0, x: 800, y: 1300, angle: 135 }], size), layout);
    assert.equal(probs.length, 1, `size ${size}`);
    assert.match(probs[0].message, /^Arrow at 0:02 goes under YouTube's like, comment and share buttons/);
  }
  // the same tip pointing the other way: its tail runs down to the left, clear of the buttons
  assert.equal(zoneProblems(arrow([{ t: 0, x: 800, y: 1300, angle: 315 }], 1), layout).length, 0);
  // the second key, at 1 s into the arrow, is the one that goes under
  const moved = zoneProblems(arrow([{ t: 0, x: 500, y: 1000, angle: 135 }, { t: 1, x: 760, y: 1100, angle: 135 }], 1), layout);
  assert.equal(moved.length, 1);
  assert.match(moved[0].message, /^Arrow at 0:03 goes under/);
});

test('a reaction whose sound is off is still drawn, so it is still checked, and it is named as he sees it', () => {
  const rx = { id: 'r1', type: 'reaction', reaction: '244', kind: 'clip', place: 'over', start: 5, dur: 2, box: { x: 640, y: 1000, w: 420, h: 300 } };
  const names = new Map([['244', 'Shocked cat']]);
  for (const muted of [false, true]) {
    const probs = zoneProblems({ tracks: [{ type: 'overlay', ...(muted ? { muted: true } : {}), items: [rx] }] }, layout, names);
    assert.equal(probs.length, 1, `sound ${muted ? 'off' : 'on'}`);
    assert.match(probs[0].message, /^Reaction Shocked cat at 0:05 goes under YouTube's like, comment and share buttons/);
  }
  // a text row switched off is not drawn, so its words are not checked
  assert.equal(zoneProblems({ tracks: [{ type: 'text', muted: true, items: [{ text: 'Off', start: 0, dur: 1, y: 1800 }] }] }, layout).length, 0);
});

// ---------------------------------------------------------------- 6. after the review: reactions, moving words, boxes, our mark
const reportLines = (rep) => [...rep.hard_fails.map((p) => `FIX ${p.message}`), ...rep.warnings.map((p) => `CHECK ${p.message}`), ...rep.info.map((p) => `NOTE ${p.message}`)].join('\n');
const SOUND = (secs) => ['-f', 'lavfi', '-i', `sine=f=330:d=${secs}:sample_rate=48000`];

test("in a reaction's own file only an @handle or an app name is a mark: names, error popups and signs in the joke are not", () => {
  // what the text reader finds in a reaction that shows a flood of Windows error popups: the joke's own words
  const joke = () => [
    word('in_runDialog', [0.79, 0.87, 0.12, 0.025]),
    word('cx_Fi', [0.55, 0.95, 0.05, 0.02]),
    word('Error', [0.44, 0.46, 0.06, 0.03]),
    word('Microsoft Windows', [0.38, 0.6, 0.2, 0.03]),
    word('cx_Freeze: Python error in main script', [0.04, 0.11, 0.5, 0.03]),
  ];
  const groups = groupTexts(frames(8, joke));
  assert.equal(judgeMarks(groups, null).status, 'found'); // in a library clip, in_runDialog would look like a user name
  assert.equal(judgeMarks(groups, null, { strict: true }).status, 'none');
  // another creator's handle and an app name on the same reaction still count
  const marked = groupTexts(frames(8, () => [...joke(), word('@meme.page', [0.3, 0.9, 0.2, 0.02]), word('TikTok', [0.05, 0.05, 0.12, 0.025])]));
  const v = judgeMarks(marked, null, { strict: true });
  assert.equal(v.status, 'found');
  assert.deepEqual(v.items.map((i) => i.text).sort(), ['@meme.page', 'TikTok']);
});

// a fixed camera: a still room, maybe someone moving across it (2 pixels a frame), or a picture that changes
// everywhere; `shape` draws the same thing into every frame
function rxScene({ w = 96, h = 160, n = 16, person = null, moving = false, shape }) {
  return {
    w,
    h,
    frames: Array.from({ length: n }, (_, k) => {
      const f = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = moving ? Math.round(128 + 100 * Math.sin((x + y * 0.5 + k * 7) / 9)) : 120 + ((x * 7 + y) % 13);
      if (person) for (let y = person.y0; y < person.y1; y++) for (let x = person.x0 + k * 2; x < person.x0 + person.w + k * 2; x++) f[y * w + x] = 40;
      shape(f, w, h);
      return f;
    }),
  };
}

test("in a reaction's own file a shape counts only on a picture that moves and only when compact: not on a title card, a still cartoon or a black bar's edge", () => {
  const corner = (f, w) => {
    for (let y = 140; y < 152; y++) for (let x = 80; x < 92; x++) f[y * w + x] = y === 140 || y === 151 || x === 80 || x === 91 ? 0 : 255;
  };
  const barEdge = (f, w, h) => {
    for (let y = 153; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = 0; // a black bar along the bottom
    for (let y = 150; y < 153; y++) for (let x = 30; x < 60; x++) f[y * w + x] = 255; // a bright strip of the picture just above it
  };
  const scenes = {
    avatar: rxScene({ person: { x0: 6, w: 24, y0: 20, y1: 120 }, shape: corner }), // people moving about, a creator's avatar in the corner
    card: rxScene({ shape: corner }), // a title card, nothing moves, art in its corner
    cartoon: rxScene({ person: { x0: 10, w: 20, y0: 60, y1: 100 }, shape: corner }), // little moves, shoes in the corner
    bar: rxScene({ moving: true, shape: barEdge }), // a moving picture over a black bar
  };
  const v = {};
  for (const [name, g] of Object.entries(scenes)) {
    const st = staticRegions(g);
    assert.equal(st.regions.length, 1, name); // each has a shape that stays put
    assert.equal(judgeMarks([], st).status, 'unsure', name); // which a library clip reports as a maybe
    v[name] = judgeMarks([], st, { strict: true });
  }
  assert.equal(v.avatar.status, 'unsure');
  assert.equal(describeMarks(v.avatar.items), 'a small logo (bottom right)');
  for (const name of ['card', 'cartoon', 'bar']) assert.equal(v[name].status, 'none', name);
});

test('a reaction whose own words are the joke adds nothing to the report (error popups)', { skip: noVideo }, async () => {
  const pop = (t, x, y, size) => `drawbox=x=${x - 8}:y=${y - 8}:w=${Math.round(t.length * size * 0.62) + 16}:h=${size + 16}:color=0xECE9D8:t=fill,drawtext=fontfile='${FONT}':text='${esc(t)}':x=${x}:y=${y}:fontsize=${size}:fontcolor=black`;
  fs.mkdirSync(path.join(cfg.reactionLibrary, 'clips'), { recursive: true });
  const popups = await make(path.join(cfg.reactionLibrary, 'clips', 'popups.mp4'), ['-f', 'lavfi', '-i', `color=c=0x00FF00:s=960x540:r=30:d=3,${pop('cx_Freeze: Python error in main script', 40, 60, 22)},${pop('Error', 420, 250, 26)},${pop('Microsoft Windows', 360, 320, 20)},${pop('in_runDialog', 760, 470, 18)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  fs.writeFileSync(path.join(cfg.reactionLibrary, 'reactions.json'), JSON.stringify({ items: [{ id: 'popups', name: 'Windows error popups flood', kind: 'clip', file: 'clips/popups.mp4', when: ['error'] }] }));
  // read with a library clip's rules, "in_runDialog" in the popups looks like a user name
  assert.equal((await checkVideoForMarks(popups, { count: 8 })).status, 'found');
  const reel = await make(path.join(work, 'popups_reel.mp4'), ['-f', 'lavfi', '-i', `${MOVING(8)},format=yuv420p`, ...SOUND(8), '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest']);
  const project = {
    id: 'popups',
    channel: 'unreal',
    width: 1080,
    height: 1920,
    tracks: [
      {
        id: 'video',
        type: 'video',
        items: [
          { id: 'v1', type: 'clip', src: 'clip:media/c1.mp4', in: 0, out: 5, start: 0 },
          { id: 'r1', type: 'reaction', reaction: 'popups', kind: 'clip', src: 'rx:clips/popups.mp4', in: 0, dur: 3, media_dur: 3, start: 5, place: 'after' },
        ],
      },
    ],
  };
  const rep = await checkVideo(reel, { project, save: false });
  const text = reportLines(rep);
  assert.doesNotMatch(text, /The reaction/, text);
  assert.equal(rep.marks.items.filter((i) => i.reaction).length, 0, text);
});

test('small words that move with a person are not a mark; a faint handle that stays put across the middle still is (a name on an apron)', () => {
  // where the text reader sees a name on a cook's apron in 13 of 16 frames (pixels of 720 x 1280)
  const seen = { 1: [328, 578, 62, 24], 2: [336, 580, 54, 22], 3: [342, 580, 58, 18], 4: [348, 582, 60, 28], 5: [356, 588, 58, 22], 6: [362, 586, 60, 26], 7: [362, 584, 62, 22], 10: [364, 580, 60, 22], 11: [368, 582, 62, 24], 12: [381, 581, 61, 27], 13: [398, 586, 58, 22], 14: [414, 588, 54, 16], 15: [378, 620, 63, 22] };
  const at = (i) => [seen[i][0] / 720, seen[i][1] / 1280, seen[i][2] / 720, seen[i][3] / 1280];
  const apron = groupTexts(frames(N, (i) => (seen[i] ? [word('Marlek', at(i))] : [])));
  assert.equal(kindOfText(apron[0]), 'maybe');
  const place = apron[0].places[0];
  // the picture changes inside the words' box (the apron moves) and a little around it
  const w = 96;
  const h = 160;
  const moving = { w, h, std: new Float32Array(w * h).fill(15), moving: 0.68, still_scene: false, regions: [] };
  const [bx, by, bw, bh] = place.box;
  for (let y = Math.floor(by * h); y < Math.ceil((by + bh) * h); y++) for (let x = Math.floor(bx * w); x < Math.ceil((bx + bw) * w); x++) moving.std[y * w + x] = 30;
  assert.equal(judgeMarks(apron, moving).status, 'none');
  assert.ok(place.steady < 0.5, JSON.stringify(place)); // because it drifts about 80 pixels across the frame
  // a faint handle laid over the same picture, on the same spot in every frame it is read
  const faint = groupTexts(frames(N, (i) => (seen[i] ? [word('dailyfailsclub', place.box)] : [])));
  assert.equal(faint[0].places[0].steady, 1);
  assert.equal(judgeMarks(faint, moving).status, 'unsure');
});

test('on real video, words drifting with the picture give nothing and a faint handle that stays put across the middle gives a maybe', { skip: noVideo }, async () => {
  const BIG = (secs) => `testsrc2=s=720x1280:r=30:d=${secs},hue=h=t*40,rotate=a=0.1*sin(t*2):fillcolor=gray`;
  const faint = await make(path.join(work, 'faint.mp4'), ['-f', 'lavfi', '-i', `${BIG(5)},drawtext=fontfile='${FONT}':text='dailyfailsclub':x=160:y=620:fontsize=44:fontcolor=white:alpha=0.4,format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  const drift = await make(path.join(work, 'drift.mp4'), ['-f', 'lavfi', '-i', `${BIG(5)},${words('Marlek', '300+18*t', '580+4*t', 28)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  const f = await checkVideoForMarks(faint);
  assert.ok(f.items.some((i) => i.text === 'dailyfailsclub' && !i.sure), JSON.stringify(f.items));
  const d = await checkVideoForMarks(drift);
  assert.ok(!d.items.some((i) => /marlek/i.test(i.text)), JSON.stringify(d.items));
});

test('a reaction over the clip with no box of its own is still one of the reel\'s reactions', () => {
  const project = {
    tracks: [
      { type: 'video', items: [{ id: 'v1', type: 'clip', src: 'clip:media/c1.mp4', in: 0, out: 8, start: 0 }] },
      { type: 'overlay', items: [{ id: 'o1', type: 'reaction', reaction: 'nb9', kind: 'clip', src: 'rx:clips/nb9.mp4', in: 0, dur: 3, media_dur: 3, start: 3, place: 'over', mw: 16, mh: 9 }] },
    ],
  };
  assert.deepEqual(reactionSpans(project, 8).map((r) => [r.item.id, r.start, r.from, r.len]), [['o1', 3, 0, 3]]);
});

test('a reaction with no box is checked in its own file, and its words are not read as part of the clip where the export draws it', { skip: noVideo }, async () => {
  const layout = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'layout.json'), 'utf8'));
  fs.mkdirSync(path.join(cfg.reactionLibrary, 'clips'), { recursive: true });
  const rxFile = await make(path.join(cfg.reactionLibrary, 'clips', 'nb9.mp4'), ['-f', 'lavfi', '-i', `testsrc2=s=960x540:r=30:d=3,hue=h=t*40,rotate=a=0.1*sin(t*2):fillcolor=gray,${words('@meme.page', 60, 420, 80)},format=yuv420p`, '-c:v', 'libx264', '-preset', 'ultrafast']);
  fs.writeFileSync(path.join(cfg.reactionLibrary, 'reactions.json'), JSON.stringify({ items: [{ id: 'nb9', name: 'Shocked cat', kind: 'clip', file: 'clips/nb9.mp4', when: ['shock'] }] }));
  const project = {
    id: 'nobox',
    channel: 'oops',
    format: 'oops_diary',
    width: 1080,
    height: 1920,
    tracks: [
      { id: 'video', type: 'video', items: [{ id: 'v1', type: 'clip', src: 'clip:media/c1.mp4', clip_id: 'c1', in: 0, out: 8, start: 0 }] },
      { id: 'reactions', type: 'overlay', items: [{ id: 'o1', type: 'reaction', reaction: 'nb9', kind: 'clip', src: 'rx:clips/nb9.mp4', in: 0, dur: 3, media_dur: 3, start: 3, place: 'over', mw: 16, mh: 9 }] },
    ],
  };
  // the reel as server/editor/export.js draws it: the reaction in a white frame at the default box, from 3 s to 6 s
  const box = defaultBox(layout, 16, 9, undefined, project);
  const reel = await make(path.join(work, 'nobox_reel.mp4'), [
    '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=8,hue=h=t*40,rotate=a=0.1*sin(t*2):fillcolor=gray', '-i', rxFile, ...SOUND(8),
    '-filter_complex', `[1:v]scale=${box.w}:${box.h},pad=${box.w + 12}:${box.h + 12}:6:6:color=white,setpts=PTS+3/TB[r];[0:v][r]overlay=${box.x - 6}:${box.y - 6}:enable='between(t,3,6)',format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest',
  ]);
  // he said in the clip library that the clip itself has no watermark: that must not clear the reaction's mark
  fs.writeFileSync(path.join(cfg.clipLibrary, 'clips.json'), JSON.stringify({ version: 1, clips: [{ id: 'c1', file: 'media/c1.mp4', watermark: { status: 'none', by: 'owner', items: [] } }] }));
  const rep = await checkVideo(reel, { project, save: false });
  const text = reportLines(rep);
  assert.match(text, /FIX The reaction Shocked cat at 0:03 carries another creator's mark \(@meme\.page, bottom (left|centre)\)\./, text);
  assert.doesNotMatch(text, /The check saw @meme\.page/, text);
  assert.equal(rep.marks.status, 'found');
  fs.rmSync(path.join(cfg.clipLibrary, 'clips.json'));
});

test('our own mark is left out where the format draws it: centred under the title in a ranking, top left in a diary reel', () => {
  const layout = JSON.parse(fs.readFileSync(path.join(cfg.dataDir, 'layout.json'), 'utf8'));
  assets.layout = layout; // markBox (web/editor/overlays.js) reads the layout the page has loaded
  for (const format of ['ranking', 'oops_diary']) {
    const project = { width: 1080, height: 1920, format, channel: 'unreal', tracks: [] };
    const [x, y, w, h] = ownMark(layout, project).boxes[0].map((v, i) => v * (i % 2 ? 1920 : 1080));
    const m = markBox(project); // where drawMark puts the logo and the name
    assert.ok(x <= m.x && y <= m.y && x + w >= m.x + m.w && y + h >= m.y + m.h, `${format}: left out ${JSON.stringify([x, y, w, h])}, drawn ${JSON.stringify(m)}`);
    if (format === 'ranking') assert.ok(Math.abs(x + w / 2 - 540) < 1 && y > 300, `centred under the title: ${JSON.stringify([x, y, w, h])}`);
    else assert.ok(x < 200 && y < 300, `top left: ${JSON.stringify([x, y, w, h])}`);
  }
});
