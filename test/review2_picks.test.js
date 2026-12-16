// Picking reactions and paired sounds by the owner's rule: read all of an item's tags together, never match on a
// single tag, then weigh score. Run with: node --test
import assert from 'node:assert/strict';
import test from 'node:test';
import { fitsMoment, pickPairSound, pickReactions } from '../web/editor/rank.js';

const ids = (list) => list.map((x) => x.id);

test('fitsMoment: one shared tag is not a match; an item with a single tag fits on that tag', () => {
  assert.equal(fitsMoment(['Crash', 'Shock'], ['Shock', 'Surprising Win']), false, 'one of two tags');
  assert.equal(fitsMoment(['Crash', 'Shock', 'Fail aftermath'], ['Shock', 'Fail aftermath', 'Super Surprise']), true, 'two of three');
  assert.equal(fitsMoment(['Suspicious', 'Awkward', 'Waiting'], ['Waiting']), true, 'its whole description is in the moment');
  assert.equal(fitsMoment(['Fail aftermath'], ['Fail aftermath', 'Disappointment', 'Stress']), false, 'a one-tag moment never matches an item with more tags');
  assert.equal(fitsMoment([' pre-fail ', 'OVERCONFIDENCE'], ['Overconfidence', 'Pre-Fail', 'Fight']), true, 'case and spaces do not matter');
  assert.equal(fitsMoment(['Shock', 'Shock'], ['Shock', 'shock ', 'Disappointment']), false, 'a repeated tag counts once');
  assert.equal(fitsMoment(['Shock'], []), false, 'an untagged item never fits');
  assert.equal(fitsMoment(['Shock'], undefined), false);
  assert.equal(fitsMoment([], ['Shock']), false, 'an empty moment fits nothing');
  assert.equal(fitsMoment(undefined, ['Shock']), false);
});

const RX = [
  { id: 'win_a', kind: 'clip', place: 'over', score: 69, when: ['Shock', 'Surprising Win'] },
  { id: 'shock_a', kind: 'clip', place: 'both', score: 81, when: ['Shock', 'Fail aftermath', 'Super Surprise'] },
  { id: 'shock_b', kind: 'clip', place: 'both', score: 81, when: ['Shock', 'Crazy shock', 'Crazy Win', 'Win Reaction'] },
  { id: 'img_screaming', kind: 'image', place: 'both', score: 84, when: ['Pain', 'Extreme Pain', 'Scream', 'Fail aftermath'] },
  { id: 'laugh_a', kind: 'clip', place: 'both', score: 79, when: ['Laugh', 'Funny fail aftermath', 'Fail aftermath', 'Mock fail'] },
  { id: 'bully_a', kind: 'clip', place: 'both', score: 72, when: ['Reaction to bullying'] },
];

test('auto-pick never offers a reaction on one shared tag', () => {
  assert.deepEqual(pickReactions({ reactions: RX, when: ['Crash', 'Shock'], place: 'over' }), [], 'each one shares only Shock: nothing fits, not a win reaction for a crash');
  const crash = { id: 'crash', kind: 'clip', place: 'both', score: 70, when: ['Crash', 'Shock', 'Fail aftermath'] };
  assert.deepEqual(ids(pickReactions({ reactions: [...RX, crash], when: ['Crash', 'Shock'], place: 'over' })), ['crash']);
  assert.deepEqual(ids(pickReactions({ reactions: RX, when: ['Fail aftermath', 'Laugh'], place: 'over' })), ['laugh_a'], 'not the screaming picture on Fail aftermath alone');
  assert.deepEqual(pickReactions({ reactions: RX, when: ['Fail aftermath'], place: 'over' }), [], 'a one-tag moment matches no item with more tags');
  const only = { id: 'fa', kind: 'clip', place: 'both', score: 60, when: ['Fail aftermath'] };
  assert.deepEqual(ids(pickReactions({ reactions: [...RX, only], when: ['Fail aftermath'], place: 'over' })), ['fa'], 'an item whose only tag is the moment fits');
  assert.deepEqual(ids(pickReactions({ reactions: RX, when: ['Reaction to bullying', 'Shock'], place: 'after' })), ['bully_a'], 'a one-tag item fits a moment that holds its tag');
});

// A build-up moment with three tags. All but the last item share two of them, so the score has to decide: how
// close the fit is would put build_a (81) behind build_e (71).
const BUILD_UP = [
  { id: 'build_a', kind: 'clip', place: 'both', score: 81, when: ['Overconfidence', 'Fight', 'Stunt Build Up', 'Pre-Fail', 'Ready to Repeat'] },
  { id: 'build_b', kind: 'clip', place: 'over', score: 80, when: ['Fight', 'Build-up', 'Pre-Fail', 'Transition'] },
  { id: 'build_c', kind: 'clip', place: 'both', score: 78, when: ['Overconfidence', 'Mischief', 'Pre-fail', 'Use Brain'] },
  { id: 'build_d', kind: 'clip', place: 'both', score: 72, when: ['Pre-fail', 'Stunt ready', 'Fun time', 'Build-up'] },
  { id: 'build_e', kind: 'clip', place: 'over', score: 71, when: ['Fight', 'Build-up', 'Pre-Fail', 'Punch'] },
  { id: 'hi', kind: 'clip', place: 'both', score: 99, when: ['Overconfidence', 'Win', 'Flex'] },
];
const MOMENT = ['Overconfidence', 'Pre-Fail', 'Build-up'];

test('among reactions that fit, a higher score comes first, not a closer fit', () => {
  assert.deepEqual(ids(pickReactions({ reactions: BUILD_UP, when: MOMENT, place: 'over', kind: 'clip' })), ['build_a', 'build_b', 'build_c', 'build_d', 'build_e'], 'by score; the 99 shares one tag and stays out');
  const laugh = [
    { id: 'x', kind: 'clip', place: 'both', score: 78, when: ['Laugh', 'Fail aftermath', 'Funny', 'Sike'] },
    { id: 'y', kind: 'clip', place: 'both', score: 78, when: ['Laugh', 'Fail aftermath', 'Funny fail aftermath', 'Fun time', 'Mock sadness'] },
    { id: 'z', kind: 'clip', place: 'both', score: 72, when: ['Laugh', 'Funny fail aftermath', 'Fail aftermath', 'Fun time'] },
  ];
  assert.deepEqual(ids(pickReactions({ reactions: laugh, when: ['Fail aftermath', 'Laugh', 'Funny fail aftermath'], place: 'after' })), ['y', 'x', 'z'], 'the same score: more shared tags first; a lower score after, however close its fit');
  const learned = { reactions: { items: {}, when: { 'build-up': { build_e: 3 } } } };
  assert.equal(pickReactions({ reactions: BUILD_UP, when: MOMENT, place: 'over', kind: 'clip', learned })[0].id, 'build_e', 'what he taught for this kind of moment counts with the score');
});

const SOUNDS = [
  { file: 'dexter-meme.mp3', kind: 'sfx', score: 85, when: ['Mischief', 'Suspicious', 'Evil'] },
  { file: 'among-us-role-reveal-sound.mp3', kind: 'sfx', score: 87, when: ['Reveal', 'Mischief', 'Suspicious', 'Shady'] },
  { file: 'awkward-cricket-sound-effect.mp3', kind: 'sfx', score: 85, when: ['Awkward silence', 'Staring', 'Awkward'] },
  { file: 'oh-my-god-meme.mp3', kind: 'sfx', score: 81, when: ['Shock', 'Crazy Stunt', 'Crazy good'] },
  { file: 'top10_03_a-few-moments-later.mp3', kind: 'sfx', score: 85, when: ['Waiting'] },
  { file: 'vine-boom.mp3', kind: 'sfx', score: 95, when: ['Shock', 'Disappointment'] },
  { file: 'movie_1.mp3', kind: 'sfx', score: 90, when: ['Shock', 'Fail aftermath', 'Disappointment'] },
  { file: 'spongebob-fail.mp3', kind: 'sfx', score: 90, when: ['Fail aftermath', 'Mock sadness'] },
  { file: 'bgm.mp3', kind: 'music', score: 99, when: ['Mischief', 'Suspicious', 'Waiting'] },
  { file: 'untagged.mp3', kind: 'sfx', score: 99, when: [] },
];
// the editor's call for a reaction he added himself: the moment is the reaction's own tags
const pairFor = (when, opts = {}) => pickPairSound({ sounds: SOUNDS, when, reactionWhen: when, ...opts })?.file ?? null;

test('a silent reaction gets a paired sound only when the sound fits as a whole, or none', () => {
  assert.equal(pairFor(['Overconfidence', 'Pre-Fail', 'Mischief', 'Bad idea', 'Use Brain', 'Funny']), null, 'Roll Safe: Dexter shares only Mischief');
  assert.equal(pairFor(['Dancing', 'Fun time', 'Awkward', 'Swag', 'Aura Farming', 'Funny']), null, 'boy dancing: crickets share only Awkward');
  assert.equal(pairFor(['Crazy good', 'Winning Stunt', 'Masterpiece', 'Dramatic']), null, 'Absolute cinema: Oh my God shares only Crazy good');
  assert.equal(pairFor(['Suspicious', 'Awkward', 'Waiting', 'Crazy', 'Conspiracy Theory', 'Confused']), 'top10_03_a-few-moments-later.mp3', 'its only tag is in the moment');
  assert.equal(pairFor(['Fail aftermath', 'Disappointment', 'Stress']), 'movie_1.mp3', 'two of its three tags; the vine boom and SpongeBob share one');
  assert.equal(pairFor(['Mischief', 'Suspicious', 'Evil']), 'dexter-meme.mp3', 'never music, never untagged; the sound list order of fit and score is kept');
  assert.equal(pairFor(['Suspicious', 'Awkward', 'Waiting', 'Crazy'], { exclude: ['top10_03_a-few-moments-later.mp3'] }), null, 'an excluded sound is not used');
});

test('the second try, with the reaction\'s own tags, is held to the same rule', () => {
  assert.equal(pickPairSound({ sounds: SOUNDS, when: ['Shock'], reactionWhen: ['Awkward'] }), null, 'each sound still shares only one tag');
  assert.equal(pickPairSound({ sounds: SOUNDS, when: ['Shock'], reactionWhen: ['Disappointment', 'Stress'] }).file, 'vine-boom.mp3', 'the moment and the reaction together hold all of its tags');
});
