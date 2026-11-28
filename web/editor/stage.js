// Handles drawn on the picture for what is selected: move and resize a reaction that sits over the clip, and
// move or turn an arrow at the current moment. Everything is in frame pixels (1080 x 1920); the stage is scaled.
import * as M from './model.js';
import { assets } from './overlays.js';

export class StageEdit {
  constructor(stage, app) {
    this.stage = stage;
    this.app = app;
    this.layer = stage.querySelector('.edit-layer');
    this.sig = '';
    this.drag = null;
    this.layer.addEventListener('pointerdown', (e) => this.down(e));
    this.layer.addEventListener('pointermove', (e) => this.move(e));
    this.layer.addEventListener('pointerup', (e) => this.up(e));
    this.layer.addEventListener('pointercancel', (e) => this.up(e));
  }

  frameXY(e) {
    const r = this.stage.getBoundingClientRect();
    const k = r.width / this.app.state.project.width;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  }

  selected(t) {
    const { project, selected } = this.app.state;
    const it = selected ? M.findItem(project, selected)?.item : null;
    if (!it || t < it.start - 1e-6 || t >= M.end(it) - 1e-6) return null;
    if (it.type === 'reaction' && it.place === 'over' && it.box) return it;
    if (it.type === 'arrow') return it;
    return null;
  }

  arrowLength(it) {
    return (assets.layout.arrow?.length || 260) * (it.size || 1);
  }

  /** Redraw the handles when what they show has changed. Called on every tick. */
  update(t) {
    if (!this.app.state.project) return;
    const it = this.selected(t);
    let sig = 'none';
    if (it?.type === 'reaction') sig = `r|${it.id}|${it.box.x}|${it.box.y}|${it.box.w}|${it.box.h}`;
    if (it?.type === 'arrow') {
      const p = M.arrowAt(it, t);
      sig = `a|${it.id}|${p.x.toFixed(1)}|${p.y.toFixed(1)}|${(p.angle ?? 0).toFixed(1)}|${it.size || 1}`;
    }
    if (sig === this.sig) return;
    this.sig = sig;
    this.layer.innerHTML = '';
    if (it?.type === 'reaction') {
      const b = document.createElement('div');
      b.className = 'ebox';
      b.dataset.role = 'move';
      Object.assign(b.style, { left: `${it.box.x}px`, top: `${it.box.y}px`, width: `${it.box.w}px`, height: `${it.box.h}px` });
      const g = document.createElement('div');
      g.className = 'grip';
      g.dataset.role = 'resize';
      b.appendChild(g);
      this.layer.appendChild(b);
    } else if (it?.type === 'arrow') {
      const p = M.arrowAt(it, t);
      const a = ((p.angle ?? 135) * Math.PI) / 180;
      const L = this.arrowLength(it);
      const tip = document.createElement('div');
      tip.className = 'etip';
      tip.dataset.role = 'tip';
      tip.title = 'Drag onto the person';
      Object.assign(tip.style, { left: `${p.x}px`, top: `${p.y}px` });
      const turn = document.createElement('div');
      turn.className = 'eturn';
      turn.dataset.role = 'turn';
      turn.title = 'Drag to turn the arrow';
      Object.assign(turn.style, { left: `${p.x - Math.cos(a) * L}px`, top: `${p.y - Math.sin(a) * L}px` });
      this.layer.append(tip, turn);
    }
  }

  down(e) {
    const role = e.target.dataset.role;
    if (!role || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    this.app.endTry(); // a Try shows a temporary copy: put the real cut back before reading what is dragged
    const t = this.app.time();
    const it = this.selected(t);
    if (!it) return;
    if (this.app.preview.playing) this.app.preview.pause();
    this.layer.setPointerCapture(e.pointerId);
    const at = this.frameXY(e);
    this.drag = { role, id: it.id, t, x0: at.x, y0: at.y, box0: it.box ? { ...it.box } : null, tip0: it.type === 'arrow' ? M.arrowAt(it, t) : null };
    this.app.beginEdit(it.type === 'arrow' ? 'Move arrow' : role === 'resize' ? 'Resize reaction' : 'Move reaction');
  }

  move(e) {
    const d = this.drag;
    if (!d) return;
    const at = this.frameXY(e);
    const dx = at.x - d.x0;
    const dy = at.y - d.y0;
    const { width: W, height: H } = this.app.state.project;
    this.app.draft((p) => {
      const it = M.findItem(p, d.id)?.item;
      if (!it) return;
      if (d.role === 'move') {
        it.box = { ...d.box0, x: Math.round(Math.max(-d.box0.w / 2, Math.min(W - d.box0.w / 2, d.box0.x + dx))), y: Math.round(Math.max(-d.box0.h / 2, Math.min(H - d.box0.h / 2, d.box0.y + dy))) };
      } else if (d.role === 'resize') {
        const w = Math.round(Math.max(120, Math.min(W * 1.2, d.box0.w + dx)));
        it.box = { ...d.box0, w, h: Math.round((w * (it.mh || 9)) / (it.mw || 16)) };
      } else if (d.role === 'tip') {
        M.setArrowKey(it, d.t, { x: d.tip0.x + dx, y: d.tip0.y + dy, angle: d.tip0.angle }, p.fps);
      } else if (d.role === 'turn') {
        const angle = (Math.atan2(d.tip0.y - at.y, d.tip0.x - at.x) * 180) / Math.PI;
        M.setArrowKey(it, d.t, { x: d.tip0.x, y: d.tip0.y, angle: (angle + 360) % 360 }, p.fps);
      }
    });
  }

  up(e) {
    const d = this.drag;
    this.drag = null;
    if (this.layer.hasPointerCapture(e.pointerId)) this.layer.releasePointerCapture(e.pointerId);
    if (!d) return;
    const it = M.findItem(this.app.state.project, d.id)?.item;
    this.app.commit(this.app.editing?.label || 'Move', () =>
      it?.type === 'reaction' ? [{ type: 'reaction_box', reaction: it.reaction, box: it.box }] : it?.type === 'arrow' ? [{ type: 'arrow_key', keys: it.keys.length }] : [],
    );
  }
}
