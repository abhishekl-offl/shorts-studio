// The editor's swap lists (click a sound, a piece of music or a reaction): three buckets, ranked by his tags read as
// words, with his score as the tie-breaker. Throwaway data only. Run with: node --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cfg } from '../server/lib/config.js';
import { loadSounds } from '../server/editor/sounds.js';
import { rankReactionSwaps, rankSoundSwaps, stem, tagFeatures } from '../web/editor/rank.js';

const snd = (file, score, when, kind = 'sfx') => ({ file, name: file, kind, score, when });
const files = (list) => list.map((x) => x.file);

test('words, not exact tags: endings and capitals do not matter', () => {
  for (const [a, b] of [['winning', 'win'], ['running', 'run'], ['scared', 'scary'], ['scare', 'scary'], ['falls', 'fall'], ['falling', 'fall'], ['fails', 'fail'], ['babies', 'baby'], ['crashes', 'crash'], ['surprised', 'surprise'], ['realizing', 'realized'], ['confusion', 'confused'], ['confusing', 'confused'], ['disappointment', 'disappointed'], ['disappointments', 'disappointing'], ['reactions', 'reacting']]) {
    assert.equal(stem(a), stem(b), `${a} = ${b}`);
  }
  assert.equal(stem('glass'), 'glass');
  assert.deepEqual([...tagFeatures(['Cute'])], [...tagFeatures(['cute'])]);
  assert.deepEqual([...tagFeatures(['Slip and Fall'])].sort(), ['#slip and fall', 'fall', 'slip']);
  assert.deepEqual([...tagFeatures(['Pre-Fail'])].sort(), ['#pre fail', 'fail', 'pre']);
  assert.deepEqual([...tagFeatures(['हिंदी गाना'])].sort(), ['#हिंदी गाना', 'गाना', 'हिंदी'], 'a word keeps its vowel signs');
});

test('music swaps only with music and a sound effect only with sound effects', () => {
  const sounds = [snd('boom.mp3', 95, ['Shock']), snd('bruh.mp3', 90, ['Shock', 'Disappointment']), snd('song.mp3', 99, ['Shock', 'background music'], 'music'), snd('calm.mp3', 80, ['slow background music'], 'music')];
  assert.deepEqual(files(rankSoundSwaps({ sounds, kind: 'sfx', current: 'boom.mp3' })), ['bruh.mp3']);
  assert.deepEqual(files(rankSoundSwaps({ sounds, kind: 'music', current: 'calm.mp3' })), ['song.mp3']);
});

test('the library files anything tagged "background music" as music', () => {
  const saved = cfg.sfxLibrary;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-swap-sfx-'));
  try {
    cfg.sfxLibrary = dir;
    fs.mkdirSync(path.join(dir, 'sounds'));
    for (const f of ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']) fs.writeFileSync(path.join(dir, 'sounds', f), 'x');
    fs.writeFileSync(
      path.join(dir, 'sounds.json'),
      JSON.stringify({
        how_to_pick: [],
        sounds: [
          { file: 'a.mp3', kind: 'sfx', score: 80, when: ['Fast Background Music', 'Chase'] },
          { file: 'b.mp3', kind: 'sfx', score: 80, when: ['Shock'] },
          { file: 'c.mp3', kind: 'music', score: 80, when: ['Aura Farming'] }, // filed as music by the library: stays music
          { file: 'd.mp3', score: 80, when: ['slow   background  music'] },
        ],
      }),
    );
    const kinds = Object.fromEntries(loadSounds().sounds.map((s) => [s.file, s.kind]));
    assert.deepEqual(kinds, { 'a.mp3': 'music', 'b.mp3': 'sfx', 'c.mp3': 'music', 'd.mp3': 'music' });
  } finally {
    cfg.sfxLibrary = saved;
  }
});

// a small music bucket: every track says "background music"; only some words tell them apart
const MUSIC = [
  snd('default.mp3', 94, ['slow background music', 'default background music', 'default track'], 'music'),
  snd('pursuit.mp3', 93, ['Dangerous Stunt', 'Medium paced background music'], 'music'),
  snd('strategy.mp3', 81, ['Dangerous Stunt', 'Medium paced background music'], 'music'),
  snd('duck.mp3', 81, ['Slow paced background music', 'Fun time', 'Baby', 'Animals'], 'music'),
  snd('mii.mp3', 79, ['Slow paced background music', 'Stunt Build Up'], 'music'),
  snd('monkeys.mp3', 88, ['Medium paced background music', 'Stunt Build Up', 'Baby', 'Stunt', 'Animals'], 'music'),
  snd('french.mp3', 84, ['Funny Background Music'], 'music'),
  snd('snitch.mp3', 83, ['Secrecy Background Music', 'Mischief', 'Slow paced background music', 'Baby', 'Animals'], 'music'),
];

test('a word every track shares counts for nothing; the words that tell them apart decide', () => {
  const r = rankSoundSwaps({ sounds: MUSIC, kind: 'music', current: 'default.mp3' });
  assert.deepEqual(files(r.filter((x) => x.tier === 'fits')).sort(), ['duck.mp3', 'mii.mp3', 'snitch.mp3'], 'the slow tracks match "slow background music", a long description too');
  assert.equal(r[0].tier, 'fits');
  assert.ok(files(r).indexOf('pursuit.mp3') > files(r).indexOf('mii.mp3'), 'a higher score does not beat a match');
  const p = rankSoundSwaps({ sounds: MUSIC, kind: 'music', current: 'pursuit.mp3' });
  assert.equal(p[0].file, 'strategy.mp3', 'the same tags first');
  assert.equal(p.find((x) => x.file === 'default.mp3').tier, 'other', 'nothing in common but "background music": not a match');
});

// sound effects: "Fail" is everywhere, "Slip" is rare
const SFX = [
  snd('slip.mp3', 89, ['Slip', 'Slip and Fall']),
  snd('run.mp3', 76, ['Chase', 'Slip', 'Awkward Run']),
  snd('oof.mp3', 84, ['Impact', 'Pain', 'Fall']),
  snd('sting.mp3', 90, ['Fail aftermath', 'Mock sadness']),
  snd('bruh.mp3', 90, ['Shock', 'Fail aftermath', 'Disappointment']),
  snd('faaah.mp3', 88, ['Shock', 'Crazy', 'Unbelievable']),
  snd('gun.mp3', 36, ['Impact', 'Shock']),
  snd('boom.mp3', 95, ['Shock', 'Disappointment']),
  snd('mystery.mp3', 99, []),
];

test('rare words weigh more than common ones; no match comes after every match; untagged last', () => {
  const r = rankSoundSwaps({ sounds: SFX, kind: 'sfx', current: 'slip.mp3' });
  assert.equal(r[0].file, 'run.mp3', 'shares the rare "slip"');
  assert.equal(r[1].file, 'oof.mp3', 'shares "fall"');
  const tiers = r.map((x) => x.tier);
  assert.deepEqual([...new Set(tiers)], ['fits', 'other', 'untagged'], 'matches, then the rest, then untagged');
  const other = r.filter((x) => x.tier === 'other').map((x) => x.points);
  assert.deepEqual(other, [...other].sort((a, b) => b - a), 'the rest by his score');
  assert.equal(r.at(-1).file, 'mystery.mp3');
});

test('among equal matches his score decides, and a low score sinks', () => {
  const r = files(rankSoundSwaps({ sounds: SFX, kind: 'sfx', current: 'boom.mp3' }));
  assert.equal(r[0], 'bruh.mp3', 'shares both of its tags');
  assert.ok(r.indexOf('faaah.mp3') < r.indexOf('gun.mp3'), 'both share only "Shock": 88 before 36');
});

test("the picker's runners-up come first, then the moment's matches", () => {
  const slot = { when: ['Crash', 'Impact', 'Fall'], alts: [{ sound: 'gun.mp3', why: 'a sharp hit' }] };
  const r = rankSoundSwaps({ sounds: SFX, kind: 'sfx', slot, current: 'slip.mp3' });
  assert.deepEqual([r[0].file, r[0].tier, r[0].why], ['gun.mp3', 'next', 'a sharp hit']);
  assert.equal(r[1].file, 'oof.mp3', 'Impact and Fall');
});

test('a sound added to the library counts at once, with nothing to rebuild', () => {
  const more = [...SFX, snd('banana.mp3', 70, ['Slip', 'Banana peel'])];
  const r = files(rankSoundSwaps({ sounds: more, kind: 'sfx', current: 'slip.mp3' }));
  assert.ok(r.indexOf('banana.mp3') < r.indexOf('oof.mp3'), 'the new slip sound is near the top');
});

test('reactions: clips and pictures in one list, only where their place allows, never removed or untagged', () => {
  const RX = [
    { id: 'cur', kind: 'clip', place: 'both', score: 80, when: ['Confusion', 'Funny What?'] },
    { id: 'pic', kind: 'image', place: 'both', score: 76, when: ['Confusion', 'Funny what'] },
    { id: 'clip', kind: 'clip', place: 'both', score: 81, when: ['Confused', 'Huh'] },
    { id: 'after', kind: 'clip', place: 'after', score: 89, when: ['Confusion'] },
    { id: 'gone', kind: 'clip', place: 'both', score: 99, when: ['Confusion'], removed: true },
    { id: 'blank', kind: 'clip', place: 'both', score: 99, when: [] },
    { id: 'win', kind: 'image', place: 'both', score: 88, when: ['Win', 'Flex'] },
    { id: 'cry', kind: 'image', place: 'both', score: 70, when: ['Sad', 'Cry'] },
  ];
  const r = rankReactionSwaps({ reactions: RX, current: 'cur', place: 'over' });
  assert.deepEqual(r.map((x) => x.id), ['pic', 'clip', 'win', 'cry'], 'a picture and a clip mixed; "confused" meets "confusion"');
  assert.deepEqual(r.map((x) => x.tier), ['fits', 'fits', 'other', 'other']);
  assert.equal(r[0].shared, 2, 'both of its tags match');
});

// a bucket where one tag is shared by many sounds, a few modifiers and pronouns
const IMPACTS = [
  snd('bongo.mp3', 74, ['Impact', 'Medium Impact']),
  snd('coconut.mp3', 13, ['Impact']),
  snd('quack.mp3', 59, ['Confusion', 'Impact']),
  snd('roblox.mp3', 84, ['Impact', 'Pain', 'Fall']),
  snd('bone.mp3', 86, ['Impact', 'Bone Crack', 'Pain']),
  snd('punch.mp3', 82, ['Impact', 'Fight']),
  snd('nogod.mp3', 80, ['Hard No', 'Extreme Hard No', 'Refusal']),
  snd('pain.mp3', 75, ['Extreme Pain', 'Scream']),
  snd('galaxy.mp3', 80, ['Flex', 'Overconfidence', 'Big Win']),
  snd('pipe.mp3', 92, ['Fall', 'Crash', 'Big Crash']),
  snd('wow.mp3', 89, ['Win', 'Reveal']),
  snd('see.mp3', 70, ['Suspicious', 'I can see you']),
  snd('care.mp3', 75, ['Disappointment', 'I dont care']),
  snd('sad.mp3', 85, ['Disappointment', 'Mock sadness']),
];

test('items matching the same tags tie, and his score decides: a low score never leads', () => {
  const r = files(rankSoundSwaps({ sounds: IMPACTS, kind: 'sfx', slot: { when: ['Impact'], alts: [] }, current: 'bongo.mp3' }));
  const impacts = r.slice(0, 5);
  assert.deepEqual(impacts.slice(0, 3), ['bone.mp3', 'roblox.mp3', 'punch.mp3'], 'all match "Impact": 86, 84, 82');
  assert.ok(r.indexOf('coconut.mp3') > r.indexOf('quack.mp3'), 'the 13 comes after the 59');
});

test('a modifier or a pronoun alone is not a match', () => {
  const nogod = rankSoundSwaps({ sounds: IMPACTS, kind: 'sfx', current: 'nogod.mp3' });
  assert.equal(nogod.find((x) => x.file === 'pain.mp3').tier, 'other', '"Extreme" is not what either is about');
  const galaxy = files(rankSoundSwaps({ sounds: IMPACTS, kind: 'sfx', current: 'galaxy.mp3' }));
  assert.ok(galaxy.indexOf('wow.mp3') < galaxy.indexOf('pipe.mp3'), 'a win sound before a crash that shares only "big"');
  const care = rankSoundSwaps({ sounds: IMPACTS, kind: 'sfx', current: 'care.mp3' });
  assert.equal(care[0].file, 'sad.mp3', 'Disappointment, not "I"');
  assert.equal(care.find((x) => x.file === 'see.mp3').tier, 'other');
});

test('a closest match always names the tag it matched on', () => {
  const music = [
    snd('wii.mp3', 83, ['Medium paced background music', 'Suspicious'], 'music'),
    snd('a.mp3', 80, ['Medium paced background music'], 'music'),
    snd('b.mp3', 81, ['Slow paced background music'], 'music'),
    snd('c.mp3', 79, ['Slow paced background music', 'Fun time'], 'music'),
    snd('d.mp3', 94, ['slow background music', 'default track'], 'music'),
    snd('e.mp3', 78, ['Fast Paced Background Music', 'Running'], 'music'),
  ];
  const r = rankSoundSwaps({ sounds: music, kind: 'music', current: 'wii.mp3' });
  for (const x of r.filter((y) => y.tier === 'fits')) assert.ok(x.hits.length, `${x.file} fits and names a tag`);
  assert.deepEqual(files(r.filter((x) => x.tier === 'fits')), ['a.mp3'], 'only the other medium-paced track; "paced" alone is not enough');
});
