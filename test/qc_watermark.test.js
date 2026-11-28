// The watermark reader's judgement, on made-up word lists and made-up grey frames (no video, no text reader).
import assert from 'node:assert/strict';
import test from 'node:test';
import { clusterPlaces, describeMarks, groupTexts, handleLike, judgeMarks, kindOfText, normText, sameText, staticRegions, where } from '../server/qc/watermark.js';

const word = (t, box, c = 0.9) => ({ t, c, box });
const frames = (n, fn) => Array.from({ length: n }, (_, i) => ({ text: fn(i) }));

test('words are tidied and small reading slips still match', () => {
  assert.equal(normText('  @Fail.Daily_TV!! '), '@fail.daily_tv');
  assert.equal(normText('"TikTok"'), 'tiktok');
  assert.ok(sameText('@el_hovakimyan', '@el_hovakimyam'));
  assert.ok(!sameText('cat', 'cut'));
  assert.ok(!sameText('@someone', '@another'));
});

test('handles and handle-like names', () => {
  assert.ok(handleLike('@john'));
  assert.ok(handleLike('El_hovakimyan'));
  assert.ok(handleLike('fail.daily'));
  assert.ok(!handleLike('Hello'));
  assert.ok(!handleLike('12:30'));
  assert.ok(!handleLike('Wait for it'));
});

test('a mark that jumps between two places is one mark, seen in both', () => {
  const N = 16;
  const f = frames(N, (i) => [word('@fail.daily_tv', i < 8 ? [0.05, 0.1, 0.25, 0.02] : [0.7, 0.85, 0.25, 0.02])]);
  const groups = groupTexts(f);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].frames, 16);
  assert.equal(groups[0].places.length, 2);
  assert.equal(groups[0].stable, true);
  assert.equal(kindOfText(groups[0]), 'mark');
  const v = judgeMarks(groups, null, { times: Array.from({ length: N }, (_, i) => i) });
  assert.equal(v.status, 'found');
  assert.equal(v.items[0].where, 'top left, then bottom right');
  assert.deepEqual(v.items[0].seen, [0, 15]);
  assert.equal(describeMarks(v.items), '@fail.daily_tv (top left, then bottom right)');
});

test('words seen in only a few frames, words that move with the picture, and big captions are not marks', () => {
  const N = 16;
  const rare = groupTexts(frames(N, (i) => (i < 3 ? [word('@brief', [0.1, 0.1, 0.1, 0.02])] : [])));
  assert.equal(rare.length, 0);
  // printed on a T-shirt: it goes wherever the person goes
  const moving = groupTexts(frames(N, (i) => [word('JACK DANIELS', [0.08 * (i % 10), 0.2 + 0.06 * ((i * 3) % 10), 0.1, 0.02])]));
  assert.equal(moving.length, 1);
  assert.equal(moving[0].stable, false);
  assert.equal(kindOfText(moving[0]), null);
  const cap = groupTexts(frames(N, () => [word('Wait for the end', [0.2, 0.2, 0.6, 0.06])]));
  assert.equal(kindOfText(cap[0]), 'caption');
  const v = judgeMarks(cap, null);
  assert.equal(v.status, 'none');
  assert.equal(v.captions[0].text, 'Wait for the end');
});

test('unclear small words count only near the edge and for most of the video', () => {
  const N = 16;
  const edge = groupTexts(frames(N, () => [word('minutebuzz', [0.02, 0.9, 0.15, 0.02])]));
  assert.equal(kindOfText(edge[0]), 'maybe');
  assert.equal(judgeMarks(edge, null).status, 'unsure');
  const middle = groupTexts(frames(N, () => [word('Neemsi', [0.45, 0.45, 0.08, 0.02])]));
  assert.equal(judgeMarks(middle, null).status, 'none'); // text on an apron in the middle of the picture
  const short = groupTexts(frames(N, (i) => (i < 8 ? [word('minutebuzz', [0.02, 0.9, 0.15, 0.02])] : [])));
  assert.equal(judgeMarks(short, null).status, 'none'); // only half the video
});

test('our own mark and channel name are left out', () => {
  const N = 16;
  const ours = groupTexts(frames(N, () => [word('Unreal Shorts TV', [0.05, 0.1, 0.3, 0.02]), word('@other_page', [0.6, 0.9, 0.3, 0.02])]));
  const v = judgeMarks(ours, null, { ignoreText: ['Unreal Shorts TV'] });
  assert.equal(v.items.length, 1);
  assert.equal(v.items[0].text, '@other_page');
  const v2 = judgeMarks(ours, null, { ignore: [[0, 0.85, 1, 0.15]], ignoreText: ['Unreal Shorts TV'] });
  assert.equal(v2.status, 'none');
});

test('places are grouped by where they are on the frame', () => {
  const hits = [
    { f: 0, box: [0.1, 0.1, 0.1, 0.02] },
    { f: 1, box: [0.11, 0.1, 0.1, 0.02] },
    { f: 2, box: [0.7, 0.9, 0.1, 0.02] },
  ];
  const p = clusterPlaces(hits);
  assert.equal(p.length, 2);
  assert.equal(p[0].frames, 2);
  assert.equal(where([0.0, 0.0, 0.1, 0.1]), 'top left');
  assert.equal(where([0.45, 0.45, 0.1, 0.1]), 'centre');
  assert.equal(where([0.45, 0.9, 0.1, 0.05]), 'bottom centre');
});

// ---------------------------------------------------------------- still shapes on made-up grey frames
function greyFrames({ w = 96, h = 160, n = 16, logo = true, still = false }) {
  return {
    w,
    h,
    frames: Array.from({ length: n }, (_, k) => {
      const f = new Uint8Array(w * h);
      // a smooth picture that keeps changing (like a moving camera), or one that stays still
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = still ? 120 + ((x * 7 + y) % 13) : Math.round(128 + 100 * Math.sin((x + y * 0.5 + k * 7) / 9));
      if (logo) {
        // a solid white square with a black ring, in the top left corner, the same in every frame
        for (let y = 4; y < 14; y++) for (let x = 4; x < 14; x++) f[y * w + x] = y === 4 || y === 13 || x === 4 || x === 13 ? 0 : 255;
      }
      return f;
    }),
  };
}

test('a logo that stays put is found over a changing picture and in the corner of a still one; a still picture without one gives nothing', () => {
  const moving = staticRegions(greyFrames({}));
  assert.equal(moving.still_scene, false);
  assert.equal(moving.regions.length, 1);
  const [x, y, w, h] = moving.regions[0].box;
  assert.ok(x < 0.1 && y < 0.1 && w < 0.2 && h < 0.12, JSON.stringify(moving.regions[0]));
  const v = judgeMarks([], moving);
  assert.equal(v.status, 'unsure');
  assert.equal(v.items[0].kind, 'logo');
  assert.equal(judgeMarks([], moving, { logos: false }).status, 'none');

  const noLogo = staticRegions(greyFrames({ logo: false }));
  assert.equal(noLogo.regions.length, 0);
  const still = staticRegions(greyFrames({ still: true }));
  assert.equal(still.still_scene, true);
  assert.equal(still.regions.length, 1); // tucked into the corner and standing out: a maybe, not "No watermark"
  assert.equal(judgeMarks([], still).status, 'unsure');
  assert.equal(staticRegions(greyFrames({ still: true, logo: false })).regions.length, 0);
});
