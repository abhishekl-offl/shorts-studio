// Find Instagram posts inside data the page already received, and turn each into one plain shape:
//   {shortcode, pk, username, caption, taken_at, product, complete,
//    items: [{index, kind: 'video'|'image', url, width, height, duration, thumb}]}
// Nothing here talks to Instagram. It only reads JSON that the browser was sent while the owner browsed.
// The walker does not depend on query names (those change often): it looks for the shape of a post.

const CODE = /^[A-Za-z0-9_-]{5,40}$/;
const MEDIA_KEYS = ['"video_versions"', '"image_versions2"', '"carousel_media"', '"video_url"', '"display_url"', '"edge_sidecar_to_children"'];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The post code in an Instagram link, or null. Works for /p/, /reel/, /reels/, /tv/ and /<user>/p/ links. */
export function shortcodeFromUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return null;
  }
  // the link must be ON Instagram: another site's address may merely contain "instagram.com/reel/..."
  if (!/(^|\.)instagram\.com$/i.test(u.hostname)) return null;
  const m = /^\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(u.pathname);
  if (!m || !CODE.test(m[2]) || m[2] === 'audio') return null;
  return m[2];
}

export function permalink(shortcode, product) {
  return `https://www.instagram.com/${product === 'reel' ? 'reel' : 'p'}/${shortcode}/`;
}

function pickVideo(versions) {
  let best = null;
  for (const v of versions) {
    if (!v || typeof v.url !== 'string') continue;
    const area = (v.width || 0) * (v.height || 0);
    if (!best || area > best.area) best = { url: v.url, width: num(v.width), height: num(v.height), area };
  }
  return best;
}

/** Largest image, and a small one of the same shape for a thumbnail. */
function pickImages(node) {
  const cands = (node?.image_versions2?.candidates || []).filter((c) => c && typeof c.url === 'string');
  if (!cands.length) return { large: null, small: null };
  const byWidth = [...cands].sort((a, b) => (a.width || 0) - (b.width || 0));
  const large = byWidth[byWidth.length - 1];
  const shape = large.width && large.height ? large.width / large.height : null;
  const sameShape = byWidth.filter((c) => !shape || !c.width || !c.height || Math.abs(c.width / c.height - shape) < 0.06);
  const small = sameShape.find((c) => (c.width || 0) >= 240) || large;
  return { large, small };
}

function itemFromApi(c, index) {
  const { large, small } = pickImages(c);
  const vid = Array.isArray(c.video_versions) && c.video_versions.length ? pickVideo(c.video_versions) : null;
  if (vid) {
    return { index, kind: 'video', url: vid.url, width: vid.width ?? num(c.original_width), height: vid.height ?? num(c.original_height), duration: num(c.video_duration), thumb: small?.url ?? null };
  }
  if (large) {
    const item = { index, kind: 'image', url: large.url, width: num(large.width), height: num(large.height), duration: null, thumb: small?.url ?? large.url };
    if (c.media_type === 2) item.missing_video = true; // a video whose file link was not in this response
    return item;
  }
  return null;
}

function itemFromGraph(c, index) {
  const dims = c.dimensions || {};
  const thumb = c.display_resources?.[0]?.src || c.thumbnail_src || c.display_url || null;
  if (c.is_video && typeof c.video_url === 'string') {
    return { index, kind: 'video', url: c.video_url, width: num(dims.width), height: num(dims.height), duration: num(c.video_duration), thumb };
  }
  if (typeof c.display_url === 'string') {
    const item = { index, kind: 'image', url: c.display_url, width: num(dims.width), height: num(dims.height), duration: null, thumb };
    if (c.is_video) item.missing_video = true;
    return item;
  }
  return null;
}

function finish(base, items) {
  items = items.filter(Boolean).map((it, i) => ({ ...it, index: i + 1 }));
  if (!items.length) return null;
  const complete = !items.some((it) => it.missing_video);
  for (const it of items) delete it.missing_video;
  return { ...base, complete, items };
}

/** New API shape: {code, video_versions | image_versions2 | carousel_media, user, caption, ...} */
function fromApiNode(n) {
  const kids = Array.isArray(n.carousel_media) && n.carousel_media.length ? n.carousel_media : [n];
  const caption = typeof n.caption === 'string' ? n.caption : typeof n.caption?.text === 'string' ? n.caption.text : '';
  return finish(
    {
      shortcode: n.code,
      pk: n.pk != null ? String(n.pk) : n.id != null ? String(n.id).split('_')[0] : null,
      username: n.user?.username || n.owner?.username || null,
      caption,
      taken_at: num(n.taken_at) ? new Date(n.taken_at * 1000).toISOString() : null,
      product: n.product_type === 'clips' ? 'reel' : 'post',
    },
    kids.map((c, i) => itemFromApi(c, i + 1)),
  );
}

/** Older GraphQL shape: {shortcode, video_url | display_url | edge_sidecar_to_children, owner, ...} */
function fromGraphNode(n) {
  const edges = n.edge_sidecar_to_children?.edges;
  const kids = Array.isArray(edges) && edges.length ? edges.map((e) => e?.node).filter(Boolean) : [n];
  return finish(
    {
      shortcode: n.shortcode,
      pk: n.id != null ? String(n.id) : null,
      username: n.owner?.username || null,
      caption: n.edge_media_to_caption?.edges?.[0]?.node?.text || '',
      taken_at: num(n.taken_at_timestamp) ? new Date(n.taken_at_timestamp * 1000).toISOString() : null,
      product: n.product_type === 'clips' ? 'reel' : 'post',
    },
    kids.map((c, i) => itemFromGraph(c, i + 1)),
  );
}

function asMedia(o) {
  if (typeof o.code === 'string' && CODE.test(o.code) && (Array.isArray(o.video_versions) || o.image_versions2 || Array.isArray(o.carousel_media))) {
    return fromApiNode(o);
  }
  if (typeof o.shortcode === 'string' && CODE.test(o.shortcode) && (typeof o.video_url === 'string' || typeof o.display_url === 'string' || o.edge_sidecar_to_children)) {
    return fromGraphNode(o);
  }
  return null;
}

/** Walk any JSON value and return every post found in it. Does not look inside a post it has found. */
export function findMedia(value) {
  const found = [];
  const stack = [value];
  let seen = 0;
  while (stack.length && seen < 400000) {
    const v = stack.pop();
    seen++;
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i] === 'object') stack.push(v[i]);
      continue;
    }
    const media = asMedia(v);
    if (media) {
      found.push(media);
      continue;
    }
    for (const k in v) if (v[k] && typeof v[k] === 'object') stack.push(v[k]);
  }
  return found;
}

/** A response body may hold one JSON document, several (one per line), or start with `for (;;);`. */
export function parseBodies(text) {
  let t = String(text).trim();
  if (t.startsWith('for (;;);')) t = t.slice(9).trim();
  if (!t) return [];
  try {
    return [JSON.parse(t)];
  } catch {
    const out = [];
    for (let line of t.split('\n')) {
      line = line.trim();
      if (line.startsWith('for (;;);')) line = line.slice(9).trim();
      if (!line || (line[0] !== '{' && line[0] !== '[')) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* not JSON: skip this line */
      }
    }
    return out;
  }
}

/** The JSON blobs a page ships inside <script type="application/json"> tags (only those that mention media). */
export function jsonBlobsFromHtml(html) {
  const out = [];
  const rx = /<script\b[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = rx.exec(html))) {
    const text = m[1];
    if (!MEDIA_KEYS.some((k) => text.includes(k))) continue;
    try {
      out.push(JSON.parse(text));
    } catch {
      /* skip a blob that is not plain JSON */
    }
  }
  return out;
}

const weight = (m) => m.items.length * 10 + m.items.filter((it) => it.kind === 'video').length * 5 + (m.complete ? 1 : 0);

/** Posts seen so far, by shortcode. Keeps the newest complete copy; forgets the oldest past `max`. */
export class MediaStore {
  constructor(max = 3000) {
    this.max = max;
    this.map = new Map();
  }

  get(shortcode) {
    return this.map.get(shortcode) || null;
  }

  /** Returns true if this copy was kept. A thinner copy (fewer items, no video link) never replaces a fuller one. */
  put(media) {
    const old = this.map.get(media.shortcode);
    if (old && weight(media) < weight(old)) return false;
    this.map.delete(media.shortcode);
    this.map.set(media.shortcode, { ...media, username: media.username || old?.username || null, seen: Date.now() });
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    return true;
  }

  ingestJson(value) {
    let n = 0;
    for (const m of findMedia(value)) if (this.put(m)) n++;
    return n;
  }

  ingestBody(text) {
    if (!MEDIA_KEYS.some((k) => text.includes(k))) return 0;
    let n = 0;
    for (const doc of parseBodies(text)) n += this.ingestJson(doc);
    return n;
  }

  ingestHtml(html) {
    let n = 0;
    for (const doc of jsonBlobsFromHtml(html)) n += this.ingestJson(doc);
    return n;
  }
}
