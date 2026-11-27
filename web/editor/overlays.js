// Everything drawn over the picture: text screens, words over the video, and captions that follow the voice.
// The editor preview and the export page both call drawOverlays(), so the export matches the preview exactly.
import { EPS, captionWords, end, videoItemAt } from './model.js';

/** Looks a text item can have. x, y is the centre of the text block in a 1080 x 1920 frame. */
export const TEXT_STYLES = {
  title: { name: 'Title', family: 'Raleway', weight: 700, size: 92, color: '#FFFFFF', stroke: '#000000', strokeW: 14, x: 540, y: 250, w: 980, lineH: 1.1 },
  label: { name: 'Label', family: 'Raleway', weight: 700, size: 62, color: '#FFFFFF', stroke: '#000000', strokeW: 10, x: 540, y: 1480, w: 940, lineH: 1.12 },
  rank: { name: 'Rank number', family: 'Raleway', weight: 700, size: 230, color: '#00E5FF', stroke: '#000000', strokeW: 18, x: 540, y: 430, w: 900, lineH: 1 },
  card: { name: 'Text screen', family: 'Raleway', weight: 700, size: 104, color: '#FFFFFF', stroke: null, strokeW: 0, x: 540, y: 960, w: 920, lineH: 1.14, bg: '#0B0B12' },
};

let fontsPromise = null;
/** Load the fonts the overlays use. Raleway ships with the app; Apple Chancery is a Mac system font. */
export function loadFonts() {
  fontsPromise ||= (async () => {
    const face = new FontFace('Raleway', 'url(/editor/fonts/Raleway-400-700-latin.woff2)', { weight: '400 700' });
    document.fonts.add(await face.load());
    await Promise.all([document.fonts.load('700 60px Raleway'), document.fonts.load('54px "Apple Chancery"')]);
  })();
  return fontsPromise;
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
    if (tr.type !== 'text' || tr.muted) continue;
    for (const it of tr.items) {
      if (t < it.start - EPS || t >= end(it) - EPS) continue;
      const ph = textPhase(it, t);
      drawBlock(g, it.text, styleOf(it, 'label'), ph.alpha, ph.scale);
    }
  }
  if (project.captions?.style === 'diary') drawDiary(g, project, t, rev);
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
    if (tr.type !== 'text' || tr.muted) continue;
    for (const it of tr.items) {
      if (t < it.start - EPS || t >= end(it) - EPS) continue;
      const ph = textPhase(it, t);
      parts.push(`t:${it.id}:${ph.alpha.toFixed(3)}:${ph.scale.toFixed(3)}`);
    }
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
