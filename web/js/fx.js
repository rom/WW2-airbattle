// Particle effects: explosions, fire, smoke, sparks, debris, shock waves,
// water splashes, ship wakes, tracer impacts and floating score text.
//
// Particles live in one pool. Each has a layer: 0 = on the ground (scrolls
// with the terrain and is drawn under the aircraft), 1 = in the air. Soft
// round particles are drawn from a few pre-rendered radial-gradient
// textures; fire and sparks use additive blending.

import { TAU, clamp } from './util.js';
import { t as tr } from './i18n.js';

const TEX = {};
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function glow(stops, size = 64) {
  const c = makeCanvas(size, size);
  const x = c.getContext('2d');
  const g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) g.addColorStop(o, col);
  x.fillStyle = g; x.fillRect(0, 0, size, size);
  return c;
}
function puff(seed, col, size = 96) {
  // irregular smoke puff from overlapping blobs
  const c = makeCanvas(size, size);
  const x = c.getContext('2d');
  let s = seed;
  const R = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 9; i++) {
    const a = R() * TAU, d = R() * size * 0.18, r = size * (0.16 + R() * 0.16);
    const cx = size / 2 + Math.cos(a) * d, cy = size / 2 + Math.sin(a) * d;
    const g = x.createRadialGradient(cx - r * 0.3, cy - r * 0.3, 0, cx, cy, r);
    g.addColorStop(0, col[0]); g.addColorStop(0.6, col[1]); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, TAU); x.fill();
  }
  return c;
}
export function initTextures() {
  if (TEX.fire) return;
  TEX.fire = glow([[0, 'rgba(255,255,230,1)'], [0.2, 'rgba(255,220,120,0.95)'], [0.5, 'rgba(255,120,30,0.6)'], [1, 'rgba(160,30,0,0)']]);
  TEX.flash = glow([[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(255,240,200,0.7)'], [1, 'rgba(255,200,120,0)']]);
  TEX.blue = glow([[0, 'rgba(230,250,255,1)'], [0.3, 'rgba(120,200,255,0.7)'], [1, 'rgba(40,120,255,0)']]);
  TEX.red = glow([[0, 'rgba(255,240,230,1)'], [0.3, 'rgba(255,90,60,0.8)'], [1, 'rgba(200,0,0,0)']]);
  TEX.green = glow([[0, 'rgba(240,255,230,1)'], [0.3, 'rgba(120,255,120,0.7)'], [1, 'rgba(0,160,40,0)']]);
  TEX.smokeD = [puff(7, ['rgba(40,38,36,0.9)', 'rgba(30,28,26,0.5)']), puff(19, ['rgba(50,46,42,0.9)', 'rgba(35,32,30,0.5)'])];
  TEX.smokeL = [puff(3, ['rgba(200,198,192,0.85)', 'rgba(170,168,160,0.4)']), puff(29, ['rgba(220,218,210,0.85)', 'rgba(180,176,170,0.4)'])];
  TEX.water = [puff(11, ['rgba(255,255,255,0.95)', 'rgba(220,240,250,0.5)']), puff(23, ['rgba(250,255,255,0.9)', 'rgba(210,235,245,0.45)'])];
  TEX.dust = [puff(13, ['rgba(170,140,100,0.85)', 'rgba(140,115,80,0.4)']), puff(31, ['rgba(160,135,95,0.85)', 'rgba(130,105,75,0.4)'])];
}
export { TEX };

const MAX = 2600;

export class FX {
  constructor() {
    this.p = [];
    this.quality = 1; // 0.4 low .. 1 high
    this.decals = []; // craters / scorch marks on the ground: {x, gy, r, a}
    this.texts = [];
  }
  clear() { this.p.length = 0; this.decals.length = 0; this.texts.length = 0; }

  add(o) {
    if (this.p.length >= MAX) return null;
    const p = Object.assign({ x: 0, y: 0, vx: 0, vy: 0, life: 1, t: 0, size: 8, grow: 0, rot: 0, vr: 0, drag: 0, layer: 1, a: 1, kind: 'fire', fade: 1 }, o);
    this.p.push(p);
    return p;
  }

  n(base) { return Math.max(1, Math.round(base * this.quality)); }

  /** Called every frame. scrollDy: how far the ground moved down the screen this frame. */
  update(dt, scrollDy) {
    const P = this.p;
    let w = 0;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      p.t += dt;
      if (p.t >= p.life) continue;
      if (p.drag) { const k = Math.exp(-p.drag * dt); p.vx *= k; p.vy *= k; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.layer === 0) p.y += scrollDy;
      p.size += p.grow * dt;
      p.rot += p.vr * dt;
      P[w++] = p;
    }
    P.length = w;
    for (const d of this.decals) d.y += scrollDy;
    this.decals = this.decals.filter((d) => d.y < 3000 && d.y > -400);
    let k = 0;
    for (const t of this.texts) { t.t += dt; t.y -= 30 * dt; if (t.t < t.life) this.texts[k++] = t; }
    this.texts.length = k;
  }

  // ---------------------------------------------------------------- presets

  /** Explosion in the air or on the ground. size: 1 fighter, 2 bomber/tank, 3 ship, 5 boss. */
  explode(x, y, size = 1, layer = 1, opts = {}) {
    const s = size;
    this.add({ kind: 'flash', x, y, size: 26 * s, grow: 60 * s, life: 0.18 + 0.04 * s, layer, a: 0.9 });
    this.add({ kind: 'shock', x, y, size: 6 * s, grow: 260 * Math.sqrt(s), life: 0.35 + 0.05 * s, layer, a: 0.5 });
    for (let i = 0; i < this.n(10 + 6 * s); i++) {
      const a = Math.random() * TAU, v = (30 + Math.random() * 110) * Math.sqrt(s);
      this.add({ kind: 'fire', x: x + Math.cos(a) * 4 * s, y: y + Math.sin(a) * 4 * s, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 3,
        size: (10 + Math.random() * 14) * Math.sqrt(s), grow: -8, life: 0.35 + Math.random() * 0.45, layer });
    }
    for (let i = 0; i < this.n(6 + 4 * s); i++) {
      const a = Math.random() * TAU, v = (20 + Math.random() * 60) * Math.sqrt(s);
      this.add({ kind: opts.dust ? 'dust' : 'smoke', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 1.6, size: (10 + Math.random() * 10) * Math.sqrt(s),
        grow: 18 * Math.sqrt(s), life: 1.1 + Math.random() * 1.2 + s * 0.15, layer, rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 1.5, a: 0.75, var: (Math.random() * 2) | 0 });
    }
    for (let i = 0; i < this.n(8 + 5 * s); i++) {
      const a = Math.random() * TAU, v = 160 + Math.random() * 260 * Math.sqrt(s);
      this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 2.5, size: 2, life: 0.25 + Math.random() * 0.35, layer });
    }
    for (let i = 0; i < this.n(3 + 3 * s); i++) {
      const a = Math.random() * TAU, v = 60 + Math.random() * 150;
      this.add({ kind: 'debris', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 1.2, size: 1.5 + Math.random() * 2.5 * Math.sqrt(s),
        life: 0.8 + Math.random() * 0.8, rot: Math.random() * TAU, vr: (Math.random() - 0.5) * 14, layer });
    }
  }

  /** Bomb or shell hitting the ground (crater) or water (splash). */
  groundHit(x, y, water, r = 40) {
    if (water) {
      this.splash(x, y, r / 40);
    } else {
      this.explode(x, y, 1.4 * r / 40, 0, { dust: true });
      this.decals.push({ x, y, r: r * 0.45 + Math.random() * 6, a: Math.random() * TAU, kind: 'crater' });
      if (this.decals.length > 90) this.decals.shift();
    }
  }

  splash(x, y, s = 1) {
    this.add({ kind: 'ring', x, y, size: 6 * s, grow: 90 * s, life: 0.9, layer: 0, a: 0.8 });
    this.add({ kind: 'ring', x, y, size: 3 * s, grow: 50 * s, life: 0.7, layer: 0, a: 0.6 });
    for (let i = 0; i < this.n(14 * s); i++) {
      const a = Math.random() * TAU, v = 20 + Math.random() * 70 * s;
      this.add({ kind: 'water', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 2, size: (6 + Math.random() * 9) * s, grow: 14 * s,
        life: 0.6 + Math.random() * 0.6, layer: 0, a: 0.9, var: (Math.random() * 2) | 0, rot: Math.random() * TAU });
    }
  }

  /** Bullet impact sparks. */
  hit(x, y, layer = 1, col = 'fire') {
    for (let i = 0; i < this.n(3); i++) {
      const a = Math.random() * TAU, v = 80 + Math.random() * 120;
      this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, drag: 4, size: 1.6, life: 0.15 + Math.random() * 0.15, layer, col });
    }
    this.add({ kind: 'flash', x, y, size: 8, grow: 20, life: 0.07, layer, a: 0.8 });
  }

  /** Flak burst: dark puff with a red core. */
  flak(x, y) {
    this.add({ kind: 'flash', x, y, size: 22, grow: 70, life: 0.16, layer: 1, a: 0.9, tex: 'red' });
    for (let i = 0; i < this.n(7); i++) {
      const a = Math.random() * TAU, v = 20 + Math.random() * 40;
      this.add({ kind: 'smoke', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 2, size: 12 + Math.random() * 8, grow: 22, life: 1.2 + Math.random() * 0.6, layer: 1, a: 0.85, var: (Math.random() * 2) | 0, rot: Math.random() * TAU });
    }
    for (let i = 0; i < this.n(6); i++) {
      const a = Math.random() * TAU, v = 150 + Math.random() * 120;
      this.add({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, drag: 3, size: 1.6, life: 0.3, layer: 1 });
    }
  }

  /** A trail puff behind a damaged plane or a rocket. */
  trail(x, y, dark = true, layer = 1, size = 7) {
    this.add({ kind: 'smoke', x, y, vx: (Math.random() - 0.5) * 10, vy: 60 + Math.random() * 20, size, grow: 16, life: 0.9 + Math.random() * 0.5,
      layer, a: dark ? 0.55 : 0.4, var: (Math.random() * 2) | 0, light: !dark, rot: Math.random() * TAU, vr: (Math.random() - 0.5) });
  }
  fireTrail(x, y) {
    this.add({ kind: 'fire', x, y, vx: (Math.random() - 0.5) * 20, vy: 70, size: 7 + Math.random() * 4, grow: -10, life: 0.3, layer: 1 });
  }
  /** Foam behind a ship (ground layer). */
  /** Foam behind a ship. With a heading a, two arms spread out as a V. */
  wake(x, y, w, a) {
    if (a == null) {
      this.add({ kind: 'water', x: x + (Math.random() - 0.5) * w, y, vx: (Math.random() - 0.5) * 16, vy: 0, size: 4 + Math.random() * 4 + w * 0.2, grow: 10 + w * 0.4, life: 1.6 + w * 0.02,
        layer: 0, a: 0.45, var: (Math.random() * 2) | 0, rot: Math.random() * TAU, fadeIn: true });
      return;
    }
    const px = -Math.sin(a), py = Math.cos(a);
    for (const side of [-1, 1]) {
      const v = 8 + Math.random() * 10 + w * 0.3;
      this.add({ kind: 'water', x: x + px * side * w * 0.4, y: y + py * side * w * 0.4, vx: px * side * v, vy: py * side * v, size: 2.5 + Math.random() * 2 + w * 0.12, grow: 5 + w * 0.22, life: 1.1 + w * 0.015,
        layer: 0, a: 0.32, var: (Math.random() * 2) | 0, rot: Math.random() * TAU, fadeIn: true });
    }
  }
  muzzle(x, y, s = 1) {
    this.add({ kind: 'flash', x, y, size: 7 * s, grow: 10, life: 0.05, layer: 1, a: 0.9 });
  }
  text(x, y, str, col = '#ffe680', size = 15) {
    this.texts.push({ x, y, str, col, size, t: 0, life: 1.1 });
  }

  // ---------------------------------------------------------------- drawing

  /** Draw the decals (craters) on the ground. */
  drawDecals(ctx) {
    for (const d of this.decals) {
      const g = ctx.createRadialGradient(d.x, d.y, 0, d.x, d.y, d.r);
      g.addColorStop(0, 'rgba(25,20,14,0.85)'); g.addColorStop(0.55, 'rgba(45,36,26,0.55)'); g.addColorStop(1, 'rgba(60,50,35,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, TAU); ctx.fill();
    }
  }

  /** Draw particles of one layer. */
  draw(ctx, layer) {
    const P = this.p;
    // normal-blended first (smoke, water, debris), additive after
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      if (p.layer !== layer) continue;
      const k = p.t / p.life;
      if (p.kind === 'smoke' || p.kind === 'water' || p.kind === 'dust') {
        const set = p.kind === 'water' ? TEX.water : p.kind === 'dust' ? TEX.dust : p.light ? TEX.smokeL : TEX.smokeD;
        const tex = set[p.var || 0];
        let a = p.a * (1 - k);
        if (p.fadeIn) a *= Math.min(1, k * 6);
        if (a <= 0.01) continue;
        ctx.globalAlpha = a;
        const s = Math.max(1, p.size);
        if (p.rot) { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.drawImage(tex, -s, -s, s * 2, s * 2); ctx.restore(); }
        else ctx.drawImage(tex, p.x - s, p.y - s, s * 2, s * 2);
      } else if (p.kind === 'debris') {
        ctx.globalAlpha = 1 - k * k;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.fillStyle = '#2b2622'; ctx.fillRect(-p.size, -p.size * 0.5, p.size * 2, p.size);
        ctx.restore();
      } else if (p.kind === 'ring') {
        ctx.globalAlpha = p.a * (1 - k);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2 * (1 - k) + 0.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      if (p.layer !== layer) continue;
      const k = p.t / p.life;
      if (p.kind === 'fire') {
        const s = Math.max(0.5, p.size);
        ctx.globalAlpha = clamp(1 - k, 0, 1);
        ctx.drawImage(TEX.fire, p.x - s, p.y - s, s * 2, s * 2);
      } else if (p.kind === 'flash') {
        const s = p.size;
        ctx.globalAlpha = p.a * (1 - k);
        ctx.drawImage(TEX[p.tex || 'flash'], p.x - s, p.y - s, s * 2, s * 2);
      } else if (p.kind === 'spark') {
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = p.col === 'blue' ? '#9fe0ff' : '#ffd27a';
        ctx.lineWidth = p.size;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
      } else if (p.kind === 'shock') {
        ctx.globalAlpha = p.a * (1 - k);
        ctx.strokeStyle = 'rgba(255,230,180,1)'; ctx.lineWidth = 3 * (1 - k) + 0.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  drawTexts(ctx, font) {
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.t / t.life;
      ctx.globalAlpha = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
      ctx.font = `${t.size}px ${font}`;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      const str = tr(t.str);
      ctx.strokeText(str, t.x, t.y);
      ctx.fillStyle = t.col; ctx.fillText(str, t.x, t.y);
    }
    ctx.globalAlpha = 1;
  }
}
