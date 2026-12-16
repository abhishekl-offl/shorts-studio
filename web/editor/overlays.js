// Everything drawn over the picture: text screens, arrows, words over the video, captions that follow the voice,
// and the channel's own mark. The editor preview and the export page both call drawOverlays(), so the export
// matches the preview exactly. (Reactions are pictures and videos: the player and ffmpeg place those.)
import { EPS, arrowAt, captionWords, clipArea, end, layoutFor, rankEntries, rankRows, videoItemAt, videoTrack } from './model.js';

/**
 * Looks a text item can have. x, y is the centre of the text block in a 1080 x 1920 frame. data/layout.json
 * overrides them (its title, rank and label, then the project's format). In any text, *words in stars* take
 * the style's accent colour and _words in underscores_ its second accent. A style with maxLines gets smaller
 * (down to minSize) until it fits in that many lines.
 */
export const TEXT_STYLES = {
  title: { name: 'Title', family: 'Raleway', weight: 700, size: 92, color: '#FFFFFF', stroke: '#000000', strokeW: 14, x: 540, y: 250, w: 980, lineH: 1.1, accent: '#00E5FF', accent2: '#FF2BD6', maxLines: 2, minSize: 44 },
  label: { name: 'Label', family: 'Raleway', weight: 700, size: 62, color: '#FFFFFF', stroke: '#000000', strokeW: 10, x: 540, y: 1480, w: 940, lineH: 1.12, accent: '#00E5FF', accent2: '#FF2BD6' },
  rank: { name: 'Rank number', family: 'Raleway', weight: 700, size: 230, color: '#00E5FF', stroke: '#000000', strokeW: 18, x: 540, y: 430, w: 900, lineH: 1 },
  card: { name: 'Text screen', family: 'Raleway', weight: 700, size: 104, color: '#FFFFFF', stroke: null, strokeW: 0, x: 540, y: 960, w: 920, lineH: 1.14, bg: '#0B0B12', accent: '#00E5FF', accent2: '#FF2BD6' },
};

/** A text screen's colour. The player and the export fill the clip area with it; the words go on top. */
export const cardColor = (v) => v?.bg || TEXT_STYLES.card.bg || '#0B0B12';

/** A text style's values as data/layout.json writes them. */
const fromLayout = (L) =>
  !L
    ? {}
    : {
        ...(L.font ? { family: L.font } : {}),
        ...(L.weight ? { weight: Math.min(700, L.weight) } : {}),
        ...(L.size ? { size: L.size } : {}),
        ...(L.color ? { color: L.color } : {}),
        ...(L.stroke !== undefined ? { stroke: L.stroke } : {}),
        ...(L.stroke_w !== undefined ? { strokeW: L.stroke_w } : {}),
        ...(L.x !== undefined ? { x: L.x } : {}),
        ...(L.y !== undefined ? { y: L.y } : {}),
        ...(L.w !== undefined ? { w: L.w } : {}),
        ...(L.accent ? { accent: L.accent } : {}),
        ...(L.accent2 ? { accent2: L.accent2 } : {}),
        ...(L.max_lines ? { maxLines: L.max_lines } : {}),
        ...(L.min_size ? { minSize: L.min_size } : {}),
      };

let fontsPromise = null;
/** Load the fonts the overlays use. Raleway and Source Serif ship with the app; Apple Chancery is a Mac font. */
export function loadFonts() {
  fontsPromise ||= (async () => {
    const faces = [
      // lining digits (straight, cap height) instead of Raleway's old-style ones: tools/lining_digits.py
      new FontFace('Raleway', 'url(/editor/fonts/Raleway-400-700-latin-lnum.woff2)', { weight: '400 700' }),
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
    for (const key of ['title', 'rank', 'label']) Object.assign(TEXT_STYLES[key], fromLayout(assets.layout[key]));
  })();
  return assetsPromise;
}

// ---- arrows ----
// A red block arrow with a black edge (a 3D look) that points at the person: it fades in, pulses gently
// (from full size to 85% and back, about every 0.8 s, around its tip so the tip stays on the person) and fades
// out. Values come from data/layout.json "arrow".
const ARROW = { color: '#FF2A2A', edge: '#000000', edge_depth: 14, stroke: '#000000', stroke_w: 4, length: 230, width: 150, pulse: 0, pulse_s: 0.8, fade_in: 0.13, fade_out: 0.1, land_from: 1.4, land_s: 0.3 };
const arrowStyle = (it) => ({ ...ARROW, ...(assets.layout.arrow || {}), ...(it.color ? { color: it.color } : {}) });

/** How an arrow looks at time t: how visible it is, and its size (it lands from bigger onto the person; an optional pulse). */
function arrowPhase(it, t, st = arrowStyle(it)) {
  const u = t - it.start;
  const alpha = Math.max(0, Math.min(1, u / Math.max(0.01, st.fade_in), (end(it) - t) / Math.max(0.01, st.fade_out)));
  const k = st.land_s > 0 ? Math.min(1, u / st.land_s) : 1;
  const land = 1 + ((st.land_from || 1) - 1) * (1 - k) ** 3; // eases out onto the target
  const pulse = it.pulse === false || !st.pulse ? 1 : 1 - (st.pulse * (1 - Math.cos((u / Math.max(0.1, st.pulse_s)) * Math.PI * 2))) / 2;
  return { alpha, scale: land * pulse };
}

/** The arrow's outline, pointing along +x with its tip at the origin. */
function arrowPath(g, L, W) {
  const hl = L * 0.48; // head length
  const hw = W / 2; // head half width
  const sw = W * 0.22; // shaft half width
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(-hl, -hw);
  g.lineTo(-hl, -sw);
  g.lineTo(-L, -sw);
  g.lineTo(-L, sw);
  g.lineTo(-hl, sw);
  g.lineTo(-hl, hw);
  g.closePath();
}

let arrowLayer = null;
function drawArrow(g, it, t) {
  const st = arrowStyle(it);
  const ph = arrowPhase(it, t, st);
  if (ph.alpha <= 0) return;
  // while it fades, draw it whole on a layer of its own first, so the edge does not show through the face
  let d = g;
  if (ph.alpha < 1) {
    if (!arrowLayer || arrowLayer.width !== g.canvas.width || arrowLayer.height !== g.canvas.height) arrowLayer = canvasOf(g.canvas.width, g.canvas.height);
    d = arrowLayer.getContext('2d');
    d.setTransform(1, 0, 0, 1, 0, 0);
    d.clearRect(0, 0, arrowLayer.width, arrowLayer.height);
    d.setTransform(g.getTransform());
  }
  const p = arrowAt(it, t);
  const k = (it.size || 1) * ph.scale;
  const L = st.length * k;
  const W = st.width * k;
  const depth = (st.edge_depth || 0) * k;
  const angle = ((p.angle ?? 135) * Math.PI) / 180;
  d.save();
  d.lineJoin = 'round';
  if (st.edge && depth > 0) {
    // the block's edge: the same shape stepped down and to the right, behind the face
    d.fillStyle = st.edge;
    const steps = Math.max(1, Math.ceil(depth / 1.5));
    for (let s = steps; s >= 1; s--) {
      const off = (depth * s) / steps;
      d.save();
      d.translate(p.x + off * 0.55, p.y + off);
      d.rotate(angle);
      arrowPath(d, L, W);
      d.fill();
      d.restore();
    }
  }
  d.translate(p.x, p.y);
  d.rotate(angle);
  arrowPath(d, L, W);
  d.fillStyle = st.color;
  d.fill();
  if (st.stroke && st.stroke_w) {
    d.strokeStyle = st.stroke;
    d.lineWidth = st.stroke_w;
    d.stroke();
  }
  d.restore();
  if (d !== g) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = ph.alpha;
    g.drawImage(arrowLayer, 0, 0);
    g.restore();
  }
}

// ---- ranking: the title, and the numbers worked out from the clip order ----
// Two looks. "list": every number down the left from the first frame, each label filling in when its clip
// starts (so the list fills from the bottom), past labels dimmed, numbers 1, 2 and 3 in their own colours.
// "big": one large number while its clip plays. The format's rank_style (data/layout.json) is the default.
const RANK_LIST = { x: 96, y0: 790, y_last_max: 1480, gap: 140, size: 66, label_size: 46, w: 700, colors: ['#FFD84D', '#00E5FF', '#FF2BD6'], stroke_w: 7, past_label_opacity: 0.45 };

function rankPop(t, start) {
  const k = Math.min(1, Math.max(0, (t - start) / 0.22));
  return 1 - (1 - k) ** 3;
}

/** When an entry's label shows: from its clip's start, or `label_at` seconds into the clip (after the payoff). */
function labelTimes(project) {
  const byId = new Map(videoTrack(project).items.map((it) => [it.id, it]));
  return (e) => e.start + Math.max(0, Number(byId.get(e.id)?.label_at) || 0);
}

/** True while the picture is a text screen: the rank numbers are not drawn then. (During a full-screen reaction
 *  they stay on top.) */
function rankingAside(project, t) {
  return videoItemAt(project, t)?.type === 'card';
}

function drawRanking(g, project, t) {
  const R = project.ranking;
  if (!R) return;
  const lay = layoutFor(assets.layout, project);
  if (R.title) drawBlock(g, R.title, styleOf({ style: 'title' }, 'title', project));
  const entries = rankEntries(project);
  const now = entries.find((e) => t >= e.start - EPS && t < e.end - EPS);
  // during a full-screen punchline or a text screen the numbers step aside (only the title band stays)
  if (rankingAside(project, t)) return;
  if ((R.style || lay.rank_style || 'big') === 'big') {
    if (now) {
      const p = rankPop(t, now.start);
      drawBlock(g, `#${now.n}`, styleOf({ style: 'rank' }, 'rank', project), Math.min(1, p * 1.4), 0.6 + 0.4 * p);
    }
    return;
  }
  const L = { ...RANK_LIST, ...(lay.rank_list || {}) };
  const st = styleOf({ style: 'rank' }, 'rank', project);
  // a row per number, top to bottom (a list like 1, 2, 3, 6, 4, or a countdown), also one no clip reaches: it stays empty
  const rows = rankRows(project);
  if (!rows.length) return;
  const step = rows.length > 1 ? Math.min(L.gap, (L.y_last_max - L.y0) / (rows.length - 1)) : L.gap;
  const band = lay.text_band || {};
  const right = Math.min(band.x1_beside_buttons ?? 880, band.x1 ?? 960); // labels stay clear of YouTube's buttons
  g.save();
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.font = `${st.weight} ${L.size}px "${st.family}"`;
  const numW = Math.max(...rows.map((r) => g.measureText(`${r.n}.`).width));
  const revealAt = labelTimes(project);
  rows.forEach(({ n, row, entry }) => {
    const e = entry || { label: '' };
    const y = L.y0 + row * step;
    const past = e.end != null && t >= e.end - EPS; // the number no clip reaches never fades
    g.globalAlpha = past ? (L.past_number_opacity ?? 1) : 1;
    g.font = `${st.weight} ${L.size}px "${st.family}"`;
    if (st.stroke && L.stroke_w) {
      g.strokeStyle = st.stroke;
      g.lineWidth = L.stroke_w * 2; // half of it is under the fill: the outline shows stroke_w wide
      g.strokeText(`${n}.`, L.x, y);
    }
    g.fillStyle = L.colors?.[n - 1] || '#FFFFFF';
    g.fillText(`${n}.`, L.x, y);
    const shownAt = revealAt(e);
    if (!e.label || t < shownAt - EPS) return;
    const lx = L.x + numW + L.size * 0.25;
    const maxW = Math.max(40, Math.min(L.w, right - lx));
    g.globalAlpha = Math.min(1, rankPop(t, shownAt) * 1.4) * (past ? L.past_label_opacity : 1);
    g.font = `${st.weight} ${L.label_size}px "${st.family}"`;
    const label = plainText(e.label);
    if (st.stroke && L.stroke_w) {
      g.strokeStyle = st.stroke;
      g.lineWidth = L.stroke_w * 2 * (L.label_size / L.size);
      g.strokeText(label, lx, y, maxW);
    }
    g.fillStyle = '#FFFFFF';
    g.fillText(label, lx, y, maxW);
  });
  g.restore();
}

// ---- the channel's own mark: its logo and its name as written on the banner ----
/** Where the mark goes for this project: data/layout.json "watermark", then the format's, then the project's. */
function markSpec(project) {
  return { corner: 'top-left', x: 96, y: 256, h: 56, opacity: 0.85, ...(layoutFor(assets.layout, project).watermark || {}), ...(project.watermark_pos || {}) };
}
const markX = (wm, total, W) => (wm.corner.endsWith('right') ? W - wm.x - total : wm.corner.endsWith('center') ? (W - total) / 2 + (wm.x || 0) : wm.x);

function drawMark(g, project) {
  const ch = assets.channels?.[project.channel];
  if (!ch || project.watermark === false) return;
  const wm = markSpec(project);
  const img = assets.marks[project.channel];
  const h = wm.h;
  const oops = ch.style === 'oops';
  g.save();
  g.font = oops ? `600 ${Math.round(h * 0.62)}px "Source Serif"` : `700 ${Math.round(h * 0.56)}px Raleway`;
  g.textBaseline = 'middle';
  const tw = g.measureText(ch.name).width;
  const mw = img ? (h * img.width) / img.height : 0;
  const gap = h * 0.18;
  const total = mw + gap + tw;
  const x = markX(wm, total, project.width);
  const y = wm.corner.startsWith('bottom') ? project.height - wm.y - h : wm.y;
  g.globalAlpha = wm.opacity;
  if (oops) {
    // the falling man and the name alone, in see-through white with a soft shadow, no label behind them
    g.shadowColor = 'rgba(0,0,0,0.5)';
    g.shadowBlur = 8;
    if (img) g.drawImage(whiteOf(img), x, y, mw, h);
    g.fillStyle = '#FFFFFF';
    g.fillText(ch.name, x + mw + gap, y + h / 2 + h * 0.03);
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

/** A white copy of a logo (its shape only), made once per image. */
const whites = new Map();
function whiteOf(img) {
  if (!whites.has(img)) {
    const c = canvasOf(img.width, img.height);
    const o = c.getContext('2d');
    o.drawImage(img, 0, 0);
    o.globalCompositeOperation = 'source-in';
    o.fillStyle = '#FFFFFF';
    o.fillRect(0, 0, img.width, img.height);
    whites.set(img, c);
  }
  return whites.get(img);
}

/** The box the channel mark covers, in frame pixels (for the checks: our own mark is not another creator's). */
export function markBox(project) {
  const wm = markSpec(project);
  const w = wm.h * 6; // about the width of the logo and the name
  return { x: Math.round(markX(wm, w, project.width)), y: wm.corner.startsWith('bottom') ? project.height - wm.y - wm.h : wm.y, w, h: wm.h };
}

/**
 * Where our own words are on the frame at time t, as [x, y, w, h] boxes (generous): the title, the rank list
 * rows, the big rank number, text items, a text screen's words and the channel mark. The checks use it so our own
 * words are never taken for another creator's mark. Works without a canvas; pass the layout on the server.
 */
export function ownTextBoxes(project, t, layout = assets.layout) {
  const L0 = layout || {};
  const fmt = project?.format;
  const look = (name, it = {}) => ({ ...TEXT_STYLES[name], ...fromLayout(L0[name]), ...fromLayout(L0.formats?.[fmt]?.[name]), ...(it.size ? { size: it.size } : {}), ...(it.x != null ? { x: it.x } : {}), ...(it.y != null ? { y: it.y } : {}) });
  const block = (text, st) => {
    const chars = plainText(text).length;
    const lines = Math.max(1, Math.min(st.maxLines || 9, Math.ceil((chars * st.size * 0.58) / st.w)));
    const w = Math.min(st.w, chars * st.size * 0.58) + st.size * 0.6;
    const h = lines * st.size * st.lineH + st.size * 0.6;
    return [st.x - w / 2, st.y - h / 2, w, h];
  };
  const on = (it) => t >= it.start - EPS && t < end(it) - EPS;
  const boxes = [];
  const v = videoItemAt(project, t);
  if (v?.type === 'card') {
    const a = clipArea(L0, project);
    boxes.push(block(v.text, { ...look('card', v), ...(v.y == null ? { y: a.y + a.h / 2 } : {}) }));
  }
  for (const tr of project.tracks || []) if (tr.type === 'text' && !tr.muted) for (const it of tr.items) if (on(it)) boxes.push(block(it.text, look(TEXT_STYLES[it.style] ? it.style : 'label', it)));
  const R = project.ranking;
  if (R) {
    if (R.title) boxes.push(block(R.title, look('title')));
    const lay = layoutFor(L0, project);
    if (!rankingAside(project, t)) {
      if ((R.style || lay.rank_style || 'big') === 'big') boxes.push(block('#00', look('rank')));
      else {
        const L = { ...RANK_LIST, ...(lay.rank_list || {}) };
        const n = rankRows(project).length;
        const step = n > 1 ? Math.min(L.gap, (L.y_last_max - L.y0) / (n - 1)) : L.gap;
        for (let i = 0; i < n; i++) boxes.push([L.x - 10, L.y0 + i * step - L.size * 0.65, (lay.text_band?.x1_beside_buttons ?? 880) - L.x + 20, L.size * 1.3]);
      }
    }
  }
  if (project.channel && project.watermark !== false) {
    const wm = { corner: 'top-left', x: 96, y: 256, h: 56, ...(layoutFor(L0, project).watermark || {}), ...(project.watermark_pos || {}) };
    const w = wm.h * 8;
    boxes.push([markX(wm, w, project.width) - 8, (wm.corner.startsWith('bottom') ? project.height - wm.y - wm.h : wm.y) - 8, w + 16, wm.h + 16]);
  }
  if (project.captions?.style === 'bold') {
    const st = boldStyle(project);
    const s = boldState(project, st, t, 1);
    if (s) {
      const x0 = Math.min(...s.shown.map((w) => w.x));
      const x1 = Math.max(...s.shown.map((w) => w.x + w.width));
      boxes.push([st.x + x0 - st.size * 0.2, st.y - st.size * 0.7, x1 - x0 + st.size * 0.4, st.size * 1.4]);
    }
  }
  return boxes.map((b) => b.map((x) => Math.round(x)));
}

/** The look of a text item: its style, then data/layout.json for the project's format, then the item's own values. */
const styleOf = (it, fallback, project) => {
  const name = TEXT_STYLES[it.style] ? it.style : fallback;
  const fmt = assets.layout.formats?.[project?.format]?.[name];
  return { ...TEXT_STYLES[name], ...fromLayout(fmt), ...(it.size ? { size: it.size } : {}), ...(it.color ? { color: it.color } : {}), ...(it.x != null ? { x: it.x } : {}), ...(it.y != null ? { y: it.y } : {}) };
};

/** The words of a text with their colour: 0 the style's colour, 1 its accent (*word*), 2 its second accent (_word_). */
export function richWords(text) {
  const out = [];
  let mode = 0;
  String(text ?? '')
    .split('\n')
    .forEach((para, p) => {
      if (p > 0) out.push({ br: true });
      for (const raw of para.split(/\s+/).filter(Boolean)) {
        const m = /^([*_]*)(.*?)([*_]*)([.,!?:;)"']*)$/.exec(raw);
        if (m[1].includes('*')) mode = 1;
        else if (m[1].includes('_')) mode = 2;
        const w = m[2] + m[4];
        if (w) out.push({ w, c: mode });
        if (m[3]) mode = 0;
      }
    });
  return out;
}

/** A text without its colour marks, as it reads on screen. */
export const plainText = (text) =>
  richWords(text)
    .map((x) => (x.br ? '\n' : x.w))
    .join(' ')
    .replace(/ ?\n ?/g, '\n');

function wrapRich(g, words, maxW) {
  const lines = [[]];
  let text = '';
  for (const x of words) {
    if (x.br) {
      lines.push([]);
      text = '';
      continue;
    }
    const next = text ? `${text} ${x.w}` : x.w;
    if (text && g.measureText(next).width > maxW) {
      lines.push([x]);
      text = x.w;
    } else {
      lines[lines.length - 1].push(x);
      text = next;
    }
  }
  return lines;
}

function drawBlock(g, text, st, alpha = 1, scale = 1) {
  const words = richWords(text);
  g.save();
  g.globalAlpha = alpha;
  g.translate(st.x, st.y);
  g.scale(scale, scale);
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  // a style with maxLines gets smaller until the text fits in that many lines
  let size = st.size;
  let lines;
  for (;;) {
    g.font = `${st.weight} ${size}px "${st.family}"`;
    lines = wrapRich(g, words, st.w);
    if (!st.maxLines || lines.length <= st.maxLines || size <= (st.minSize || size)) break;
    size = Math.max(st.minSize, Math.floor(size * 0.94));
  }
  const lh = size * st.lineH;
  const y0 = (-(lines.length - 1) * lh) / 2;
  const space = g.measureText(' ').width;
  const colours = [st.color, st.accent || st.color, st.accent2 || st.color];
  lines.forEach((line, i) => {
    const widths = line.map((x) => g.measureText(x.w).width);
    let x = -(widths.reduce((a, b) => a + b, 0) + space * Math.max(0, line.length - 1)) / 2;
    const y = y0 + i * lh;
    line.forEach((word, j) => {
      if (st.stroke && st.strokeW) {
        g.strokeStyle = st.stroke;
        g.lineWidth = (st.strokeW * size) / st.size;
        g.strokeText(word.w, x, y);
      }
      g.fillStyle = colours[word.c] || st.color;
      g.fillText(word.w, x, y);
      x += widths[j] + space;
    });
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

// one line high, in a ranking's bottom text slot (between the list and our mark), so it hides little of the clip
const D = { x: 50, y: 1420, w: 880, h: 92, padL: 34, padR: 30, padT: 8, lh: 86, size: 50, ink: '#26180C', visible: 1 };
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

// ---- bold captions: the spoken words, big and bold in the lower middle of the picture ----

// One line at a time: each word appears as it is spoken, 3 to 5 words to a line; when the line is full, or the
// voice starts a new line, the next set replaces it, like film subtitles. No paper. The line sits in the text
// band beside YouTube's buttons (x 96 to 880, so centred on 488), under the list and above YouTube's title area
// (1520). The face is the diary strip's Apple Chancery. `project.captions` can override any of these (size, y,
// family, color, stroke, strokeW, w, hold).
const BOLD = { x: 488, y: 1410, w: 760, size: 78, family: 'Apple Chancery', weight: 400, color: '#FFFFFF', stroke: '#000000', strokeW: 7, hold: 1.2, pop: 0.1 };
const boldStyle = (project) => ({ ...BOLD, ...(project.captions || {}) });
let measureCtx = null;
let boldCache = { key: null, words: [] };

/** Each caption word with its line and x (from the line's centre), a new line per voice line or when full. */
function boldLayout(project, st, rev) {
  const key = `${rev}|${st.family}|${st.weight}|${st.size}|${st.w}`;
  if (boldCache.key === key) return boldCache.words;
  let measure = (w) => w.length * st.size * 0.58; // the server (the checks) has no canvas: an estimate
  try {
    measureCtx ||= canvasOf(8, 8).getContext('2d');
    measureCtx.font = `${st.weight} ${st.size}px "${st.family}"`;
    measure = (w) => measureCtx.measureText(w).width;
  } catch {
    /* no canvas here */
  }
  const space = measure(' ');
  const out = [];
  let x = 0;
  let line = -1;
  let group = null;
  for (const w of captionWords(project)) {
    const width = measure(w.w);
    if (line < 0 || w.group !== group || x + width > st.w) {
      line++;
      x = 0;
      group = w.group;
    }
    out.push({ ...w, line, x, width });
    x += width + space;
  }
  const widths = new Map();
  for (const w of out) widths.set(w.line, w.x + w.width);
  for (const w of out) w.x -= widths.get(w.line) / 2;
  boldCache = { key, words: out };
  return out;
}

/** What is on screen at t: the line holding the last word spoken so far, while it is fresh; null for none. */
function boldState(project, st, t, rev) {
  const lay = boldLayout(project, st, rev);
  let last = -1;
  for (let i = 0; i < lay.length && lay[i].t0 <= t; i++) last = i;
  if (last < 0) return null;
  const cur = lay[last];
  if (t > cur.t1 + st.hold) return null; // it has said its piece and nothing new has come
  // a line never carries over the cut into the next entry
  const items = videoTrack(project)?.items || [];
  if (items.some((it, k) => k > 0 && it.entry !== false && it.start > cur.t0 + EPS && it.start <= t + EPS)) return null;
  const shown = lay.filter((w) => w.line === cur.line && w.t0 <= t);
  return { line: cur.line, shown, moving: t - cur.t0 < st.pop };
}

function drawBold(g, project, t, rev) {
  const st = boldStyle(project);
  const s = boldState(project, st, t, rev);
  if (!s) return;
  g.save();
  g.font = `${st.weight} ${st.size}px "${st.family}"`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  for (const w of s.shown) {
    // each word pops in where it belongs; the line's place never shifts
    const k = Math.min(1, (t - w.t0) / st.pop);
    const ease = 1 - (1 - k) * (1 - k);
    g.save();
    g.globalAlpha = ease;
    g.translate(st.x + w.x + w.width / 2, st.y);
    g.scale(0.85 + 0.15 * ease, 0.85 + 0.15 * ease);
    if (st.stroke && st.strokeW) {
      g.strokeStyle = st.stroke;
      g.lineWidth = st.strokeW;
      g.strokeText(w.w, -w.width / 2, 0);
    }
    g.fillStyle = st.color;
    g.fillText(w.w, -w.width / 2, 0);
    g.restore();
  }
  g.restore();
}

/** Draw every overlay for time t. `rev` changes whenever the project changes (it keys the caption layout). */
export function drawOverlays(g, project, t, rev = 0) {
  g.clearRect(0, 0, project.width, project.height);
  const v = videoItemAt(project, t);
  if (v?.type === 'card') {
    // only its words: its colour fills the clip area underneath (the player and the export), below the reactions
    const a = clipArea(assets.layout, project);
    const st = styleOf(v, 'card', project);
    drawBlock(g, v.text, v.y == null ? { ...st, y: a.y + a.h / 2 } : st);
  }
  // arrows point at the footage: they stay inside the clip area, never in the title band
  const area = clipArea(assets.layout, project);
  g.save();
  g.beginPath();
  g.rect(area.x, area.y, area.w, area.h);
  g.clip();
  for (const tr of project.tracks) {
    if (tr.type !== 'graphics' || tr.muted) continue;
    for (const it of tr.items) if (it.type === 'arrow' && t >= it.start - EPS && t < end(it) - EPS) drawArrow(g, it, t);
  }
  g.restore();
  for (const tr of project.tracks) {
    if (tr.type !== 'text' || tr.muted) continue;
    for (const it of tr.items) {
      if (t < it.start - EPS || t >= end(it) - EPS) continue;
      const ph = textPhase(it, t);
      drawBlock(g, it.text, styleOf(it, 'label', project), ph.alpha, ph.scale);
    }
  }
  if (project.captions?.style === 'diary') drawDiary(g, project, t, rev);
  else if (project.captions?.style === 'bold') drawBold(g, project, t, rev);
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
      parts.push(`a:${it.id}:${p.x.toFixed(1)}:${p.y.toFixed(1)}:${(p.angle ?? 0).toFixed(1)}:${ph.alpha.toFixed(3)}:${ph.scale.toFixed(3)}`);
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
    const revealAt = labelTimes(project);
    const revealed = entries.filter((e) => t >= revealAt(e) - EPS).map((e) => e.n).join(',');
    const popping = entries.some((e) => t >= revealAt(e) - EPS && t - revealAt(e) < 0.22) || (now && t - now.start < 0.22);
    parts.push(`r:${now?.id || ''}:${revealed}:${popping ? t.toFixed(4) : 'still'}:${rankingAside(project, t) ? 'aside' : 'on'}`);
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
  if (project.captions?.style === 'bold') {
    const s = boldState(project, boldStyle(project), t, 1); // the render page draws with rev 1 too
    parts.push(s ? `b:${s.line}:${s.shown.length}:${s.moving ? t.toFixed(4) : 'still'}` : 'b:-');
  }
  return parts.join('|');
}
