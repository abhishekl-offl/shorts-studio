// Everything drawn over the picture: text screens, arrows, words over the video, captions that follow the voice,
// and the channel's own mark. The editor preview and the export page both call drawOverlays(), so the export
// matches the preview exactly. (Reactions are pictures and videos: the player and ffmpeg place those.)
import { EPS, arrowAt, captionWords, end, rankEntries, videoItemAt } from './model.js';

/** Looks a text item can have. x, y is the centre of the text block in a 1080 x 1920 frame. */
export const TEXT_STYLES = {
  title: { name: 'Title', family: 'Raleway', weight: 700, size: 92, color: '#FFFFFF', stroke: '#000000', strokeW: 14, x: 540, y: 250, w: 980, lineH: 1.1 },
  label: { name: 'Label', family: 'Raleway', weight: 700, size: 62, color: '#FFFFFF', stroke: '#000000', strokeW: 10, x: 540, y: 1480, w: 940, lineH: 1.12 },
  rank: { name: 'Rank number', family: 'Raleway', weight: 700, size: 230, color: '#00E5FF', stroke: '#000000', strokeW: 18, x: 540, y: 430, w: 900, lineH: 1 },
  card: { name: 'Text screen', family: 'Raleway', weight: 700, size: 104, color: '#FFFFFF', stroke: null, strokeW: 0, x: 540, y: 960, w: 920, lineH: 1.14, bg: '#0B0B12' },
};

let fontsPromise = null;
/** Load the fonts the overlays use. Raleway and Source Serif ship with the app; Apple Chancery is a Mac font. */
export function loadFonts() {
  fontsPromise ||= (async () => {
    const faces = [
      new FontFace('Raleway', 'url(/editor/fonts/Raleway-400-700-latin.woff2)', { weight: '400 700' }),
      new FontFace('Source Serif', 'url(/editor/fonts/SourceSerifPro-600-latin.woff2)', { weight: '600' }),
    ];
    for (const f of faces) document.fonts.add(await f.load());
    await Promise.all([document.fonts.load('700 60px Raleway'), document.fonts.load('600 60px "Source Serif"'), document.fonts.load('54px "Apple Chancery"')]);
  })();
  return fontsPromise;
}

// ---- the shared layout and the channels' own marks (data/layout.json, data/channels.json) ----
export const assets = { layout: {}, channels: {}, marks: {} };
let assetsPromise = null;

/** Load the layout and the channel marks, and take the text looks from the layout. Call once before drawing. */
export function loadAssets() {
  assetsPromise ||= (async () => {
    await loadFonts();
    const r = await fetch('/api/layout');
    const { layout, channels } = await r.json();
    assets.layout = layout || {};
    assets.channels = channels || {};
    for (const [id, ch] of Object.entries(assets.channels)) {
      if (!ch || !ch.mark) continue;
      const img = new Image();
      img.src = ch.mark;
      try {
        await img.decode();
        assets.marks[id] = img;
      } catch {
        /* drawn without the logo */
      }
    }
    const fromLayout = (key, s) => {
      const L = assets.layout[key];
      if (!L) return;
      Object.assign(s, {
        ...(L.font ? { family: L.font } : {}),
        ...(L.weight ? { weight: Math.min(700, L.weight) } : {}),
        ...(L.size ? { size: L.size } : {}),
        ...(L.color ? { color: L.color } : {}),
        ...(L.stroke !== undefined ? { stroke: L.stroke } : {}),
        ...(L.stroke_w !== undefined ? { strokeW: L.stroke_w } : {}),
        ...(L.x !== undefined ? { x: L.x } : {}),
        ...(L.y !== undefined ? { y: L.y } : {}),
        ...(L.w !== undefined ? { w: L.w } : {}),
      });
    };
    fromLayout('title', TEXT_STYLES.title);
    fromLayout('rank', TEXT_STYLES.rank);
    fromLayout('label', TEXT_STYLES.label);
  })();
  return assetsPromise;
}

// ---- arrows ----
const ARROW = { color: '#FF1F1F', stroke: '#FFFFFF', stroke_w: 10, length: 260, width: 120 };

/** How an arrow looks at time t: it pops in, bobs gently towards what it points at, and fades out. */
function arrowPhase(it, t) {
  const u = t - it.start;
  const k = Math.min(1, u / 0.18);
  const pop = 1 - (1 - k) ** 3;
  const alpha = Math.max(0, Math.min(1, (end(it) - t) / 0.12));
  const bob = it.bob === false ? 0 : ((1 - Math.cos(u * Math.PI * 2 * 1.6)) / 2) * 18; // 0 to 18 px back from the tip
  return { pop, alpha, bob };
}

function drawArrow(g, it, t) {
  const st = { ...ARROW, ...(assets.layout.arrow || {}), ...(it.color ? { color: it.color } : {}) };
  const p = arrowAt(it, t);
  const ph = arrowPhase(it, t);
  const L = st.length * (it.size || 1);
  const W = st.width * (it.size || 1);
  const hl = L * 0.44; // head length
  const hw = W / 2; // head half width
  const sw = W * 0.2; // shaft half width
  g.save();
  g.globalAlpha = ph.alpha;
  g.translate(p.x, p.y);
  g.rotate(((p.angle ?? 135) * Math.PI) / 180); // it points along +x: the tip is at the origin
  g.translate(-ph.bob, 0);
  g.scale(ph.pop, ph.pop);
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(-hl, -hw);
  g.lineTo(-hl, -sw);
  g.lineTo(-L, -sw);
  g.lineTo(-L, sw);
  g.lineTo(-hl, sw);
  g.lineTo(-hl, hw);
  g.closePath();
  g.lineJoin = 'round';
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 18;
  g.shadowOffsetY = 6;
  if (st.stroke && st.stroke_w) {
    g.strokeStyle = st.stroke;
    g.lineWidth = st.stroke_w * 2; // half of it is hidden under the fill
    g.stroke();
    g.shadowColor = 'transparent';
  }
  g.fillStyle = st.color;
  g.fill();
  g.restore();
}

// ---- ranking: the title, and the numbers worked out from the clip order ----
const RANK_LIST = { x: 150, y0: 620, gap: 120, size: 92, label_size: 50, w: 640 };

function rankPop(t, start) {
  const k = Math.min(1, Math.max(0, (t - start) / 0.22));
  return 1 - (1 - k) ** 3;
}

function drawRanking(g, project, t) {
  const R = project.ranking;
  if (!R) return;
  if (R.title) drawBlock(g, R.title, styleOf({ style: 'title' }, 'title'));
  const entries = rankEntries(project);
  const now = entries.find((e) => t >= e.start - EPS && t < e.end - EPS);
  if ((R.style || 'big') === 'big') {
    if (now) {
      const p = rankPop(t, now.start);
      drawBlock(g, `#${now.n}`, styleOf({ style: 'rank' }, 'rank'), Math.min(1, p * 1.4), 0.6 + 0.4 * p);
    }
    return;
  }
  // a list of every number; an entry's label fills in from the moment it starts, the one playing stands out
  const L = { ...RANK_LIST, ...(assets.layout.rank_list || {}) };
  const st = styleOf({ style: 'rank' }, 'rank');
  const byN = new Map(entries.map((e) => [e.n, e]));
  const ns = [...byN.keys()].sort((a, b) => a - b);
  ns.forEach((n, i) => {
    const e = byN.get(n);
    const y = L.y0 + i * L.gap;
    const shown = t >= e.start - EPS;
    const playing = now && now.n === n;
    drawBlock(g, `${n}.`, { ...st, size: L.size, x: L.x, y, w: L.size * 3, color: playing ? st.color : '#FFFFFF' }, shown || playing ? 1 : 0.85);
    if (shown && e.label) {
      g.save();
      g.font = `${st.weight} ${L.label_size}px "${st.family}"`;
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.lineJoin = 'round';
      g.globalAlpha = Math.min(1, rankPop(t, e.start) * 1.4);
      if (st.stroke) {
        g.strokeStyle = st.stroke;
        g.lineWidth = Math.max(6, (st.strokeW * L.label_size) / st.size);
        g.strokeText(e.label, L.x + L.size * 0.75, y, L.w);
      }
      g.fillStyle = '#FFFFFF';
      g.fillText(e.label, L.x + L.size * 0.75, y, L.w);
      g.restore();
    }
  });
}

// ---- the channel's own mark: its logo and its name as written on the banner ----
function drawMark(g, project) {
  const ch = assets.channels?.[project.channel];
  if (!ch || project.watermark === false) return;
  const wm = { corner: 'top-left', x: 48, y: 180, h: 64, opacity: 0.85, ...(assets.layout.watermark || {}), ...(project.watermark_pos || {}) };
  const img = assets.marks[project.channel];
  const h = wm.h;
  const oops = ch.style === 'oops';
  g.save();
  g.font = oops ? `600 ${Math.round(h * 0.62)}px "Source Serif"` : `700 ${Math.round(h * 0.56)}px Raleway`;
  g.textBaseline = 'middle';
  const tw = g.measureText(ch.name).width;
  const mw = img ? (h * img.width) / img.height : 0;
  const gap = h * 0.18;
  const padX = oops ? h * 0.28 : 0;
  const total = mw + gap + tw + padX * 2;
  const x = wm.corner.endsWith('right') ? project.width - wm.x - total : wm.x;
  const y = wm.corner.startsWith('bottom') ? project.height - wm.y - h : wm.y;
  g.globalAlpha = wm.opacity;
  if (oops) {
    // a small cream label like the diary page, so the dark ink reads on any picture
    g.fillStyle = '#EFE2C4';
    g.shadowColor = 'rgba(0,0,0,0.35)';
    g.shadowBlur = 12;
    g.beginPath();
    g.roundRect(x, y, total, h, h * 0.22);
    g.fill();
    g.shadowColor = 'transparent';
    if (img) g.drawImage(img, x + padX * 0.6, y + h * 0.08, mw * 0.84, h * 0.84);
    g.fillStyle = '#26180C';
    g.fillText(ch.name, x + padX * 0.6 + mw * 0.84 + gap, y + h / 2 + h * 0.03);
  } else {
    g.shadowColor = 'rgba(0,0,0,0.55)';
    g.shadowBlur = 10;
    if (img) g.drawImage(img, x, y, mw, h);
    const tx = x + mw + gap;
    const ty = y + h / 2;
    g.fillStyle = '#00E5FF';
    g.fillText(ch.name, tx - 3, ty); // the banner's cyan and pink split
    g.fillStyle = '#FF2BD6';
    g.fillText(ch.name, tx + 3, ty);
    g.shadowColor = 'transparent';
    g.fillStyle = '#FFFFFF';
    g.fillText(ch.name, tx, ty);
  }
  g.restore();
}

/** The box the channel mark covers, in frame pixels (for the checks: our own mark is not another creator's). */
export function markBox(project) {
  const wm = { corner: 'top-left', x: 48, y: 180, h: 64, ...(assets.layout.watermark || {}), ...(project.watermark_pos || {}) };
  return { x: wm.corner.endsWith('right') ? project.width - wm.x - wm.h * 6 : wm.x, y: wm.corner.startsWith('bottom') ? project.height - wm.y - wm.h : wm.y, w: wm.h * 6, h: wm.h };
}

const styleOf = (it, fallback) => {
  const base = TEXT_STYLES[it.style] || TEXT_STYLES[fallback];
  return { ...base, ...(it.size ? { size: it.size } : {}), ...(it.color ? { color: it.color } : {}), ...(it.x != null ? { x: it.x } : {}), ...(it.y != null ? { y: it.y } : {}) };
};

function wrapLines(g, text, maxW) {
  const lines = [];
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && g.measureText(next).width > maxW) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

function drawBlock(g, text, st, alpha = 1, scale = 1) {
  g.save();
  g.globalAlpha = alpha;
  g.translate(st.x, st.y);
  g.scale(scale, scale);
  g.font = `${st.weight} ${st.size}px "${st.family}"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  const lines = wrapLines(g, text, st.w);
  const lh = st.size * st.lineH;
  const y0 = (-(lines.length - 1) * lh) / 2;
  lines.forEach((line, i) => {
    if (st.stroke && st.strokeW) {
      g.strokeStyle = st.stroke;
      g.lineWidth = st.strokeW;
      g.strokeText(line, 0, y0 + i * lh);
    }
    g.fillStyle = st.color;
    g.fillText(line, 0, y0 + i * lh);
  });
  g.restore();
}

/** How visible and how large a text item is at time t: a quick pop on, a quick fade off. */
function textPhase(it, t) {
  const a = t - it.start;
  const b = end(it) - t;
  if (it.anim === 'none') return { alpha: 1, scale: 1 };
  const k = Math.min(1, a / 0.12);
  const ease = 1 - (1 - k) * (1 - k);
  return { alpha: Math.min(ease, Math.min(1, b / 0.1)), scale: 0.9 + 0.1 * ease };
}

// ---- diary captions: a small paper page where each word is written in ink as it is spoken ----

const D = { x: 50, y: 1250, w: 880, h: 196, padL: 40, padR: 36, padT: 20, lh: 76, size: 54, ink: '#26180C', visible: 2 };
const canvasOf = (w, h) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h }));
let paper = null;
let textLayer = null;
let layoutCache = { key: null, words: [] };

function makePaper() {
  const c = canvasOf(D.w, D.h);
  const g = c.getContext('2d');
  const img = g.createImageData(D.w, D.h);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 2;
  for (let y = 0; y < D.h; y++) {
    for (let x = 0; x < D.w; x++) {
      const v = 1 - 0.1 * (((x - D.w / 2) / (D.w / 2)) ** 2 + ((y - D.h / 2) / (D.h / 2)) ** 2);
      const n = (rnd() + rnd() + rnd()) * 2.9; // close to a normal spread of 5
      const i = (y * D.w + x) * 4;
      img.data[i] = 239 * v + n;
      img.data[i + 1] = 226 * v + n;
      img.data[i + 2] = 196 * v + n;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const out = canvasOf(D.w, D.h);
  const o = out.getContext('2d');
  o.beginPath();
  o.roundRect(0, 0, D.w, D.h, 8);
  o.clip();
  o.filter = 'blur(0.6px)';
  o.drawImage(c, 0, 0);
  return out;
}

function diaryLayout(g, words, rev) {
  if (layoutCache.key === rev) return layoutCache.words;
  g.font = `${D.size}px "Apple Chancery"`;
  const space = g.measureText(' ').width;
  const out = [];
  let x = D.padL;
  let line = 0;
  let group = null;
  for (const w of words) {
    if (group !== null && w.group !== group) {
      line++;
      x = D.padL;
    }
    group = w.group;
    const width = g.measureText(w.w).width;
    if (x + width > D.w - D.padR && x > D.padL) {
      line++;
      x = D.padL;
    }
    out.push({ ...w, line, x, width });
    x += width + space;
  }
  layoutCache = { key: rev, words: out };
  return out;
}

function diaryScroll(words, t) {
  let target = 0;
  for (const w of words) {
    if (w.t0 > t) continue;
    const want = Math.max(0, w.line - (D.visible - 1)) * D.lh;
    let k = Math.min(1, (t - w.t0) / 0.3);
    k = k * k * (3 - 2 * k);
    if (want > target) target += (want - target) * k;
  }
  return target;
}

function drawDiary(g, project, t, rev) {
  const words = captionWords(project);
  if (!words.length) return;
  paper ||= makePaper();
  textLayer ||= canvasOf(D.w, D.h);
  const L = textLayer.getContext('2d');
  const lay = diaryLayout(L, words, rev);
  const scroll = diaryScroll(lay, t);
  L.clearRect(0, 0, D.w, D.h);
  L.font = `${D.size}px "Apple Chancery"`;
  L.textBaseline = 'alphabetic';
  L.fillStyle = D.ink;
  const ascent = L.measureText('Ag').fontBoundingBoxAscent;
  for (const w of lay) {
    if (t < w.t0) continue;
    const y = D.padT + w.line * D.lh - scroll;
    if (y < -D.lh || y > D.h) continue;
    const p = Math.min(1, (t - w.t0) / Math.max(0.12, Math.min(0.35, w.t1 - w.t0)));
    if (p >= 1) L.fillText(w.w, w.x + 2, y + 6 + ascent);
    else {
      // the word being written: shown up to the pen, with a soft wet edge
      const cw = Math.max(1, (w.width + 12) * p);
      L.save();
      L.beginPath();
      L.rect(w.x, y, cw, D.lh + 8);
      L.clip();
      L.fillText(w.w, w.x + 2, y + 6 + ascent);
      const fe = Math.min(14, cw);
      const grad = L.createLinearGradient(w.x + cw - fe, 0, w.x + cw, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.8)');
      L.globalCompositeOperation = 'destination-out';
      L.fillStyle = grad;
      L.fillRect(w.x + cw - fe, y, fe, D.lh + 8);
      L.restore();
      L.fillStyle = D.ink;
    }
  }
  // lines fade as they leave the top or bottom of the page
  L.save();
  L.globalCompositeOperation = 'destination-in';
  const m = L.createLinearGradient(0, 0, 0, D.h);
  m.addColorStop(0, 'rgba(0,0,0,0)');
  m.addColorStop(5 / D.h, 'rgba(0,0,0,0)');
  m.addColorStop(15 / D.h, 'rgba(0,0,0,1)');
  m.addColorStop((D.h - 13) / D.h, 'rgba(0,0,0,1)');
  m.addColorStop((D.h - 3) / D.h, 'rgba(0,0,0,0)');
  m.addColorStop(1, 'rgba(0,0,0,0)');
  L.fillStyle = m;
  L.fillRect(0, 0, D.w, D.h);
  L.restore();

  g.save();
  g.shadowColor = 'rgba(0,0,0,0.47)';
  g.shadowBlur = 28;
  g.shadowOffsetY = 6;
  g.fillStyle = '#EFE2C4';
  g.beginPath();
  g.roundRect(D.x, D.y, D.w, D.h, 8);
  g.fill();
  g.restore();
  g.drawImage(paper, D.x, D.y);
  g.drawImage(textLayer, D.x, D.y);
}

/** Draw every overlay for time t. `rev` changes whenever the project changes (it keys the caption layout). */
export function drawOverlays(g, project, t, rev = 0) {
  g.clearRect(0, 0, project.width, project.height);
  const v = videoItemAt(project, t);
  if (v?.type === 'card') {
    const st = styleOf(v, 'card');
    g.fillStyle = v.bg || st.bg || '#0B0B12';
    g.fillRect(0, 0, project.width, project.height);
    drawBlock(g, v.text, st);
  }
  for (const tr of project.tracks) {
    if (tr.type !== 'graphics' || tr.muted) continue;
    for (const it of tr.items) if (it.type === 'arrow' && t >= it.start - EPS && t < end(it) - EPS) drawArrow(g, it, t);
  }
  for (const tr of project.tracks) {
    if (tr.type !== 'text' || tr.muted) continue;
    for (const it of tr.items) {
      if (t < it.start - EPS || t >= end(it) - EPS) continue;
      const ph = textPhase(it, t);
      drawBlock(g, it.text, styleOf(it, 'label'), ph.alpha, ph.scale);
    }
  }
  if (project.captions?.style === 'diary') drawDiary(g, project, t, rev);
  drawRanking(g, project, t);
  drawMark(g, project);
}

/**
 * A short string that is the same for two times whenever the overlay picture is the same.
 * The export page uses it to send one picture for a run of identical frames.
 */
export function overlayKey(project, t) {
  const parts = [];
  const v = videoItemAt(project, t);
  if (v?.type === 'card') parts.push(`c:${v.id}`);
  for (const tr of project.tracks) {
    if (tr.type !== 'graphics' || tr.muted) continue;
    for (const it of tr.items) {
      if (it.type !== 'arrow' || t < it.start - EPS || t >= end(it) - EPS) continue;
      const p = arrowAt(it, t);
      const ph = arrowPhase(it, t);
      parts.push(`a:${it.id}:${p.x.toFixed(1)}:${p.y.toFixed(1)}:${(p.angle ?? 0).toFixed(1)}:${ph.pop.toFixed(3)}:${ph.alpha.toFixed(3)}:${ph.bob.toFixed(2)}`);
    }
  }
  for (const tr of project.tracks) {
    if (tr.type !== 'text' || tr.muted) continue;
    for (const it of tr.items) {
      if (t < it.start - EPS || t >= end(it) - EPS) continue;
      const ph = textPhase(it, t);
      parts.push(`t:${it.id}:${ph.alpha.toFixed(3)}:${ph.scale.toFixed(3)}`);
    }
  }
  if (project.ranking) {
    const entries = rankEntries(project);
    const now = entries.find((e) => t >= e.start - EPS && t < e.end - EPS);
    const revealed = entries.filter((e) => t >= e.start - EPS).map((e) => e.n).join(',');
    const popping = now && t - now.start < 0.22;
    parts.push(`r:${now?.id || ''}:${revealed}:${popping ? t.toFixed(4) : 'still'}`);
  }
  if (project.captions?.style === 'diary') {
    const words = captionWords(project);
    let shown = 0;
    let moving = false;
    for (const w of words) {
      if (t < w.t0) continue;
      shown++;
      if (t - w.t0 < 0.36) moving = true; // still being written, or the page is still scrolling
    }
    parts.push(moving ? `d:${t.toFixed(4)}` : `d:${shown}`);
  }
  return parts.join('|');
}
