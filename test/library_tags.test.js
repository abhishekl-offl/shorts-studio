// The clip library's tag filter: finding tags by what is typed, and keeping the clips that carry the picked ones.
import assert from 'node:assert/strict';
import test from 'node:test';
import { hasTags, searchTags } from '../web/library/tagsearch.js';

// most used first, as the server sends them
const tags = ['funny', 'immature boy', 'water', 'prank', 'waterslide', 'pranks', 'fall', 'roadside prank', 'spiderprank', 'underwater'].map((tag, i) => ({ tag, count: 50 - i }));
const found = (typed, picked) => searchTags(tags, typed, picked).map((t) => t.tag);

test('nothing typed lists every tag, most used first, without the ones already picked', () => {
  assert.deepEqual(found(''), tags.map((t) => t.tag));
  assert.deepEqual(found('   '), tags.map((t) => t.tag));
  assert.deepEqual(found('', ['funny', 'fall']), tags.map((t) => t.tag).filter((t) => t !== 'funny' && t !== 'fall'));
});

test('the whole tag comes first, then its start, then a later word, then anywhere inside', () => {
  assert.deepEqual(found('prank'), ['prank', 'pranks', 'roadside prank', 'spiderprank']);
  assert.deepEqual(found('water'), ['water', 'waterslide', 'underwater']);
});

test('several words match in any order, and every one of them has to be there', () => {
  assert.deepEqual(found('boy imm'), ['immature boy']);
  assert.deepEqual(found('prank road'), ['roadside prank']);
  assert.deepEqual(found('boy water'), []);
});

test('capitals, spaces and a leading # do not matter, and another form of a word still matches', () => {
  assert.deepEqual(found('  #FUNNY '), ['funny']);
  assert.deepEqual(found('falling'), ['fall']);
  assert.ok(found('pranks').includes('prank'));
});

test('a clip passes with every picked tag, or with any of them', () => {
  const own = ['funny', 'water'];
  assert.equal(hasTags(own, [], 'all'), true);
  assert.equal(hasTags(undefined, [], 'all'), true);
  assert.equal(hasTags(own, ['funny', 'water'], 'all'), true);
  assert.equal(hasTags(own, ['funny', 'fall'], 'all'), false);
  assert.equal(hasTags(own, ['funny', 'fall'], 'any'), true);
  assert.equal(hasTags(own, ['fall', 'prank'], 'any'), false);
  assert.equal(hasTags(undefined, ['fall'], 'any'), false);
});
