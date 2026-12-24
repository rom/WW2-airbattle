// Small helpers shared by every module: seeded random numbers, maths,
// easing, splines and DOM construction.

import { lang } from './i18n.js';

/** mulberry32: a tiny, fast, seedable PRNG. Returns a function -> [0,1). */
export function rng(seed) {
  let a = seed >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.range = (lo, hi) => lo + (hi - lo) * f();
  f.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * f());
  f.pick = (arr) => arr[Math.floor(f() * arr.length)];
  f.chance = (p) => f() < p;
  f.weighted = (items) => { // [[value, weight], ...]
    let total = 0;
    for (const it of items) total += it[1];
    let r = f() * total;
    for (const it of items) { r -= it[1]; if (r <= 0) return it[0]; }
    return items[items.length - 1][0];
  };
  return f;
}

/** Hash any number of integers/strings to a 32-bit seed. */
export function hash(...parts) {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    h ^= 0x9e3779b9; h = Math.imul(h, 2246822507) >>> 0;
  }
  return h >>> 0;
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);
export const easeOut = (t) => 1 - (1 - t) * (1 - t);
export const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const TAU = Math.PI * 2;
export const dist2 = (ax, ay, bx, by) => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
export const angleTo = (ax, ay, bx, by) => Math.atan2(by - ay, bx - ax);
/** Shortest signed difference between two angles. */
export function angDiff(a, b) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
}
/** Rotate angle a towards b by at most step. */
export function turnTo(a, b, step) {
  const d = angDiff(a, b);
  return Math.abs(d) <= step ? b : a + Math.sign(d) * step;
}

// --- value noise (for terrain) -------------------------------------------------

/** 2D value noise with smooth interpolation, deterministic per seed. */
export function makeNoise(seed) {
  const perm = new Uint8Array(512);
  const r = rng(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) vals[i] = r();
  const v = (xi, yi) => vals[perm[(perm[xi & 255] + yi) & 511]];
  function n2(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
    const a = v(xi, yi), b = v(xi + 1, yi), c = v(xi, yi + 1), d = v(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
  }
  /** fractal sum, result roughly in [0,1] */
  n2.fbm = (x, y, oct = 4) => {
    let s = 0, amp = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) { s += amp * n2(x * f, y * f); norm += amp; amp *= 0.5; f *= 2.03; }
    return s / norm;
  };
  return n2;
}

// --- Catmull-Rom spline with arc-length table -----------------------------------

/**
 * A smooth path through points [[x,y], ...]. at(d) returns {x, y, a} for
 * distance d along the path (a = heading in radians, 0 = right, +y down).
 */
export class Path {
  constructor(pts) {
    const P = [pts[0], ...pts, pts[pts.length - 1]];
    this.samples = [];
    let len = 0, prev = null;
    for (let i = 0; i < P.length - 3; i++) {
      for (let s = 0; s < 24; s++) {
        const t = s / 24;
        const p = cr(P[i], P[i + 1], P[i + 2], P[i + 3], t);
        if (prev) len += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
        this.samples.push([p[0], p[1], len]);
        prev = p;
      }
    }
    const last = pts[pts.length - 1];
    len += Math.hypot(last[0] - prev[0], last[1] - prev[1]);
    this.samples.push([last[0], last[1], len]);
    this.length = len;
  }
  at(d) {
    const S = this.samples;
    if (d <= 0) return { x: S[0][0], y: S[0][1], a: Math.atan2(S[1][1] - S[0][1], S[1][0] - S[0][0]) };
    let lo = 0, hi = S.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m][2] < d) lo = m; else hi = m; }
    const a = S[lo], b = S[hi];
    const t = b[2] > a[2] ? clamp((d - a[2]) / (b[2] - a[2]), 0, 1) : 0;
    return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, a: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  }
}
function cr(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])];
}

// --- colours ---------------------------------------------------------------------

/** Parse #rgb/#rrggbb to [r,g,b]. */
export function hexRgb(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Lighten (f>0) or darken (f<0) a hex colour, returns rgb() string. */
export function shade(hex, f) {
  const [r, g, b] = hexRgb(hex);
  const m = (c) => Math.round(f >= 0 ? c + (255 - c) * f : c * (1 + f));
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}
export function rgba(hex, a) {
  const [r, g, b] = hexRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
/** Mix two hex colours, returns hex. */
export function mix(h1, h2, t) {
  const a = hexRgb(h1), b = hexRgb(h2);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}

// --- DOM -------------------------------------------------------------------------

/**
 * el('div', {class:'x', text:'hi', onclick: fn, dataset:{...}}, ...children)
 * A text or attribute given as a function is read again by relabel(), after a
 * language change.
 */
export function el(tag, props = {}, ...kids) {
  // "div.a.b#id" shorthand
  const m = tag.match(/^[a-z0-9-]+/i);
  const n = document.createElement(m ? m[0] : 'div');
  for (const part of tag.slice(m ? m[0].length : 0).match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') n.classList.add(part.slice(1)); else n.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (typeof v === 'function' && !k.startsWith('on')) { (n.liveAttrs ||= []).push([k, v]); showLive(n); }
    else if (k === 'class') n.className += (n.className ? ' ' : '') + v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k === 'style') { if (typeof v === 'string') n.style.cssText = v; else Object.assign(n.style, v); }
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function showLive(n) {
  for (const [k, fn] of n.liveAttrs || []) if (k === 'text') n.textContent = fn(); else n.setAttribute(k, fn());
}
/** Show the live texts of an element and everything in it again. */
export function relabel(root) {
  showLive(root);
  for (const n of $$('*', root)) showLive(n);
}

/** A number with decimals as written in the current language. */
export const dec = (v) => (lang() === 'sv' ? String(v).replace('.', ',') : String(v));

/** Format a score with thin spaces as thousand separators. */
export function fmt(n) {
  return Math.floor(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Store/load JSON in localStorage, never throwing. */
export const store = {
  get(key, def) {
    try { const v = localStorage.getItem(key); return v == null ? def : JSON.parse(v); } catch { return def; }
  },
  set(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode, full */ }
  },
  del(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};
