// The clip browser: the owner's installed Chrome, started as a separate window with its own profile folder,
// so his everyday Chrome and its logins are never touched.
//
// What this does in that window:
//   - puts the "Save clip" panel on every page (in an isolated script world, invisible to the page's own code)
//   - reads the JSON that Instagram pages receive anyway, to learn each post's video file link
// What it never does: click, scroll, open pages or call Instagram by itself. The owner drives; this only listens.
//
// Runtime.enable is deliberately not used (pages can notice it). Instead, each time a page loads a new
// document we ask for the panel's script world and add the messaging function to that one context.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { Cdp } from './cdp.js';

const WORLD = 'shorts_studio';
const BINDING = '__ssSend';

function wantsBody(url, type, mime = '') {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  if (host !== 'instagram.com' && !host.endsWith('.instagram.com')) return false;
  if (type === 'Document') return mime.includes('html');
  if (type === 'XHR' || type === 'Fetch') return /json|javascript|text\/plain/.test(mime);
  return false;
}

export class ClipBrowser extends EventEmitter {
  /**
   * @param opts.chrome        path of the Chrome program
   * @param opts.profileDir    this window's own profile folder
   * @param opts.startUrls     pages to open at launch
   * @param opts.panelSource   () => the panel script text (read fresh for each new tab)
   * @param opts.store         MediaStore that receives captured posts
   * @param opts.onPanel       async (message, page) => reply object, for messages the panel sends
   * @param opts.headless, opts.userAgent, opts.windowSize   for tests only
   */
  constructor(opts) {
    super();
    this.opts = opts;
    this.child = null;
    this.cdp = null;
    this.pages = new Map(); // sessionId -> {sessionId, targetId, url, title, frameId, contextId, requests}
    this.state = 'closed'; // closed | starting | open
    this.error = null;
    this.startedAt = null;
    this.starting = null;
  }

  status() {
    return {
      state: this.state,
      error: this.error,
      started_at: this.startedAt,
      pages: [...this.pages.values()].map((p) => ({ url: p.url, title: p.title })),
    };
  }

  /** Start the window, or bring it to the front if it is already open. */
  async open() {
    if (this.state === 'open') {
      await this.focus();
      return this.status();
    }
    if (this.state === 'starting') return this.starting;
    this.state = 'starting';
    this.error = null;
    this.starting = this.#launch().then(
      () => {
        this.state = 'open';
        this.startedAt = new Date().toISOString();
        return this.status();
      },
      (err) => {
        this.#stopped(err.message);
        throw err;
      },
    );
    return this.starting;
  }

  async #launch() {
    const { chrome, profileDir, startUrls = [], headless, userAgent, windowSize } = this.opts;
    if (!fs.existsSync(chrome)) throw new Error(`Google Chrome was not found at ${chrome}`);
    fs.mkdirSync(profileDir, { recursive: true });
    const args = [
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-pipe',
      // Chrome marks itself as "controlled by automation" (navigator.webdriver is true) whenever it starts with a
      // remote debugging switch, pipe or port, even though here a person does all the browsing. This switch turns
      // that mark off again (measured: true without it, false with it). Chrome shows a yellow "unsupported
      // command-line flag" bar because of it. The bar is harmless and can be closed.
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-crash-restore-bubble',
    ];
    if (headless) args.push('--headless=new');
    if (windowSize) args.push(`--window-size=${windowSize}`);
    if (userAgent) args.push(`--user-agent=${userAgent}`);

    const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.child = child;
    const cdp = new Cdp(child.stdio[3], child.stdio[4]);
    this.cdp = cdp;

    // While starting, a Chrome that quits at once means this profile is already open in another Chrome:
    // the new one hands over to it and exits.
    const gone = new Promise((_, reject) => {
      child.once('error', (e) => reject(new Error(`Chrome could not start: ${e.message}`)));
      child.once('exit', () => reject(new Error('The clip browser closed right away. It may already be open from an earlier run: close that window and try again.')));
    });
    gone.catch(() => {}); // only matters while starting
    child.once('exit', () => {
      if (this.child === child && this.state === 'open') this.#stopped(null);
    });
    cdp.on('event', (method, params, sessionId) => this.#event(method, params, sessionId));

    await Promise.race([
      cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }] }),
      gone,
    ]);
    const blank = [...this.pages.values()].map((p) => p.targetId); // the empty tab Chrome opens by itself
    let last = null;
    for (const url of startUrls) last = (await Promise.race([cdp.send('Target.createTarget', { url }), gone])).targetId;
    if (last) {
      for (const targetId of blank) cdp.send('Target.closeTarget', { targetId }).catch(() => {});
      cdp.send('Target.activateTarget', { targetId: last }).catch(() => {});
    }
  }

  #stopped(error) {
    const child = this.child;
    this.state = 'closed';
    this.error = error || null;
    this.pages.clear();
    this.child = null;
    this.cdp = null;
    this.starting = null;
    if (child && child.exitCode === null) child.kill();
    this.emit('closed');
  }

  #event(method, params, sessionId) {
    if (method === 'Target.attachedToTarget') return void this.#attached(params);
    if (method === 'Target.detachedFromTarget') return void this.pages.delete(params.sessionId);
    const page = sessionId && this.pages.get(sessionId);
    if (!page) return;
    switch (method) {
      case 'Page.frameNavigated':
        if (!params.frame.parentId) {
          page.url = params.frame.url;
          page.frameId = params.frame.id;
          page.contextId = null;
          this.#bind(page);
        }
        break;
      case 'Page.navigatedWithinDocument':
        if (params.frameId === page.frameId) page.url = params.url;
        break;
      case 'Network.responseReceived':
        if (wantsBody(params.response.url, params.type, params.response.mimeType)) {
          page.requests.set(params.requestId, { url: params.response.url, type: params.type });
        }
        break;
      case 'Network.loadingFinished': {
        const r = page.requests.get(params.requestId);
        if (!r) break;
        page.requests.delete(params.requestId);
        this.cdp
          .send('Network.getResponseBody', { requestId: params.requestId }, sessionId)
          .then(({ body, base64Encoded }) => {
            const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
            const n = r.type === 'Document' ? this.opts.store.ingestHtml(text) : this.opts.store.ingestBody(text);
            if (n) this.emit('captured', n, r.url);
          })
          .catch(() => {}); // the page moved on before we could read it: nothing to do
        break;
      }
      case 'Network.loadingFailed':
        page.requests.delete(params.requestId);
        break;
      case 'Runtime.bindingCalled':
        if (params.name === BINDING) this.#fromPanel(page, params);
        break;
    }
  }

  async #attached({ sessionId, targetInfo, waitingForDebugger }) {
    const cdp = this.cdp;
    const resume = () => (waitingForDebugger ? cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {}) : null);
    if (targetInfo.type !== 'page') return void resume();
    const page = { sessionId, targetId: targetInfo.targetId, url: targetInfo.url, title: targetInfo.title, frameId: null, contextId: null, requests: new Map() };
    this.pages.set(sessionId, page);
    this.emit('page', page);
    try {
      await Promise.all([
        cdp.send('Page.enable', {}, sessionId),
        cdp.send('Network.enable', { maxTotalBufferSize: 256 * 1024 * 1024, maxResourceBufferSize: 32 * 1024 * 1024 }, sessionId),
        cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: this.opts.panelSource(), worldName: WORLD, runImmediately: true }, sessionId),
      ]);
      if (!waitingForDebugger) await this.#bind(page); // a page that was already showing
    } catch {
      /* the tab closed while we were setting it up */
    }
    await resume();
  }

  /** Give the panel in this page's current document its way to send messages to us. */
  async #bind(page) {
    const cdp = this.cdp;
    if (!cdp) return;
    try {
      if (!page.frameId) page.frameId = (await cdp.send('Page.getFrameTree', {}, page.sessionId)).frameTree.frame.id;
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: page.frameId, worldName: WORLD }, page.sessionId);
      await cdp.send('Runtime.addBinding', { name: BINDING, executionContextId }, page.sessionId);
      page.contextId = executionContextId;
      await cdp.send('Runtime.evaluate', { contextId: executionContextId, expression: 'globalThis.__ssReady && globalThis.__ssReady()' }, page.sessionId);
    } catch {
      /* the page navigated again before we finished: the next load binds again */
    }
  }

  #fromPanel(page, params) {
    page.contextId = params.executionContextId;
    let msg;
    try {
      msg = JSON.parse(params.payload);
    } catch {
      return;
    }
    Promise.resolve()
      .then(() => this.opts.onPanel(msg, page))
      .then(
        (reply) => {
          if (msg.id != null) this.sendToPanel(page, { re: msg.id, ...(reply || {}) });
        },
        (err) => {
          if (msg.id != null) this.sendToPanel(page, { re: msg.id, error: err.message || 'Something went wrong' });
        },
      );
  }

  /** Deliver a message to the panel in one page. */
  sendToPanel(page, obj) {
    if (!this.cdp || page.contextId == null) return;
    const expression = `globalThis.__ssRecv && globalThis.__ssRecv(${JSON.stringify(JSON.stringify(obj))})`;
    this.cdp.send('Runtime.evaluate', { contextId: page.contextId, expression }, page.sessionId).catch(() => {});
  }

  /** Deliver a message to the panel in every open page (for example: a download finished). */
  broadcast(obj) {
    for (const page of this.pages.values()) this.sendToPanel(page, obj);
  }

  async focus() {
    if (!this.cdp) return;
    const pages = [...this.pages.values()];
    const page = pages.reverse().find((p) => /instagram\.com/.test(p.url)) || pages[0];
    if (page) await this.cdp.send('Page.bringToFront', {}, page.sessionId).catch(() => {});
    else await this.cdp.send('Target.createTarget', { url: this.opts.startUrls?.at(-1) || 'about:blank', newWindow: true }).catch(() => {});
  }

  /** Close the window politely; force it if it does not go. */
  async close() {
    const child = this.child;
    if (!child) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    this.cdp?.send('Browser.close').catch(() => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
    await exited;
    clearTimeout(timer);
  }
}
