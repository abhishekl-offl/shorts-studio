// Runs in Instagram's own page world, before the page's scripts. It listens in on the answers the page gets to its
// own data requests, so Shorts Studio learns each post's video file link without asking Instagram for anything.
//
// Rules this file must keep:
//   - It never makes a request. It only reads copies of answers the page asked for itself.
//   - It never changes what the page gets: the same promise, the same response, the same events.
//   - It never throws into page code. Every step of ours sits inside its own try.
//   - It does not hide itself. It is a plain wrapper around fetch and XMLHttpRequest.open.
//
// The copies go to the panel (which lives in the extension's separate script world) as a named DOM event. A DOM
// event is used instead of window.postMessage so the page's own message listeners are never handed our data.
(() => {
  'use strict';
  const EVENT = 'shorts-studio-capture';
  const WANTED_PATH = /^\/(graphql\/|api\/v1\/)/;
  const MENTIONS_MEDIA = /"(video_versions|image_versions2|carousel_media|video_url|display_url|edge_sidecar_to_children)"/;
  const MAX = 24 * 1024 * 1024;

  /** The path, if this is one of the page's own data requests to its own site. Otherwise null. */
  function wantedPath(url) {
    try {
      const u = new URL(String(url), location.href);
      return u.origin === location.origin && WANTED_PATH.test(u.pathname) ? u.pathname : null;
    } catch {
      return null;
    }
  }

  function handOver(path, text) {
    try {
      if (typeof text !== 'string' || text.length < 20 || text.length > MAX || !MENTIONS_MEDIA.test(text)) return;
      const detail = JSON.stringify({ url: path, body: text });
      // later, not now: the page's own handling of this answer goes first
      setTimeout(() => {
        try {
          document.dispatchEvent(new CustomEvent(EVENT, { detail }));
        } catch {
          /* nothing to do */
        }
      }, 0);
    } catch {
      /* nothing to do */
    }
  }

  // ---- fetch: return exactly what the real fetch returns; read a copy of the answer on the side
  const realFetch = window.fetch;
  if (typeof realFetch === 'function') {
    window.fetch = function fetch(input) {
      const promise = realFetch.apply(this, arguments); // every argument goes through untouched
      try {
        const path = wantedPath(input && typeof input === 'object' && 'url' in input ? input.url : input);
        if (path) {
          promise.then(
            (response) => {
              try {
                response
                  .clone()
                  .text()
                  .then(
                    (text) => handOver(path, text),
                    () => {},
                  );
              } catch {
                /* the body was not readable: skip it */
              }
            },
            () => {},
          );
        }
      } catch {
        /* never let our side break the page's request */
      }
      return promise;
    };
  }

  // ---- XMLHttpRequest: open as usual; when the answer has arrived, read the text that is already there
  const proto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  const realOpen = proto && proto.open;
  if (typeof realOpen === 'function') {
    proto.open = function open(method, url) {
      try {
        const path = wantedPath(url);
        if (path) {
          this.addEventListener('load', () => {
            try {
              if (this.responseType === '' || this.responseType === 'text') handOver(path, this.responseText);
              else if (this.responseType === 'json' && this.response) handOver(path, JSON.stringify(this.response));
            } catch {
              /* nothing to do */
            }
          });
        }
      } catch {
        /* never let our side break the page's request */
      }
      return realOpen.apply(this, arguments);
    };
  }
})();
