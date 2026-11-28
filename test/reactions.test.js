// Reactions: placement, trimming, switching over and after, ranking and picking. Run with: node --test
import assert from 'node:assert/strict';
import test from 'node:test';
import * as M from '../web/editor/model.js';
import { pickPairSound, pickReactions, rankReactions } from '../web/editor/rank.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg || ''} expected ${b}, got ${a}`);

function project() {
  const p = {
    width: 1080,
    height: 1920,
    fps: 30,
    tracks: [
      { id: 'video', type: 'video', items: [
        { id: 'v1', type: 'clip', src: 'yt:a.mp4', in: 0, out: 4, srcDur: 10, start: 0 },
        { id: 'v2', type: 'clip', src: 'yt:b.mp4', in: 0, out: 3, srcDur: 3, start: 0 },
      ] },
      { id: 'sfx', type: 'audio', role: 'sfx', items: [{ id: 's1', type: 'audio', src: 'sfx:x.mp3', sound: 'x.mp3', start: 2.5, in: 0, out: 0.5, pair_of: 'r1' }] },
    ],
  };
  M.normalizeProject(p);
  M.packVideo(p);
  M.overlayTrack(p).items.push({ id: 'r1', type: 'reaction', reaction: '014', kind: 'clip', src: 'rx:clips/014.mp4', media_dur: 2, media_has_audio: true, in: 0, dur: 1.5, start: 2.5, place: 'over', box: { x: 600, y: 500, w: 400, h: 225 }, sound: false, pair: 's1' });
  return p;
}
const item = (p, id) => M.findItem(p, id).item;

test('old projects get the reactions and arrows tracks, right after the video', () => {
  const p = project();
  assert.deepEqual(p.tracks.map((t) => t.type), ['video', 'overlay', 'graphics', 'audio']);
  M.normalizeProject(p);
  assert.equal(p.tracks.length, 4, 'running it again adds nothing');
});

test('a reaction holds its last frame when it lasts longer than its clip, and trims like a clip', () => {
  const p = project();
  const r = item(p, 'r1');
  near(M.reactionMediaTime(r, 2.5), 0);
  near(M.reactionMediaTime(r, 3.0), 0.5);
  M.trimEdge(r, 'r', 2); // 3.5 s long, the clip has 2 s
  near(r.dur, 3.5);
  near(M.reactionMediaTime(r, 5.5), 2 - 1 / 30, 'the last frame, held');
  M.trimEdge(r, 'l', 0.5);
  near(r.in, 0.5);
  near(r.start, 3);
  near(r.dur, 3);
  assert.equal(M.reactionAudio(r), null, 'sound off: none of its own sound plays');
  r.sound = true;
  near(M.reactionAudio(r).out - M.reactionAudio(r).in, 1.5, 'its sound stops where the clip ends');
});

test('switching a reaction to after the clip puts it full screen after that clip, with its sound', () => {
  const p = project();
  M.switchPlace(p, 'r1', 'after');
  const v = M.videoTrack(p).items;
  assert.deepEqual(v.map((x) => x.id), ['v1', 'r1', 'v2']);
  near(item(p, 'r1').start, 4);
  near(item(p, 'v2').start, 5.5, 'the next clip waits for it');
  near(item(p, 's1').start, 4, 'the paired sound came with it');
  assert.equal(M.overlayTrack(p).items.length, 0);
  M.switchPlace(p, 'r1', 'over');
  assert.deepEqual(M.videoTrack(p).items.map((x) => x.id), ['v1', 'v2']);
  near(item(p, 'r1').start, 2.5, 'back over the end of the clip it followed');
  assert.deepEqual(item(p, 'r1').box, { x: 600, y: 500, w: 400, h: 225 }, 'and in its old box');
  near(item(p, 's1').start, 2.5);
});

test('a new picture of another shape keeps the width and the corner of the box', () => {
  const box = { x: 600, y: 1200, w: 400, h: 225 }; // bottom right
  assert.deepEqual(M.refitBox(box, 1920, 800), { x: 600, y: 1258, w: 400, h: 167 });
  assert.equal(M.nearestCorner({ x: 40, y: 200, w: 400, h: 225 }), 'top-left');
});

test('arrow keys: positions in between are interpolated, angles take the short way round', () => {
  const a = { type: 'arrow', start: 1, dur: 2, keys: [{ t: 0, x: 100, y: 100, angle: 350 }, { t: 1, x: 200, y: 300, angle: 10 }] };
  const m = M.arrowAt(a, 1.5);
  near(m.x, 150);
  near(m.y, 200);
  near(m.angle, 360);
  M.setArrowKey(a, 2.5, { x: 400, y: 400 });
  assert.equal(a.keys.length, 3);
  M.trimEdge(a, 'l', 0.5);
  near(a.keys[0].t, -0.5, 'keys stay on the same moment when the head is trimmed');
});

const RX = [
  { id: 'a', kind: 'clip', place: 'both', score: 80, when: ['Fail aftermath', 'Laugh'] },
  { id: 'b', kind: 'image', place: 'both', score: 85, when: ['Fail aftermath', 'Shock'] },
  { id: 'c', kind: 'clip', place: 'after', score: 89, when: ['Fail aftermath', 'Laugh', 'Mock sadness'] },
  { id: 'd', kind: 'clip', place: 'over', score: 70, when: ['Waiting'] },
  { id: 'e', kind: 'clip', place: 'both', score: 75, when: ['Suspicious'] },
];

test('replacements: only items whose place allows the slot, most shared tags first, then score', () => {
  const r = rankReactions({ reactions: RX, slot: { when: ['Fail aftermath', 'Laugh'] }, current: 'a', place: 'over' });
  assert.deepEqual(r.map((x) => `${x.id}:${x.tier}`), ['b:fits', 'e:other', 'd:other'], 'no shared tags: by score');
  const after = rankReactions({ reactions: RX, slot: { when: ['Fail aftermath', 'Laugh'] }, current: 'a', place: 'after' });
  assert.equal(after[0].id, 'c', 'c shares the most tags with the moment and with a');
  assert.ok(!after.some((x) => x.id === 'd'), 'an over-only reaction is never offered after the clip');
});

test('auto-pick is sparing: nothing is offered when the moment does not fit', () => {
  assert.deepEqual(pickReactions({ reactions: RX, when: ['Crazy good'], place: 'over' }), []);
  assert.deepEqual(pickReactions({ reactions: RX, when: ['Fail aftermath', 'Laugh'], place: 'after' }).map((x) => x.id), ['c', 'a'], 'b shares one tag only; of the two that fit, the higher score comes first');
});

test('a silent reaction gets the best fitting sound effect, never music', () => {
  const sounds = [
    { file: 'boom.mp3', kind: 'sfx', score: 95, when: ['Shock', 'Disappointment'] },
    { file: 'bed.mp3', kind: 'music', score: 99, when: ['Shock'] },
    { file: 'laugh.mp3', kind: 'sfx', score: 74, when: ['Laugh'] },
  ];
  assert.equal(pickPairSound({ sounds, when: ['Shock', 'Disappointment'] }).file, 'boom.mp3');
  assert.equal(pickPairSound({ sounds, when: ['Shock'] }), null, 'one shared tag is not a match');
  assert.equal(pickPairSound({ sounds, when: ['Crazy good'], reactionWhen: ['Laugh'] }).file, 'laugh.mp3', 'falls back to the reaction tags');
});

test('ranking numbers come from the clip order and stay right after edits', () => {
  const p = project();
  p.ranking = { title: 'Best fails', style: 'big', count: 'down' };
  // counting down, one number more than there are clips, never reached (owner, 29 Nov 2026): 3, 2 for two clips
  assert.deepEqual(M.rankEntries(p).map((e) => `${e.id}:${e.n}`), ['v1:3', 'v2:2']);
  M.switchPlace(p, 'r1', 'after'); // a full-screen reaction after v1 belongs to v1's entry
  const [a, b] = M.rankEntries(p);
  near(a.end, b.start);
  near(b.start, 5.5);
  assert.equal(M.rankEntryAt(p, 4.5).n, 3, 'during the reaction after v1, still #3');
  M.editVideo(p, true, () => M.videoTrack(p).items.reverse());
  assert.deepEqual(M.rankEntries(p).map((e) => `${e.id}:${e.n}`), ['v2:3', 'v1:2'], 'reordered: renumbered');
  p.ranking.tease = false;
  assert.deepEqual(M.rankEntries(p).map((e) => e.n), [2, 1], 'tease off: down to 1');
  p.ranking.count = 'up';
  assert.equal(M.rankEntries(p)[0].n, 1);
});
