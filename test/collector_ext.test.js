// The clip saver extension and the server's side of it: the manifest, the message route, captured page data,
// the page-world listener (capture.js) and the plain launcher. No browser and no network here.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { cfg, ROOT } from '../server/lib/config.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ss-${name}-`));
const EXT = path.join(ROOT, 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const DEFAULT_SERVER = 'http://127.0.0.1:4777';

// ---------------------------------------------------------------- manifest
test('the manifest key gives the extension id the server accepts', () => {
  const hex = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32);
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  assert.equal(id, cfg.extensionId);
});

test('the clip saver may talk to Shorts Studio only, and asks for nothing else', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, [`${DEFAULT_SERVER}/*`]);
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.externally_connectable, undefined);
  assert.match(fs.readFileSync(path.join(EXT, 'config.js'), 'utf8'), new RegExp(`const SS_SERVER = '${DEFAULT_SERVER}';`));
});

test('scripts go where they should: panel everywhere but our own pages, capture in Instagram only', () => {
  const [panel, capture, hello] = manifest.content_scripts;
  assert.deepEqual(panel.js, ['config.js', 'panel.js']);
  assert.deepEqual(panel.matches, ['http://*/*', 'https://*/*']);
  assert.ok(panel.exclude_matches.includes(`${DEFAULT_SERVER}/*`));
  assert.equal(panel.world, undefined); // the extension's own script world
  assert.deepEqual(capture.js, ['capture.js']);
  assert.deepEqual(capture.matches, ['https://www.instagram.com/*']);
  assert.equal(capture.world, 'MAIN');
  assert.equal(capture.run_at, 'document_start');
  assert.deepEqual(hello.matches, [`${DEFAULT_SERVER}/*`, 'http://localhost:4777/*']);
  for (const cs of manifest.content_scripts) assert.notEqual(cs.all_frames, true); // top frame only
  for (const f of ['background.js', 'panel.js', 'capture.js', 'hello.js', 'config.js']) assert.ok(fs.existsSync(path.join(EXT, f)), f);
});

test('nothing in the extension or the server asks for a debugger or an automation switch', () => {
  const files = [...fs.readdirSync(EXT).map((f) => path.join(EXT, f)), ...fs.readdirSync(path.join(ROOT, 'server/collector')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'server/collector', f))];
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const word of ['remote-debugging', 'AutomationControlled', 'enable-automation', 'chrome.debugger', 'Runtime.enable', 'cdp.js']) {
      assert.ok(!text.includes(word), `${path.relative(ROOT, f)} mentions ${word}`);
    }
  }
});

// ---------------------------------------------------------------- the message route
process.env.SS_BROWSER_PROFILE = tmp('profile'); // an empty folder: no Chrome has it open
const testCfg = { ...cfg, clipLibrary: tmp('library'), localDir: tmp('local') };
const { register, collector, browserStatus } = await import('../server/collector/api.js');
const routes = new Map();
const add = (method) => (pattern, handler) => routes.set(`${method} ${pattern}`, handler);
await register({ get: add('GET'), post: add('POST'), patch: add('PATCH'), put: add('PUT'), delete: add('DELETE'), static: () => {} }, testCfg);

const SAVER = `chrome-extension://${cfg.extensionId}`;
const ext = (msg, origin = SAVER) => routes.get('POST /api/ext')({ headers: origin ? { origin } : {} }, {}, { json: async () => ({ msg, page: { url: 'https://www.instagram.com/', title: '' } }) });

const reel = {
  code: 'CbIDNhuBWcQ',
  product_type: 'clips',
  user: { username: 'someone' },
  caption: { text: 'hello' },
  video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example/v.mp4' }],
  image_versions2: { candidates: [{ width: 360, height: 640, url: 'https://cdn.example/t.jpg' }] },
};

test('a message that is not from the clip saver is answered but does not count as a check-in', async () => {
  const r = await ext({ type: 'hello', from: 'panel', webdriver: true }, null);
  assert.ok(r.categories.length > 0);
  const st = browserStatus();
  assert.equal(st.extension.seen_at, null);
  assert.equal(st.extension.added_before, false);
  assert.equal(st.extension.webdriver, null);
});

test('hello from the clip saver: categories come back, the check-in and the webdriver value are kept', async () => {
  const r = await ext({ type: 'hello', from: 'background', version: '0.1.0' });
  assert.ok(Array.isArray(r.categories) && r.categories.some((c) => c.id === 'fall'));
  assert.equal(r.score_max, 10);
  assert.deepEqual(r.jobs, []);
  let st = browserStatus();
  assert.equal(st.state, 'closed'); // no Chrome has the test profile open
  assert.equal(st.extension.connected, true); // heard from just now: it can be in his own Chrome, no window needed
  assert.ok(st.extension.seen_at);
  assert.equal(st.extension.version, '0.1.0');
  assert.equal(st.extension.added_before, true);
  assert.ok(fs.existsSync(path.join(testCfg.localDir, 'clip_saver.json')));
  assert.equal(st.extension.webdriver, null);
  await ext({ type: 'hello', from: 'panel', webdriver: false });
  st = browserStatus();
  assert.equal(st.extension.webdriver, false);
  assert.equal(st.extension.id, cfg.extensionId);
  assert.equal(st.extension.dir, EXT);
});

test('captured page data feeds the reader, packed (from capture.js) or plain (from the page load)', async () => {
  assert.deepEqual(await ext({ type: 'clip', shortcode: reel.code }), { media: null, saved: {}, complete: false });
  assert.deepEqual(await ext({ type: 'peek', shortcode: reel.code }), { captured: false, saved: 0 });
  const packed = JSON.stringify({ url: '/graphql/query', body: JSON.stringify({ data: { xdt: { items: [reel] } } }) });
  assert.deepEqual(await ext({ type: 'capture', packed }), { captured: 1 });
  const r = await ext({ type: 'clip', shortcode: reel.code });
  assert.equal(r.complete, true);
  assert.equal(r.media.site, 'instagram');
  assert.equal(r.media.key, reel.code);
  assert.equal(r.media.url, 'https://www.instagram.com/reel/CbIDNhuBWcQ/');
  assert.equal(r.media.items[0].url, 'https://cdn.example/v.mp4');
  assert.deepEqual(await ext({ type: 'peek', shortcode: reel.code }), { captured: true, saved: 0 });

  const other = { ...reel, code: 'EmbeddedAAA' };
  assert.deepEqual(await ext({ type: 'capture', url: '/p/EmbeddedAAA/', body: JSON.stringify({ require: [[{ __bbox: { result: { items: [other] } } }]] }) }), { captured: 1 });
  assert.equal(collector.store.get('EmbeddedAAA').username, 'someone');
  assert.equal(collector.captures.pieces, 2);
  assert.equal(collector.captures.by_path['/graphql/query'], 1);
});

test('bad captures and bad messages do no harm', async () => {
  assert.deepEqual(await ext({ type: 'capture', packed: '{not json' }), { captured: 0 });
  assert.deepEqual(await ext({ type: 'capture', body: 12345 }), { captured: 0 });
  assert.deepEqual(await ext({ type: 'capture', url: '/x', body: '<html>video_versions</html>' }), { captured: 0 });
  await assert.rejects(ext({ type: 'no such thing' }), (e) => e.status === 400);
  await assert.rejects(routes.get('POST /api/ext')({ headers: {} }, {}, { json: async () => ({}) }), (e) => e.status === 400);
  await assert.rejects(ext({ type: 'save', payload: { site: 'instagram', key: reel.code, items: [{ index: 1, kind: 'video' }], meta: { score: 5 } } }), (e) => e.status === 400 && /category/.test(e.message));
  await assert.rejects(ext({ type: 'resolve', url: 'file:///etc/passwd' }), (e) => e.status === 400);
  assert.deepEqual(await ext({ type: 'queue' }), { jobs: [] });
});

test('an install id first heard while the separate window is closed is his own Chrome; an old saver needs a reload', async () => {
  const before = browserStatus();
  assert.equal(before.extension.where, null);
  await ext({ type: 'hello', from: 'background', version: '0.1.0', install: 'abc123def456ghi789' });
  let st = browserStatus();
  assert.equal(st.extension.where, 'own');
  assert.equal(st.extension.in_own_chrome, true);
  assert.equal(st.extension.in_window, false);
  assert.equal(st.extension.folder_version, manifest.version);
  assert.equal(st.extension.needs_reload, true); // 0.1.0 is older than the folder's version
  const saved = JSON.parse(fs.readFileSync(path.join(testCfg.localDir, 'clip_saver.json'), 'utf8'));
  assert.equal(saved.installs.abc123def456ghi789.where, 'own');
  await ext({ type: 'hello', from: 'background', version: manifest.version, install: 'abc123def456ghi789' });
  st = browserStatus();
  assert.equal(st.extension.needs_reload, false);
  await ext({ type: 'hello', from: 'background', version: manifest.version, install: '../../../etc' }); // not an id: ignored
  assert.equal(JSON.parse(fs.readFileSync(path.join(testCfg.localDir, 'clip_saver.json'), 'utf8')).installs['../../../etc'], undefined);
});

test('versions compare part by part', async () => {
  const { compareVersions } = await import('../server/collector/api.js');
  assert.ok(compareVersions('0.1.0', '0.2.0') < 0);
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.equal(compareVersions('0.2', '0.2.0'), 0);
});

test('the S key and the tab are on only on video sites; a toolbar button opens the panel anywhere', () => {
  const src = fs.readFileSync(path.join(EXT, 'config.js'), 'utf8');
  const SITES = vm.runInNewContext(`${src}; SS_VIDEO_SITES`);
  for (const host of ['www.instagram.com', 'instagram.com', 'www.tiktok.com', 'www.youtube.com', 'm.youtube.com', 'x.com', 'twitter.com', 'www.facebook.com', 'old.reddit.com']) assert.ok(SITES.test(host), host);
  for (const host of ['example.com', 'mail.google.com', 'notyoutube.com.evil.example', 'myinstagram.com']) assert.ok(!SITES.test(host), host);
  assert.equal(manifest.action.default_title, 'Save clip (Shorts Studio)');
  assert.equal(manifest.action.default_popup, undefined); // a button, not a popup
  for (const f of Object.values(manifest.action.default_icon)) assert.ok(fs.existsSync(path.join(EXT, f)), f);
  const bg = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  assert.match(bg, /chrome\.action\.onClicked/);
  const panel = fs.readFileSync(path.join(EXT, 'panel.js'), 'utf8');
  assert.match(panel, /ON_VIDEO_SITE && \(e\.key === 's'/); // S only on video sites
  assert.match(panel, /if \(!e\.isTrusted\) return;/); // only keys a person pressed
});

test('the home page can report which browser it is in', async () => {
  const st = await routes.get('POST /api/browser/hello')({ headers: {} }, {}, { json: async () => ({ webdriver: false, clip_saver: null }) });
  assert.equal(st.home_page.webdriver, false);
  assert.equal(st.home_page.clip_saver, null);
});

// ---------------------------------------------------------------- the launcher
test('the launcher knows whether a Chrome has the profile open, from the lock Chrome keeps there', async () => {
  const { ClipBrowser } = await import('../server/collector/browser.js');
  const dir = tmp('lock');
  const b = new ClipBrowser({ chrome: '/nope', profileDir: dir });
  assert.equal(b.running(), null);
  fs.symlinkSync(`my-mac.local-${process.pid}`, path.join(dir, 'SingletonLock'));
  assert.equal(b.running(), process.pid);
  assert.equal(b.status().state, 'open');
  fs.unlinkSync(path.join(dir, 'SingletonLock'));
  fs.symlinkSync('my-mac.local-2147483000', path.join(dir, 'SingletonLock')); // a lock left by a Chrome that is gone
  assert.equal(b.running(), null);
  assert.throws(() => b.open(['about:blank']), /not found/);
});

// ---------------------------------------------------------------- capture.js, run in a made-up page world
const captureSource = fs.readFileSync(path.join(EXT, 'capture.js'), 'utf8');
const MEDIA_BODY = JSON.stringify({ data: { items: [{ code: 'CbIDNhuBWcQ', video_versions: [{ url: 'https://cdn.example/v.mp4' }] }] } });
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

function pageWorld({ fetchImpl } = {}) {
  const events = [];
  const timers = [];
  class XHR {
    constructor() {
      this.listeners = [];
      this.responseType = '';
      this.responseText = '';
      this.response = null;
    }
    addEventListener(type, fn) {
      this.listeners.push([type, fn]);
    }
    open(...args) {
      this.opened = args;
      return 'real-open-result';
    }
    fire(type) {
      for (const [t, fn] of this.listeners) if (t === type) fn.call(this);
    }
  }
  const realCalls = [];
  const w = {
    URL,
    location: { href: 'https://www.instagram.com/reels/abc/', origin: 'https://www.instagram.com' },
    document: { dispatchEvent: (e) => events.push(e) },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    setTimeout: (fn) => timers.push(fn),
    XMLHttpRequest: XHR,
    fetch: function (...args) {
      const p = fetchImpl ? fetchImpl(...args) : Promise.resolve({ clone: () => ({ text: () => Promise.resolve(MEDIA_BODY) }) });
      realCalls.push({ args, p, self: this });
      return p;
    },
  };
  w.window = w;
  vm.runInNewContext(captureSource, w);
  const flush = async () => {
    await settle();
    while (timers.length) timers.shift()();
    return events.map((e) => ({ type: e.type, ...JSON.parse(e.detail) }));
  };
  return { w, XHR, realCalls, flush };
}

test('capture.js fetch: the page gets exactly what the real fetch gave; a copy of a data answer is handed over', async () => {
  const { w, realCalls, flush } = pageWorld();
  const init = { method: 'POST' };
  const got = w.fetch('/graphql/query', init);
  assert.equal(realCalls.length, 1);
  assert.strictEqual(got, realCalls[0].p); // the same promise object, not a wrapped one
  assert.deepEqual([...realCalls[0].args], ['/graphql/query', init]); // same arguments
  assert.deepEqual(await flush(), [{ type: 'shorts-studio-capture', url: '/graphql/query', body: MEDIA_BODY }]);
});

test('capture.js fetch: other sites, other paths and answers without media are left alone', async () => {
  const { w, flush } = pageWorld();
  w.fetch('https://example.com/graphql/query');
  w.fetch('/static/bundle.js');
  w.fetch({ url: 'https://www.instagram.com/api/v1/feed/timeline/' }); // a Request-like object on a wanted path
  assert.deepEqual((await flush()).map((e) => e.url), ['/api/v1/feed/timeline/']);
  const plain = pageWorld({ fetchImpl: () => Promise.resolve({ clone: () => ({ text: () => Promise.resolve('{"status":"ok","no":"media here"}') }) }) });
  plain.w.fetch('/graphql/query');
  assert.deepEqual(await plain.flush(), []);
});

test('capture.js fetch: failures stay the page’s own and nothing of ours throws', async () => {
  const boom = new Error('network down');
  const failing = pageWorld({ fetchImpl: () => Promise.reject(boom) });
  await assert.rejects(failing.w.fetch('/graphql/query'), (e) => e === boom); // the page still sees its own error
  assert.deepEqual(await failing.flush(), []);
  const odd = pageWorld({
    fetchImpl: () =>
      Promise.resolve({
        clone() {
          throw new Error('body already used');
        },
      }),
  });
  const res = await odd.w.fetch('/api/v1/feed/'); // must not reject because our clone failed
  assert.equal(typeof res.clone, 'function');
  assert.deepEqual(await odd.flush(), []);
  const weird = pageWorld();
  assert.doesNotThrow(() => weird.w.fetch(undefined));
  assert.doesNotThrow(() => weird.w.fetch(Symbol.iterator));
});

test('capture.js XMLHttpRequest: opens as usual and reads the answer text once it has arrived', async () => {
  const { w, XHR, flush } = pageWorld();
  const x = new XHR();
  assert.equal(x.open('POST', '/graphql/query', true), 'real-open-result'); // same return value
  assert.deepEqual(x.opened, ['POST', '/graphql/query', true]); // same arguments
  x.responseText = MEDIA_BODY;
  x.fire('load');
  const other = new XHR();
  other.open('GET', 'https://example.com/api/v1/x');
  assert.equal(other.listeners.length, 0); // not our business: nothing was attached
  const binary = new XHR();
  binary.open('GET', '/api/v1/media/1/');
  binary.responseType = 'arraybuffer';
  assert.doesNotThrow(() => binary.fire('load'));
  const json = new XHR();
  json.open('GET', '/api/v1/media/2/info/');
  json.responseType = 'json';
  json.response = JSON.parse(MEDIA_BODY);
  json.fire('load');
  assert.deepEqual((await flush()).map((e) => e.url), ['/graphql/query', '/api/v1/media/2/info/']);
  void w;
});
