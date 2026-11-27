// Chrome DevTools Protocol over a pipe. Chrome started with --remote-debugging-pipe reads commands on its
// file descriptor 3 and writes replies and events on 4, as JSON messages separated by a NUL byte.
// A pipe (not a port) means only the process that started Chrome can control it.
//
// For tools and tests only: hidden throwaway Chromes that take pictures or run checks. Never attach this to the
// owner's clip browser. A debugger there marks his logged-in browsing as automated (navigator.webdriver is true).
import { EventEmitter } from 'node:events';

export class Cdp extends EventEmitter {
  /** @param writable our end of Chrome's fd 3   @param readable our end of Chrome's fd 4 */
  constructor(writable, readable) {
    super();
    this.w = writable;
    this.nextId = 1;
    this.pending = new Map(); // id -> {resolve, reject, method}
    this.closed = false;
    let parts = [];
    readable.on('data', (chunk) => {
      let start = 0;
      for (;;) {
        const i = chunk.indexOf(0, start);
        if (i === -1) {
          if (start < chunk.length) parts.push(chunk.subarray(start));
          break;
        }
        parts.push(chunk.subarray(start, i));
        const text = Buffer.concat(parts).toString('utf8');
        parts = [];
        start = i + 1;
        if (text) this.#message(text);
      }
    });
    const end = () => this.#close();
    readable.on('end', end);
    readable.on('close', end);
    readable.on('error', end);
    writable.on('error', end);
  }

  /** Send one command. Rejects with the browser's error message, prefixed by the method name. */
  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error(`${method}: browser connection is closed`));
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.w.write(JSON.stringify(msg) + '\0');
    });
  }

  #message(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return; // a torn message can only happen while the browser is dying
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    } else if (msg.method) {
      this.emit('event', msg.method, msg.params || {}, msg.sessionId);
    }
  }

  #close() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error(`${p.method}: browser connection closed`));
    this.pending.clear();
    this.emit('close');
  }
}
