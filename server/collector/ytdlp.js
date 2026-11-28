// yt-dlp is the fallback for pages where the browser did not hand us a file link, and for links from any other
// site (TikTok, YouTube Shorts, X, Reddit and so on). It runs without cookies: it never uses the owner's logins.
import crypto from 'node:crypto';
import path from 'node:path';
import { run } from '../lib/ff.js';
import { shortcodeFromUrl } from './instagram.js';

function friendly(stderr) {
  const line = String(stderr).split('\n').reverse().find((l) => l.startsWith('ERROR:')) || '';
  const msg = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]+:\s*)?/, '').trim();
  if (/login|log in|sign in|cookies|rate.?limit|not available/i.test(msg)) return 'This site wants a login for that link, so it cannot be fetched from outside the browser.';
  if (/unsupported url|no video/i.test(msg)) return 'No video was found at that link.';
  return msg ? msg.slice(0, 200) : 'That link could not be read.';
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A link to Instagram itself. yt-dlp is never pointed at one: the collector must not ask Instagram for
 * anything by itself. Instagram clips come only from what the owner's own page was sent.
 */
export function onInstagram(url) {
  try {
    return /(^|\.)(instagram\.com|instagr\.am)$/i.test(new URL(String(url)).hostname);
  } catch {
    return false;
  }
}
const INSTAGRAM_IN_BROWSER_ONLY = 'This is an Instagram link. Open the post in the clip browser and press S there.';

// yt-dlp's readers for ordinary web pages name a video after the last part of the address only, so two different
// pages can share a name. For those the whole address becomes part of the key.
const NAMED_BY_ADDRESS = new Set(['generic', 'html5mediaembed', 'web']);

/** The account's handle. Sites put it in different fields; a bare number is an internal id, not a handle. */
function account(info, site) {
  const order = site === 'instagram' ? [info.channel, info.uploader_id, info.uploader] : site === 'tiktok' ? [info.uploader, info.channel, info.uploader_id] : [info.uploader_id, info.channel, info.uploader];
  const names = order.filter(Boolean).map((s) => String(s).replace(/^@/, ''));
  return names.find((s) => !/^\d+$/.test(s)) || names[0] || null;
}

/**
 * Ask yt-dlp what is at a link. Returns the same shape the Instagram reader gives, with site and key added:
 *   {site, key, url, username, caption, taken_at, product, complete, items: [{index, kind, via: 'ytdlp', ...}]}
 */
export async function resolveLink(cfg, url) {
  if (onInstagram(url)) throw new Error(INSTAGRAM_IN_BROWSER_ONLY);
  const r = await run(cfg.ytdlp, ['-J', '--no-warnings', '--no-playlist', '--', url], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error(friendly(r.stderr));
  let info;
  try {
    info = JSON.parse(r.stdout);
  } catch {
    throw new Error('That link could not be read.');
  }
  const entries = info._type === 'playlist' ? (info.entries || []).filter(Boolean) : [info];
  if (!entries.length) throw new Error('No video was found at that link.');
  const first = entries[0];
  const site = String(info.extractor_key || first.extractor_key || 'web').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const igCode = shortcodeFromUrl(url);
  const stamp = num(info.timestamp ?? first.timestamp);
  const id = String(info.id || first.id);
  const pageUrl = info.webpage_url || first.webpage_url || url;
  return {
    site: igCode ? 'instagram' : site,
    key: igCode || (NAMED_BY_ADDRESS.has(site) ? `${id}_${crypto.createHash('sha1').update(pageUrl).digest('hex').slice(0, 8)}` : id),
    url: pageUrl,
    username: account(info, igCode ? 'instagram' : site) || account(first, igCode ? 'instagram' : site),
    caption: info.description || first.description || info.title || first.title || '',
    taken_at: stamp ? new Date(stamp * 1000).toISOString() : null,
    product: 'post',
    complete: true,
    items: entries.map((e, i) => ({
      index: i + 1,
      kind: 'video',
      via: 'ytdlp',
      url: null,
      width: num(e.width),
      height: num(e.height),
      duration: num(e.duration),
      thumb: e.thumbnail || null,
    })),
  };
}

/** Download one video with yt-dlp into `dest` (an .mp4 path). `item` picks entry n of a multi-item link. */
export async function downloadWithYtdlp(cfg, url, dest, { item, of } = {}) {
  if (onInstagram(url)) throw new Error(INSTAGRAM_IN_BROWSER_ONLY);
  const args = ['--no-warnings', '--no-progress', '--ffmpeg-location', path.dirname(cfg.ffmpeg), '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b', '--remux-video', 'mp4', '--force-overwrites'];
  if (of > 1 && item) args.push('--playlist-items', String(item));
  else args.push('--no-playlist');
  args.push('-o', dest, '--', url);
  const r = await run(cfg.ytdlp, args, { timeoutMs: 240000 });
  if (r.code !== 0) throw new Error(friendly(r.stderr));
}
