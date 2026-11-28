// "Follow this person": move an arrow with the person its tip points at, through the clip it sits on.
// tools/track.py follows the picture; this file maps between the picture (frame pixels on the 1080 x 1920 Short,
// where the clip fills the clip area of data/layout.json) and the clip's own pixels, and turns the path into
// arrow positions.
import path from 'node:path';
import { cfg, ROOT, resolveSrc } from '../lib/config.js';
import { probe, run } from '../lib/ff.js';
import { HttpError } from '../lib/http.js';
import { readJson } from '../lib/store.js';
import { arrowAt, clipArea, coverRect, end, findItem, fitMode, normalizeProject, videoTrack, viewRect } from '../../web/editor/model.js';

/** Frame pixels <-> source pixels for a clip item at timeline time t, shown in `area` (x, y, w, h on the frame). */
export function mapping(item, info, t, area) {
  const { x: AX, y: AY, w: W, h: H } = area;
  if (fitMode(item, info, area) === 'contain' && !item.view) {
    const s = Math.min(W / info.width, H / info.height);
    const ox = AX + (W - info.width * s) / 2;
    const oy = AY + (H - info.height * s) / 2;
    return { toSrc: (p) => ({ x: (p.x - ox) / s, y: (p.y - oy) / s }), toFrame: (p) => ({ x: p.x * s + ox, y: p.y * s + oy }) };
  }
  const span = Math.max(1e-6, end(item) - item.start);
  const u = Math.min(1, Math.max(0, (t - item.start) / span));
  const r = item.view ? viewRect(item, info.width, info.height, u, W, H) : coverRect(info.width, info.height, W, H);
  const k = W / r[2];
  return { toSrc: (p) => ({ x: r[0] + (p.x - AX) / k, y: r[1] + (p.y - AY) / k }), toFrame: (p) => ({ x: AX + (p.x - r[0]) * k, y: AY + (p.y - r[1]) * k }) };
}

const smooth = (pts, n = 2) =>
  pts.map((p, i) => {
    const w = pts.slice(Math.max(0, i - n), i + n + 1);
    return { ...p, x: w.reduce((s, q) => s + q.x, 0) / w.length, y: w.reduce((s, q) => s + q.y, 0) / w.length };
  });

export async function trackArrow(project, arrowId, from) {
  normalizeProject(project);
  const arrow = findItem(project, arrowId)?.item;
  if (!arrow || arrow.type !== 'arrow') throw new HttpError(404, 'No such arrow.');
  const t0 = Math.max(arrow.start, Math.min(end(arrow) - 0.01, Number.isFinite(from) ? from : arrow.start));
  const clip = videoTrack(project).items.find((v) => v.type === 'clip' && t0 >= v.start - 1e-6 && t0 < end(v) - 1e-6);
  if (!clip) throw new HttpError(400, 'Put the playhead on a clip under the arrow first (an arrow can only follow someone in real footage).');
  const file = resolveSrc(clip.src);
  const info = await probe(file);
  const area = clipArea(readJson(path.join(cfg.dataDir, 'layout.json'), {}), project);
  const tip = arrowAt(arrow, t0);
  const a = ((tip.angle ?? 135) * Math.PI) / 180;
  const ahead = 70; // the person is a little beyond the tip, where it points
  const target = { x: tip.x + Math.cos(a) * ahead, y: tip.y + Math.sin(a) * ahead };
  const src = mapping(clip, info, t0, area).toSrc(target);
  const lo = Math.max(arrow.start, clip.start);
  const hi = Math.min(end(arrow), end(clip));
  const toSrcTime = (t) => clip.in + (t - clip.start);
  const fromSrcTime = (s) => clip.start + (s - clip.in);
  const script = path.join(ROOT, 'tools', 'track.py');
  const go = async (tEnd) => {
    if (Math.abs(tEnd - t0) < 0.05) return { points: [], lost: null };
    const r = await run('python3', [script, cfg.ffmpeg, file, String(toSrcTime(t0)), String(toSrcTime(tEnd)), String(src.x), String(src.y), String(info.width), String(info.height)], { timeoutMs: 120000 });
    if (r.code !== 0) throw new Error(`The tracker failed: ${r.stderr.trim().split('\n').pop()}`);
    return JSON.parse(r.stdout);
  };
  const [fwd, back] = await Promise.all([go(hi), go(lo)]);
  const pts = [...back.points.reverse(), ...fwd.points.slice(1)]
    .map(([st, x, y]) => {
      const t = fromSrcTime(st);
      const f = mapping(clip, info, t, area).toFrame({ x, y });
      return { t, x: f.x - Math.cos(a) * ahead, y: f.y - Math.sin(a) * ahead };
    })
    .sort((p, q) => p.t - q.t);
  const keys = smooth(pts)
    .filter((_, i) => i % 2 === 0)
    .map((p) => ({ t: Math.round((p.t - arrow.start) * 1000) / 1000, x: Math.round(p.x), y: Math.round(p.y), angle: Math.round(tip.angle ?? 135) }));
  if (!keys.length) throw new HttpError(400, 'Could not follow anything there. Put the tip right next to the person and try again.');
  const lostAt = fwd.lost != null ? fromSrcTime(fwd.lost) : back.lost != null ? fromSrcTime(back.lost) : null;
  return { keys, lost: lostAt };
}
