// The Instagram reader: finds posts inside any JSON shape and turns them into one plain form.
import assert from 'node:assert/strict';
import test from 'node:test';
import { findMedia, jsonBlobsFromHtml, MediaStore, parseBodies, permalink, shortcodeFromUrl } from '../server/collector/instagram.js';

const reel = {
  code: 'CbIDNhuBWcQ',
  pk: '2794497692481709840',
  taken_at: 1647350350,
  product_type: 'clips',
  media_type: 2,
  video_duration: 11.4,
  user: { username: 'someone' },
  caption: { text: 'Fail of the day #fails' },
  video_versions: [
    { type: 101, width: 480, height: 854, url: 'https://cdn.example/low.mp4' },
    { type: 102, width: 720, height: 1280, url: 'https://cdn.example/high.mp4' },
  ],
  image_versions2: {
    candidates: [
      { width: 1080, height: 1920, url: 'https://cdn.example/full.jpg' },
      { width: 360, height: 640, url: 'https://cdn.example/small.jpg' },
      { width: 150, height: 150, url: 'https://cdn.example/square.jpg' },
    ],
  },
};

const carousel = {
  code: 'CarouselAAA',
  pk: '111',
  user: { username: 'poster' },
  caption: null,
  carousel_media: [
    { pk: '1', media_type: 1, image_versions2: { candidates: [{ width: 1080, height: 1080, url: 'https://cdn.example/a.jpg' }] } },
    { pk: '2', media_type: 2, video_duration: 7, video_versions: [{ width: 720, height: 720, url: 'https://cdn.example/b.mp4' }], image_versions2: { candidates: [{ width: 640, height: 640, url: 'https://cdn.example/b.jpg' }] } },
    { pk: '3', media_type: 2, video_duration: 9, video_versions: [{ width: 720, height: 720, url: 'https://cdn.example/c.mp4' }] },
  ],
};

const oldSidecar = {
  shortcode: 'OldStyle123',
  id: '999',
  owner: { username: 'olduser' },
  taken_at_timestamp: 1600000000,
  edge_media_to_caption: { edges: [{ node: { text: 'old caption' } }] },
  edge_sidecar_to_children: {
    edges: [
      { node: { is_video: true, video_url: 'https://cdn.example/old1.mp4', display_url: 'https://cdn.example/old1.jpg', dimensions: { width: 640, height: 800 }, video_duration: 5 } },
      { node: { is_video: false, display_url: 'https://cdn.example/old2.jpg', dimensions: { width: 1080, height: 1350 } } },
    ],
  },
};

test('a reel: best video, same-shape thumbnail, account, caption, date', () => {
  const [m] = findMedia({ data: { xdt_whatever: { items: [reel] } } });
  assert.equal(m.shortcode, 'CbIDNhuBWcQ');
  assert.equal(m.username, 'someone');
  assert.equal(m.caption, 'Fail of the day #fails');
  assert.equal(m.product, 'reel');
  assert.equal(m.taken_at, '2022-03-15T13:19:10.000Z');
  assert.equal(m.complete, true);
  assert.deepEqual(m.items, [{ index: 1, kind: 'video', url: 'https://cdn.example/high.mp4', width: 720, height: 1280, duration: 11.4, thumb: 'https://cdn.example/small.jpg' }]);
});

test('a post with several items keeps their order and kinds', () => {
  const [m] = findMedia([{ node: { media: carousel } }]);
  assert.equal(m.items.length, 3);
  assert.deepEqual(m.items.map((i) => [i.index, i.kind]), [[1, 'image'], [2, 'video'], [3, 'video']]);
  assert.equal(m.items[1].url, 'https://cdn.example/b.mp4');
  assert.equal(m.items[2].thumb, null);
  assert.equal(m.caption, '');
});

test('the older GraphQL shape works too', () => {
  const [m] = findMedia({ graphql: { shortcode_media: oldSidecar } });
  assert.equal(m.shortcode, 'OldStyle123');
  assert.equal(m.username, 'olduser');
  assert.equal(m.caption, 'old caption');
  assert.deepEqual(m.items.map((i) => i.kind), ['video', 'image']);
  assert.equal(m.items[0].duration, 5);
});

test('a video without its file link is marked incomplete', () => {
  const [m] = findMedia({ code: 'GridOnly11', media_type: 2, image_versions2: { candidates: [{ width: 320, height: 568, url: 'https://cdn.example/g.jpg' }] } });
  assert.equal(m.complete, false);
  assert.equal(m.items[0].kind, 'image');
});

test('things that only look a bit like posts are ignored', () => {
  assert.deepEqual(findMedia({ code: 404, video_versions: [] }), []);
  assert.deepEqual(findMedia({ code: 'ok', image_versions2: {} }), []); // too short to be a post code
  assert.deepEqual(findMedia({ error: { code: 'LoginRequired' } }), []);
  assert.deepEqual(findMedia(null), []);
});

test('bodies: one document, several lines, and the for(;;) prefix', () => {
  assert.equal(parseBodies(JSON.stringify({ a: 1 })).length, 1);
  assert.equal(parseBodies(`${JSON.stringify({ a: 1 })}\r\n${JSON.stringify({ b: 2 })}\n`).length, 2);
  assert.deepEqual(parseBodies(`for (;;);${JSON.stringify({ c: 3 })}`), [{ c: 3 }]);
  assert.deepEqual(parseBodies('<html>not json</html>'), []);
});

test('html: reads application/json script blobs that mention media', () => {
  const html = `<html><script type="application/json" data-sjs>${JSON.stringify({ require: [[{ __bbox: { result: { data: { items: [reel] } } } }]] })}</script>
    <script type="application/json">{"nothing":"here"}</script><script>var x = 1;</script></html>`;
  const blobs = jsonBlobsFromHtml(html);
  assert.equal(blobs.length, 1);
  const store = new MediaStore();
  assert.equal(store.ingestHtml(html), 1);
  assert.equal(store.get('CbIDNhuBWcQ').items[0].kind, 'video');
});

test('the store keeps the fuller copy and forgets the oldest past its limit', () => {
  const store = new MediaStore(2);
  store.ingestJson(reel);
  // a thinner copy of the same post (no video link) must not replace the full one
  assert.equal(store.ingestJson({ code: 'CbIDNhuBWcQ', media_type: 2, image_versions2: reel.image_versions2 }), 0);
  assert.equal(store.get('CbIDNhuBWcQ').items[0].kind, 'video');
  // a fresh full copy does replace it (file links expire, newer is better)
  assert.equal(store.ingestBody(JSON.stringify({ ...reel, video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example/newer.mp4' }] })), 1);
  assert.equal(store.get('CbIDNhuBWcQ').items[0].url, 'https://cdn.example/newer.mp4');
  store.ingestJson(carousel);
  store.ingestJson({ graphql: oldSidecar });
  assert.equal(store.map.size, 2);
  assert.equal(store.get('CbIDNhuBWcQ'), null);
});

test('links', () => {
  assert.equal(shortcodeFromUrl('https://www.instagram.com/p/CbIDNhuBWcQ/'), 'CbIDNhuBWcQ');
  assert.equal(shortcodeFromUrl('https://www.instagram.com/reel/Cabc_12-x/?igsh=1'), 'Cabc_12-x');
  assert.equal(shortcodeFromUrl('https://www.instagram.com/reels/Cabc_12-x/'), 'Cabc_12-x');
  assert.equal(shortcodeFromUrl('https://www.instagram.com/some.user/reel/Cabc_12-x/'), 'Cabc_12-x');
  assert.equal(shortcodeFromUrl('https://www.instagram.com/reels/audio/12345/'), null);
  assert.equal(shortcodeFromUrl('https://www.instagram.com/someuser/'), null);
  assert.equal(shortcodeFromUrl('https://example.com/p/CbIDNhuBWcQ/'), null);
  assert.equal(permalink('X1', 'reel'), 'https://www.instagram.com/reel/X1/');
  assert.equal(permalink('X1', 'post'), 'https://www.instagram.com/p/X1/');
});
