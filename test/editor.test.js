// Timeline rules and sound ranking. Run with: node --test
import assert from 'node:assert/strict';
import test from 'node:test';
import * as M from '../web/editor/model.js';
import { fit, rankAlternatives } from '../web/editor/rank.js';
import { diffAgainstBaseline, summarise } from '../server/editor/learn.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg || ''} expected ${b}, got ${a}`);

function project() {
  const p = {
    width: 1080,
    height: 1920,
    fps: 30,
    tracks: [
      {
        id: 'video',
        type: 'video',
        items: [
          { id: 'v1', type: 'clip', src: 'clip:a.mp4', in: 2, out: 5, srcDur: 10, start: 0 },
          { id: 'v2', type: 'freeze', src: 'clip:a.mp4', at: 5, dur: 2, start: 0 },
          { id: 'v3', type: 'clip', src: 'clip:b.mp4', in: 0, out: 4, srcDur: 4, start: 0 },
        ],
      },
      { id: 'text', type: 'text', items: [{ id: 't1', type: 'text', start: 5.5, dur: 1, text: 'hi' }] },
      {
        id: 'sfx',
        type: 'audio',
        role: 'sfx',
        items: [
          { id: 's1', type: 'audio', sound: 'boom.mp3', src: 'sfx:boom.mp3', start: 1, in: 0, out: 1, srcDur: 2 }, // on v1
          { id: 's2', type: 'audio', sound: 'pipe.mp3', src: 'sfx:pipe.mp3', start: 6, in: 0, out: 1, srcDur: 3 }, // on v3
        ],
      },
      { id: 'music', type: 'audio', role: 'music', items: [{ id: 'm1', type: 'audio', sound: 'bed.mp3', src: 'sfx:bed.mp3', start: 0, in: 0, out: 9, srcDur: 60, fit_video: true }] },
    ],
  };
  M.packVideo(p);
  return p;
}
const item = (p, id) => M.findItem(p, id).item;

test('the video track packs end to end and gives the total length', () => {
  const p = project();
  assert.deepEqual(M.videoTrack(p).items.map((i) => i.start), [0, 3, 5]);
  near(M.totalDuration(p), 9);
  assert.equal(M.videoItemAt(p, 3.5).id, 'v2');
  assert.equal(M.videoItemAt(p, 9).id, 'v3', 'the very end still shows the last item');
});

test('shortening a clip at its end pulls later sounds and words with their clips', () => {
  const p = project();
  M.editVideo(p, true, () => M.trimEdge(item(p, 'v1'), 'r', -1));
  near(item(p, 'v3').start, 4);
  near(item(p, 's1').start, 1, 'a sound on the trimmed clip stays');
  near(item(p, 't1').start, 4.5, 'text on the hold moves with it');
  near(item(p, 's2').start, 5, 'a sound on the next clip moves with it');
  near(item(p, 'm1').out, 8, 'music that spans the video is refitted');
});

test('cutting the head of a clip keeps a sound on the same moment of the footage', () => {
  const p = project();
  M.editVideo(p, true, (headTrim) => headTrim.set('v1', M.trimEdge(item(p, 'v1'), 'l', 0.4)));
  near(item(p, 'v1').in, 2.4);
  near(item(p, 's1').start, 0.6, 'the sound was 1.0 s into the clip, now 0.6 s');
  near(item(p, 's2').start, 5.6);
});

test('with linking off, other tracks stay where they are', () => {
  const p = project();
  M.editVideo(p, false, () => M.trimEdge(item(p, 'v1'), 'r', -1));
  near(item(p, 's2').start, 6);
  near(item(p, 't1').start, 5.5);
});

test('reordering clips carries their sounds', () => {
  const p = project();
  M.editVideo(p, true, () => {
    const v = M.videoTrack(p);
    v.items.unshift(v.items.pop()); // v3 first
  });
  assert.deepEqual(M.videoTrack(p).items.map((i) => i.id), ['v3', 'v1', 'v2']);
  near(item(p, 's2').start, 1, 'was 1.0 s into v3');
  near(item(p, 's1').start, 5, 'was 1.0 s into v1, which now starts at 4');
});

test('trims stop at the ends of the source and at the minimum length', () => {
  const p = project();
  assert.equal(M.trimEdge(item(p, 'v1'), 'r', 99), 5, 'cannot run past the 10 s source');
  assert.equal(M.trimEdge(item(p, 'v1'), 'l', -99), -2, 'cannot start before 0');
  const s = item(p, 's1');
  M.trimEdge(s, 'l', 0.3); // cutting the head of a sound keeps the rest in place
  near(s.in, 0.3);
  near(s.start, 1.3);
  M.trimEdge(s, 'r', 99);
  near(s.out, 2);
  const f = item(p, 'v2');
  M.trimEdge(f, 'r', -99);
  near(f.dur, M.MIN_LEN);
});

test('framing: cover crop, and an eased move between two crops', () => {
  assert.deepEqual(M.coverRect(1920, 1080, 1080, 1920), [656.25, 0, 607.5, 1080]);
  assert.deepEqual(M.coverRect(1080, 1920, 1080, 1920), [0, 0, 1080, 1920]);
  const it = { view: { from: [0, 0, 1000, 1000], to: [100, 100, 800, 800] } };
  assert.deepEqual(M.viewRect(it, 1920, 1080, 0, 1080, 1920), [0, 0, 1000, 1000]);
  assert.deepEqual(M.viewRect(it, 1920, 1080, 1, 1080, 1920), [100, 100, 800, 800]);
  assert.deepEqual(M.viewRect(it, 1920, 1080, 0.5, 1080, 1920), [50, 50, 900, 900]);
  assert.equal(M.viewMoves(it), true);
  assert.equal(M.viewMoves({ view: { from: [0, 0, 5, 5], to: [0, 0, 5, 5] } }), false);
});

test('captions follow their voice line and are trimmed with it', () => {
  const p = project();
  p.tracks.push({
    id: 'voice',
    type: 'audio',
    role: 'voice',
    items: [{ id: 'n1', type: 'audio', src: 'clip:l.wav', start: 2, in: 0.5, out: 1.5, caption: { group: 1, words: [{ w: 'early', s: 0.1, e: 0.3 }, { w: 'kept', s: 0.6, e: 0.9 }, { w: 'late', s: 1.7, e: 1.9 }] } }],
  });
  const words = M.captionWords(p);
  assert.deepEqual(words.map((w) => w.w), ['kept']);
  near(words[0].t0, 2.1);
  const same = M.retimeCaption({ words: [{ w: 'a', s: 0, e: 1 }, { w: 'b', s: 1, e: 2 }] }, 'x y', [0, 2]);
  assert.deepEqual(same.words, [{ w: 'x', s: 0, e: 1 }, { w: 'y', s: 1, e: 2 }], 'same word count keeps each time');
  const more = M.retimeCaption({ words: [{ w: 'a', s: 0, e: 2 }] }, 'one two three', [0, 2]);
  assert.equal(more.words.length, 3);
  near(more.words[0].s, 0);
  assert.ok(more.words[2].e <= 2 + 1e-9);
});

const SOUNDS = [
  { file: 'boom.mp3', kind: 'sfx', score: 95, when: ['Shock', 'Disappointment'] },
  { file: 'pipe.mp3', kind: 'sfx', score: 92, when: ['Fall', 'Crash'] },
  { file: 'alert.mp3', kind: 'sfx', score: 83, when: ['Shock', 'Reveal'] },
  { file: 'bonk.mp3', kind: 'sfx', score: 74, when: ['Impact'] },
  { file: 'new.mp3', kind: 'sfx', score: 100, when: [] },
  { file: 'bed.mp3', kind: 'music', score: 84, when: ['Funny Background Music'] },
];

test('ranking: the picker\'s runners-up first, then sounds that fit, then the rest, untagged last', () => {
  const slot = { when: ['Shock'], alts: [{ sound: 'bonk.mp3', why: 'a light bonk' }] };
  const r = rankAlternatives({ sounds: SOUNDS, kind: 'sfx', slot, current: 'boom.mp3', learned: null });
  assert.deepEqual(r.map((x) => `${x.file}:${x.tier}`), ['bonk.mp3:next', 'alert.mp3:fits', 'pipe.mp3:other', 'new.mp3:untagged']);
  assert.equal(r[0].why, 'a light bonk');
  assert.ok(!r.some((x) => x.file === 'boom.mp3'), 'the sound already in place is left out');
  assert.ok(!r.some((x) => x.file === 'bed.mp3'), 'music is not offered for a sound effect');
  assert.equal(fit(['Shock'], ['shock ', 'Reveal']), 0.5);
});

test('ranking learns: a sound he keeps swapping in for a moment rises above a higher score', () => {
  const slot = { when: ['Fall'], alts: [] };
  const sounds = [...SOUNDS, { file: 'whistle.mp3', kind: 'sfx', score: 79, when: ['Fall'] }, { file: 'thud.mp3', kind: 'sfx', score: 90, when: ['Fall'] }];
  const plain = rankAlternatives({ sounds, kind: 'sfx', slot, current: 'x', learned: null }).filter((x) => x.tier === 'fits');
  assert.equal(plain[0].file, 'thud.mp3');
  const learned = { sounds: { 'whistle.mp3': { picked: 3 } }, when: { fall: { 'whistle.mp3': 3, 'thud.mp3': -2 } } };
  const taught = rankAlternatives({ sounds, kind: 'sfx', slot, current: 'x', learned }).filter((x) => x.tier === 'fits');
  assert.equal(taught[0].file, 'whistle.mp3');
});

test('the export summary says what changed since the first cut', () => {
  const base = project();
  const now = project();
  const sfx = now.tracks.find((t) => t.id === 'sfx');
  item(now, 's1').sound = 'alert.mp3'; // swapped
  item(now, 's1').gain_db = -9;
  sfx.items = sfx.items.filter((i) => i.id !== 's2'); // removed
  sfx.items.push({ id: 's9', type: 'audio', sound: 'bonk.mp3', src: 'sfx:bonk.mp3', start: 3, in: 0, out: 0.4 }); // added
  const s = diffAgainstBaseline(base, now);
  assert.deepEqual(s.swapped, [{ from: 'boom.mp3', to: 'alert.mp3' }]);
  assert.deepEqual(s.removed, ['pipe.mp3']);
  assert.deepEqual(s.added, ['bonk.mp3']);
  assert.deepEqual(s.kept, ['bed.mp3']);
  assert.equal(s.sound_levels['alert.mp3'], -9);
});

test('learning: undone choices do not count, and only the latest export of a project counts', () => {
  const slot = { when: ['Shock'] };
  const log = [
    { type: 'replace', jid: 'j1', project: 'p', from: 'boom.mp3', to: 'alert.mp3', slot },
    { type: 'undo', ref: 'j1' },
    { type: 'replace', jid: 'j2', project: 'p', from: 'boom.mp3', to: 'pipe.mp3', slot },
    { type: 'undo', ref: 'j2' },
    { type: 'redo', ref: 'j2' },
    { type: 'remove', jid: 'j3', project: 'p', sound: 'bonk.mp3', placed_by: 'claude', slot },
    { type: 'remove', jid: 'j4', project: 'p', sound: 'mine.mp3', placed_by: 'owner', slot },
    { type: 'export', project: 'p', summary: { kept: ['bed.mp3'], levels: { sfx: [-6] }, sound_levels: { 'pipe.mp3': -6 } } },
    { type: 'export', project: 'p', summary: { kept: ['bed.mp3'], levels: { sfx: [-9] }, sound_levels: { 'pipe.mp3': -9 } } },
    { type: 'export', project: 'q', summary: { kept: ['bed.mp3'], levels: { sfx: [-3] }, sound_levels: {} } },
  ];
  const l = summarise(log);
  assert.equal(l.sounds['alert.mp3'], undefined, 'the undone swap left no trace');
  assert.equal(l.sounds['pipe.mp3'].picked, 1, 'the redone swap counts once');
  assert.equal(l.sounds['boom.mp3'].replaced, 1);
  assert.equal(l.when.shock['pipe.mp3'], 1);
  assert.equal(l.sounds['bonk.mp3'].removed, 1, 'removing a sound placed for him is a judgment');
  assert.equal(l.sounds['mine.mp3'], undefined, 'removing a sound he added himself is not');
  assert.equal(l.sounds['bed.mp3'].kept, 2, 'one per project, not one per export');
  assert.equal(l.sounds['pipe.mp3'].level_db, -9, 'the latest export of the project sets the level');
  assert.deepEqual(l.levels.sfx, { median_db: -6, n: 2 });
});

test('a sound marked as belonging to a cut follows the cut; a sound on the footage stays with the footage', () => {
  const p = project();
  const sfx = p.tracks.find((t) => t.id === 'sfx');
  // a whoosh 0.1 s before the cut between v2 (hold, 3 to 5) and v3 (5 to 9), and a hit near the end of v1 (0 to 3)
  sfx.items.push({ id: 'w', type: 'audio', src: 'sfx:w.mp3', start: 4.9, in: 0, out: 0.6, anchor: 'cut' });
  sfx.items.push({ id: 'h', type: 'audio', src: 'sfx:h.mp3', start: 2.8, in: 0, out: 1 });
  M.editVideo(p, true, () => M.trimEdge(item(p, 'v2'), 'r', -1.5)); // the hold gets 1.5 s shorter
  near(item(p, 'v3').start, 3.5);
  near(item(p, 'w').start, 3.4, 'still 0.1 s before the cut');
  near(item(p, 'h').start, 2.8, 'the hit stays on its moment of v1');
  M.editVideo(p, true, () => M.trimEdge(item(p, 'v1'), 'r', -0.1)); // v1 loses its last 0.1 s
  near(item(p, 'h').start, 2.8, 'a hit near the end of a clip is not dragged along with the end');
  near(item(p, 'w').start, 3.3, 'the cut moved 0.1 s earlier and the whoosh with it');
});

test('deleting the clip before a cut keeps the sound that belongs to the cut', () => {
  const p = project();
  p.tracks.find((t) => t.id === 'sfx').items.push({ id: 'w', type: 'audio', src: 'sfx:w.mp3', start: 4.9, in: 0, out: 0.6, anchor: 'cut' });
  assert.ok(!M.itemsOn(p, item(p, 'v2')).includes('w'), 'it does not go with the hold');
  M.editVideo(p, true, () => (M.videoTrack(p).items = M.videoTrack(p).items.filter((x) => x.id !== 'v2')));
  near(item(p, 'v3').start, 3);
  near(item(p, 'w').start, 2.9, 'now 0.1 s before the new cut');
});

test('the export summary leaves out muted sounds, and sounds that only rode along with their clip', () => {
  const base = project();
  const now = project();
  M.editVideo(now, true, () => M.trimEdge(item(now, 'v1'), 'r', -1)); // later sounds ride along, music refits
  item(now, 's1').muted = true;
  const s = diffAgainstBaseline(base, now);
  assert.deepEqual(s.muted, ['boom.mp3']);
  assert.ok(!s.kept.includes('boom.mp3'), 'a muted sound is not "kept"');
  assert.equal(s.sound_levels['boom.mp3'], undefined);
  assert.deepEqual(s.moved, [], 'pipe.mp3 rode along with v3: not moved');
  assert.deepEqual(s.cuts, [], 'the music changed length with the video: not a cut');
  item(now, 's2').start += 0.5; // now he really slides it
  assert.deepEqual(diffAgainstBaseline(base, now).moved, [{ sound: 'pipe.mp3', delta: 0.5 }]);
});

test('learning: a sound that left with its clip teaches nothing, and deleting his own pick takes it back', () => {
  const slot = { when: ['Impact'] };
  const l = summarise([
    { type: 'remove', project: 'p', sound: 'whoosh.mp3', placed_by: 'claude', with_clip: true, slot },
    { type: 'replace', project: 'p', from: 'punch.mp3', to: 'crack.mp3', slot },
    { type: 'remove', project: 'p', sound: 'crack.mp3', placed_by: 'owner', slot },
    { type: 'add', project: 'p', sound: 'bruh.mp3', slot },
    { type: 'remove', project: 'p', sound: 'bruh.mp3', placed_by: 'owner', slot },
  ]);
  assert.equal(l.sounds['whoosh.mp3'], undefined);
  assert.equal(l.sounds['crack.mp3'].picked, 0);
  assert.equal(l.when.impact['crack.mp3'], 0);
  assert.equal(l.sounds['punch.mp3'].replaced, 1, 'the sound he swapped out stays swapped out');
  assert.equal(l.sounds['bruh.mp3'].added, 0);
});
