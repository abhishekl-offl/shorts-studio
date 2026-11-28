// A tiny HTTP layer: routes with :params, JSON in and out, static folders, and file serving with Range
// (video seeking needs Range). The server listens on 127.0.0.1 only and refuses requests that come from
// another website, so pages you visit cannot reach it.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(body);
}

/** Send a file, honouring a Range header. `file` must already be a path the caller has checked. */
export function sendFile(req, res, file, { cache = 'no-store' } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new HttpError(404, 'Not found');
  }
  if (!stat.isFile()) throw new HttpError(404, 'Not found');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cache };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
    let end = m[1] && m[2] ? Number(m[2]) : stat.size - 1;
    end = Math.min(end, stat.size - 1);
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return pipeFile(fs.createReadStream(file, { start, end }), res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  pipeFile(fs.createReadStream(file), res);
}

/** pipe() alone leaves the file open when the browser hangs up early (a seek, a closed window): close it. */
function pipeFile(stream, res) {
  res.on('close', () => stream.destroy());
  return stream.pipe(res);
}

/** Join a URL path onto a folder and refuse anything that climbs out of it. */
export function safeJoin(root, rel) {
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new HttpError(403, 'Forbidden');
  return abs;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'Body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createApp({ port, extraOrigins = [] }) {
  const routes = [];
  const statics = [];
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...extraOrigins]);

  const add = (method) => (pattern, handler) => {
    const keys = [];
    const rx = new RegExp(
      '^' +
        pattern.replace(/:([A-Za-z_]+)(\*?)/g, (_, k, star) => {
          keys.push(k);
          return star ? '(.+)' : '([^/]+)';
        }) +
        '/?$',
    );
    routes.push({ method, rx, keys, handler });
  };

  async function handle(req, res) {
    // Only this machine's own pages may talk to the server.
    if (!allowedHosts.has(req.headers.host)) throw new HttpError(403, 'Forbidden host');
    if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) throw new HttpError(403, 'Forbidden origin');

    const url = new URL(req.url, `http://${req.headers.host}`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HttpError(400, 'Bad path');
    }
    const method = req.method === 'HEAD' ? 'GET' : req.method;

    // A picture, a video tag or a link on another site sends no Origin header, but the browser still says the
    // request came from another site. Refuse those too. One thing stays open: following a link to one of our
    // pages (the editor link may be clicked on another site).
    const from = req.headers['sec-fetch-site'];
    if (!req.headers.origin && (from === 'cross-site' || from === 'same-site')) {
      const pageLoad = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      if (!pageLoad || /^\/(api|file|clips)(\/|$)/.test(pathname)) throw new HttpError(403, 'Forbidden origin');
    }

    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
      const ctx = {
        params,
        query: Object.fromEntries(url.searchParams),
        raw: (limit = 64 * 1024 * 1024) => readBody(req, limit),
        json: async () => {
          const buf = await readBody(req, 16 * 1024 * 1024);
          return buf.length ? JSON.parse(buf.toString('utf8')) : {};
        },
      };
      const out = await r.handler(req, res, ctx);
      if (out !== undefined && !res.headersSent) sendJson(res, out);
      return;
    }

    if (method === 'GET') {
      for (const s of statics) {
        if (!pathname.startsWith(s.prefix)) continue;
        let rel = pathname.slice(s.prefix.length);
        if (rel === '' || rel.endsWith('/')) rel += 'index.html';
        const file = safeJoin(s.dir, rel);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(req, res, file);
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
          res.writeHead(302, { Location: pathname + '/' });
          return res.end();
        }
      }
    }
    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err.status || 500;
      if (status >= 500) console.error(`${req.method} ${req.url}`, err);
      if (!res.headersSent) sendJson(res, { error: err.message || 'Server error' }, status);
      else res.end();
    });
  });

  return {
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    patch: add('PATCH'),
    delete: add('DELETE'),
    /** Serve a folder under a URL prefix. Checked after routes, in the order added. */
    static: (prefix, dir) => statics.push({ prefix, dir }),
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve(server));
      }),
    server,
  };
}
