// Procedural sprites. Every aircraft, vehicle, ship, turret and boss hull is
// drawn with Canvas 2D paths and gradients once, at the current render
// resolution, and cached as an offscreen canvas. No image files are used.
//
// Coordinates: logical world units, origin at the sprite centre, nose or bow
// pointing up (-y). get(id) returns { img, w, h, def } where w/h are the
// logical size the image must be drawn at. Variants: 'n' normal, 's' shadow
// silhouette (black), 'w' hit flash silhouette (white).

import { rng, hash, shade, rgba, TAU } from './util.js';

let Q = 2; // pixels per logical unit of the cached images
const cache = new Map();

/** Set the cache resolution (pixels per logical unit). Clears the cache when it changes. */
export function setQuality(q) {
  q = Math.max(1, Math.min(4, Math.round(q * 2) / 2));
  if (q !== Q) { Q = q; cache.clear(); }
}

/** Sprite with variant: 'n' normal, 's' shadow, 'w' white flash. */
export function get(id, variant = 'n') {
  const key = id + '|' + variant;
  let s = cache.get(key);
  if (s) return s;
  if (variant !== 'n') {
    const base = get(id, 'n');
    const c = makeCanvas(base.img.width, base.img.height);
    const x = c.getContext('2d');
    x.drawImage(base.img, 0, 0);
    x.globalCompositeOperation = 'source-in';
    x.fillStyle = variant === 's' ? '#000' : '#fff';
    x.fillRect(0, 0, c.width, c.height);
    s = { img: c, w: base.w, h: base.h, def: base.def };
  } else {
    const def = lookup(id);
    const pad = 4;
    const w = def.w + pad * 2, h = def.h + pad * 2;
    const c = makeCanvas(Math.ceil(w * Q), Math.ceil(h * Q));
    const x = c.getContext('2d');
    x.setTransform(Q, 0, 0, Q, (w / 2) * Q, (h / 2) * Q);
    x.lineJoin = 'round'; x.lineCap = 'round';
    def.draw(x, def);
    s = { img: c, w, h, def };
  }
  cache.set(key, s);
  return s;
}

/** The definition (size, prop/mount/stack positions) of a sprite. */
export function def(id) { return lookup(id); }
export function has(id) { return !!DEFS[id]; }

// "red:<plane>" is the plane in red squadron colours.
function lookup(id) {
  let d = DEFS[id];
  if (d) return d;
  if (id.startsWith('red:') && DEFS[id.slice(4)] && DEFS[id.slice(4)].type === 'plane') {
    d = DEFS[id] = plane(Object.assign({}, DEFS[id.slice(4)], { paint: 'red', accent: '#ffd23f', cowl: '#ffd23f', band: null, stripes: null }));
    return d;
  }
  return DEFS.unknown;
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}

/**
 * Draw a sprite centred at (x, y) rotated by angle (0 = nose up) on ctx in
 * logical units. scale multiplies the size.
 */
export function draw(ctx, id, x, y, angle = 0, scale = 1, variant = 'n') {
  const s = get(id, variant);
  if (angle === 0 && scale === 1) {
    ctx.drawImage(s.img, x - s.w / 2, y - s.h / 2, s.w, s.h);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  if (angle) ctx.rotate(angle);
  if (scale !== 1) ctx.scale(scale, scale);
  ctx.drawImage(s.img, -s.w / 2, -s.h / 2, s.w, s.h);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Insignia
// ---------------------------------------------------------------------------

function star(x, cx, cy, r, inner = 0.382) {
  x.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * inner : r;
    x.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  x.closePath();
}

export function insignia(x, type, cx, cy, r) {
  x.save();
  if (type === 'us') {
    x.fillStyle = '#1d3a78';
    x.fillRect(cx - r * 2.1, cy - r * 0.42, r * 4.2, r * 0.84);
    x.beginPath(); x.arc(cx, cy, r, 0, TAU); x.fill();
    x.fillStyle = '#f2f2f2';
    x.fillRect(cx - r * 1.95, cy - r * 0.28, r * 3.9, r * 0.56);
    x.fillStyle = '#1d3a78';
    x.beginPath(); x.arc(cx, cy, r * 0.86, 0, TAU); x.fill();
    x.fillStyle = '#f2f2f2';
    star(x, cx, cy + r * 0.04, r * 0.86); x.fill();
  } else if (type === 'jp') {
    x.fillStyle = '#f4f1ea';
    x.beginPath(); x.arc(cx, cy, r * 1.08, 0, TAU); x.fill();
    const g = x.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
    g.addColorStop(0, '#e2483e'); g.addColorStop(1, '#a81f1a');
    x.fillStyle = g;
    x.beginPath(); x.arc(cx, cy, r, 0, TAU); x.fill();
  } else if (type === 'de') {
    const a = r * 1.05, b = r * 0.36;
    x.fillStyle = '#f2f2f2';
    x.fillRect(cx - a, cy - b - r * 0.16, a * 2, (b + r * 0.16) * 2);
    x.fillRect(cx - b - r * 0.16, cy - a, (b + r * 0.16) * 2, a * 2);
    x.fillStyle = '#141414';
    x.fillRect(cx - a + r * 0.18, cy - b, (a - r * 0.18) * 2, b * 2);
    x.fillRect(cx - b, cy - a + r * 0.18, b * 2, (a - r * 0.18) * 2);
  } else if (type === 'uk') {
    x.fillStyle = '#f0d24a';
    x.beginPath(); x.arc(cx, cy, r * 1.12, 0, TAU); x.fill();
    x.fillStyle = '#26356b';
    x.beginPath(); x.arc(cx, cy, r, 0, TAU); x.fill();
    x.fillStyle = '#eeeeee';
    x.beginPath(); x.arc(cx, cy, r * 0.66, 0, TAU); x.fill();
    x.fillStyle = '#b2242a';
    x.beginPath(); x.arc(cx, cy, r * 0.46, 0, TAU); x.fill();
  }
  x.restore();
}

// ---------------------------------------------------------------------------
// Aircraft
// ---------------------------------------------------------------------------

const PAINT = {
  baremetal: { top: '#b9c0c7', dark: '#7d868f', light: '#e7ecf0', line: 'rgba(40,50,60,0.35)', metal: true },
  olive: { top: '#5d6339', dark: '#3c4024', light: '#7f8653', line: 'rgba(20,24,10,0.45)' },
  usn: { top: '#2f4565', dark: '#1d2c44', light: '#4a6488', line: 'rgba(5,12,25,0.5)' },
  usnSea: { top: '#1f2f4d', dark: '#142038', light: '#344a70', line: 'rgba(0,5,15,0.5)' },
  raf: { top: '#5a6136', dark: '#3b3f22', light: '#7a6a45', line: 'rgba(25,25,10,0.45)', camo: ['#7a6542', '#4f5530'] },
  de: { top: '#6a7178', dark: '#474d53', light: '#8b939a', line: 'rgba(15,18,22,0.45)', camo: ['#51585e', '#7a838b'], splinter: true },
  deGreen: { top: '#4b5a3f', dark: '#323d2a', light: '#6a7a5a', line: 'rgba(15,20,10,0.45)', camo: ['#3c4a33', '#5e6c4e'], splinter: true },
  deTan: { top: '#b49a62', dark: '#86703f', light: '#d3bb84', line: 'rgba(40,30,10,0.4)', camo: ['#7a7a4a', '#9a8752'] },
  jpGreen: { top: '#3e4c2e', dark: '#283220', light: '#5b6b45', line: 'rgba(10,15,5,0.45)' },
  jpAmeiro: { top: '#bdb79a', dark: '#8c876e', light: '#dfdac2', line: 'rgba(50,45,30,0.35)' },
  jpDark: { top: '#2f3a2a', dark: '#1d241a', light: '#4a5740', line: 'rgba(0,0,0,0.5)' },
  black: { top: '#2a2d31', dark: '#16181b', light: '#41464c', line: 'rgba(0,0,0,0.5)' },
  red: { top: '#a3302a', dark: '#6e1d19', light: '#cf4a40', line: 'rgba(30,5,5,0.5)' },
};

/**
 * Build a plane definition from a compact spec.
 * len/fw fuselage, span/chord/tip wing, wingY wing root leading edge,
 * sweep tip offset, shape: taper|elliptic|gull, tail: [span, chord, y],
 * engines: nacelle x positions (multi-engine), nose: 'radial'|'inline'|'glass'|'jet',
 * boom: twin boom x (P-38), paint key, ins insignia, accent nose colour.
 */
function plane(o) {
  const d = Object.assign({
    type: 'plane', len: 44, fw: 7, span: 52, chord: 11, tip: 6, wingY: -6, sweep: 3, shape: 'taper',
    tail: [18, 6, 16], engines: [], nose: 'inline', boom: 0, paint: 'olive', ins: 'us', accent: null,
    canopy: [-4, 9, 4.2], jet: false, stripes: null, cowl: null, seed: 1,
  }, o);
  d.w = Math.max(d.span, d.tail[0], d.boom * 2 + 10) + 4;
  d.h = d.len + 6;
  // propeller discs
  d.props = [];
  if (!d.jet) {
    if (d.engines.length) for (const e of d.engines) d.props.push({ x: e, y: d.wingY - (d.nacLen || d.chord * 1.4) * 0.45 + Math.abs(e) / (d.span / 2) * d.sweep * 0.6 - 0.5, r: d.propR || d.chord * 0.75 });
    if (d.boom) for (const s of [-1, 1]) d.props.push({ x: s * d.boom, y: d.wingY - 9, r: d.propR || 9 });
    if (!d.engines.length && !d.boom || d.noseProp) d.props.push({ x: 0, y: -d.len / 2 - 0.5, r: d.propR || d.span * 0.2 });
  }
  d.exhaust = d.jet ? d.engines.map((e) => ({ x: e, y: d.wingY + d.chord * 1.1 })) : [];
  d.draw = drawPlane;
  return d;
}

function fuselagePath(x, cx, len, fw, nose, tailW = 0.18, maxAt = 0.3) {
  const N = 26, pts = [];
  const noseW = nose === 'radial' ? 0.92 : nose === 'glass' ? 0.55 : nose === 'jet' ? 0.5 : 0.42;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    let p;
    if (t < maxAt) { const u = t / maxAt; p = noseW + (1 - noseW) * Math.sin(u * Math.PI / 2); }
    else { const u = (t - maxAt) / (1 - maxAt); p = 1 - (1 - tailW) * Math.pow(u, 1.15); }
    pts.push([p * fw / 2, -len / 2 + t * len]);
  }
  x.beginPath();
  x.moveTo(cx, -len / 2 - (nose === 'inline' ? 1.5 : 0));
  for (const [hw, y] of pts) x.lineTo(cx + hw, y);
  x.quadraticCurveTo(cx, len / 2 + 1.5, cx - pts[N][0], pts[N][1]);
  for (let i = N; i >= 0; i--) x.lineTo(cx - pts[i][0], pts[i][1]);
  x.closePath();
}

function wingPath(x, d, s, span, chord, tip, y0, sweep, shape, root) {
  // one side (s = +1 right, -1 left), starting at the root leading edge
  const half = span / 2;
  x.moveTo(s * root, y0);
  if (shape === 'elliptic') {
    x.bezierCurveTo(s * half * 0.55, y0 - 1.2, s * half * 0.98, y0 + chord * 0.12, s * half, y0 + chord * 0.45);
    x.bezierCurveTo(s * half * 0.97, y0 + chord * 0.8, s * half * 0.6, y0 + chord * 1.0, s * root, y0 + chord);
  } else {
    const le = y0 + sweep, te = le + tip;
    x.lineTo(s * (half - 1.5), le);
    x.quadraticCurveTo(s * half, le + 0.2, s * half, le + tip * 0.5);
    x.quadraticCurveTo(s * half, te, s * (half - 1.8), te);
    x.lineTo(s * root, y0 + chord);
  }
}

function planeSilhouette(x, d) {
  // wings
  x.beginPath();
  for (const s of [-1, 1]) { wingPath(x, d, s, d.span, d.chord, d.tip, d.wingY, d.sweep, d.shape, d.fw * 0.3); x.closePath(); }
  // tail
  const [ts, tc, ty] = d.tail;
  const tcx = 0;
  for (const s of [-1, 1]) {
    x.moveTo(tcx + s * (d.boom ? 0 : d.fw * 0.1), ty);
    if (d.boom) {
      x.lineTo(s * (d.boom + 6), ty);
      x.lineTo(s * (d.boom + 6), ty + tc);
      x.lineTo(0, ty + tc);
    } else {
      x.lineTo(s * (ts / 2 - 1.5), ty + tc * 0.25);
      x.quadraticCurveTo(s * ts / 2, ty + tc * 0.45, s * (ts / 2 - 1), ty + tc);
      x.lineTo(s * d.fw * 0.12, ty + tc + 0.5);
    }
    x.closePath();
  }
}

function drawPlane(x, d) {
  const P = PAINT[d.paint] || PAINT.olive;
  const r = rng(hash(d.seed, d.len, d.span));
  const metal = P.metal;
  // --- ground shadow-ish outline glow for contrast
  x.save();
  x.shadowColor = 'rgba(0,0,0,0.35)'; x.shadowBlur = 2;
  // --- wings + tail fill
  planeSilhouette(x, d);
  const wg = x.createLinearGradient(0, d.wingY - 2, 0, d.wingY + d.chord + 2);
  wg.addColorStop(0, P.light); wg.addColorStop(0.35, P.top); wg.addColorStop(1, P.dark);
  x.fillStyle = wg;
  x.fill();
  x.restore();

  // camouflage on wings (clipped)
  if (P.camo) {
    x.save();
    planeSilhouette(x, d); x.clip();
    camo(x, P, r, d.w, d.h);
    x.restore();
  }
  // panel lines on wings
  x.save();
  planeSilhouette(x, d); x.clip();
  x.strokeStyle = P.line; x.lineWidth = 0.35;
  const half = d.span / 2;
  for (let i = 1; i < 4; i++) {
    const t = i / 4;
    x.beginPath(); x.moveTo(-half, d.wingY + d.chord * t * 0.9 + d.sweep * 0.5); x.lineTo(half, d.wingY + d.chord * t * 0.9 + d.sweep * 0.5); x.globalAlpha = 0.5; x.stroke();
  }
  x.globalAlpha = 1;
  // ailerons / flaps
  x.lineWidth = 0.5;
  for (const s of [-1, 1]) {
    x.beginPath();
    x.moveTo(s * half * 0.55, d.wingY + d.sweep * 0.6 + d.tip * 0.85 + (d.chord - d.tip) * 0.35);
    x.lineTo(s * half * 0.92, d.wingY + d.sweep + d.tip * 0.72);
    x.moveTo(s * half * 0.55, d.wingY + d.sweep * 0.6 + d.tip * 0.85 + (d.chord - d.tip) * 0.35);
    x.lineTo(s * d.fw * 0.6, d.wingY + d.chord * 0.78);
    x.stroke();
  }
  // leading edge highlight
  x.strokeStyle = 'rgba(255,255,255,0.28)'; x.lineWidth = 0.8;
  for (const s of [-1, 1]) {
    x.beginPath(); x.moveTo(s * d.fw * 0.5, d.wingY + 0.4); x.lineTo(s * half * 0.95, d.wingY + d.sweep + 0.4); x.stroke();
  }
  // wing walk / metal sheen
  if (metal) {
    const sh = x.createLinearGradient(-half, 0, half, 0);
    sh.addColorStop(0, 'rgba(255,255,255,0)'); sh.addColorStop(0.3, 'rgba(255,255,255,0.22)'); sh.addColorStop(0.36, 'rgba(255,255,255,0)');
    sh.addColorStop(0.7, 'rgba(255,255,255,0.12)'); sh.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = sh; x.fillRect(-half, -d.h / 2, d.span, d.h);
  }
  x.restore();

  // wing stripes (invasion stripes, theatre bands)
  if (d.stripes) {
    x.save(); planeSilhouette(x, d); x.clip();
    const sw = 2.2;
    for (let i = 0; i < 5; i++) {
      x.fillStyle = i % 2 ? '#111' : '#eee';
      for (const s of [-1, 1]) x.fillRect(s > 0 ? half * 0.42 + i * sw : -half * 0.42 - (i + 1) * sw, d.wingY - 2, sw, d.chord + 6);
    }
    x.restore();
  }
  if (d.band) { // yellow leading edge band (Japanese ID strip)
    x.save(); planeSilhouette(x, d); x.clip();
    x.strokeStyle = d.band; x.lineWidth = 1.6;
    for (const s of [-1, 1]) { x.beginPath(); x.moveTo(s * d.fw * 0.6, d.wingY + 0.8); x.lineTo(s * half * 0.55, d.wingY + d.sweep * 0.55 + 0.8); x.stroke(); }
    x.restore();
  }

  // insignia on wings
  const ir = Math.min(d.chord * 0.36, d.span * 0.07);
  const iy = d.wingY + d.sweep * 0.7 + d.chord * 0.42;
  const outer = d.engines.length ? Math.max(...d.engines.map(Math.abs)) : 0;
  const ix = outer ? Math.min(half * 0.86, outer + (half - outer) * 0.5) : half * 0.66;
  if (d.ins === 'us') insignia(x, 'us', -ix, iy, ir * 0.85);
  else for (const s of [-1, 1]) insignia(x, d.ins, s * ix, iy, ir);

  // engine nacelles
  for (const e of d.engines) nacelle(x, d, P, e);

  // fuselage(s)
  if (d.boom) {
    for (const s of [-1, 1]) boomFuselage(x, d, P, s * d.boom);
    // central pod
    fuselage(x, d, P, 0, d.len * 0.58, d.fw, 'glass', -d.len * 0.13);
  } else {
    fuselage(x, d, P, 0, d.len, d.fw, d.nose, 0);
  }
  // tail fin (seen from above: a thin dark line)
  if (!d.boom) {
    x.fillStyle = shade(P.top, -0.25);
    x.beginPath(); x.ellipse(0, d.tail[2] + d.tail[1] * 0.4, 0.9, d.tail[1] * 0.9, 0, 0, TAU); x.fill();
  }
  // canopy
  const [cy, cl, cw] = d.canopy;
  if (cl > 0) canopy(x, d.boom ? 0 : 0, cy, cl, cw);
  if (d.nose === 'glass' && !d.boom) glassNose(x, d);
  // jet exhausts
  if (d.jet && !d.engines.length) {
    x.fillStyle = '#222'; x.beginPath(); x.arc(0, d.len / 2 - 1, d.fw * 0.22, 0, TAU); x.fill();
  }
  // outline for crispness
  x.save();
  x.globalCompositeOperation = 'source-atop';
  x.restore();
}

function fuselage(x, d, P, cx, len, fw, nose, oy) {
  x.save();
  x.translate(0, oy);
  fuselagePath(x, cx, len, fw, nose, d.tailW ?? 0.18, d.maxAt ?? 0.3);
  const g = x.createLinearGradient(cx - fw / 2, 0, cx + fw / 2, 0);
  g.addColorStop(0, P.dark); g.addColorStop(0.38, P.light); g.addColorStop(0.55, P.top); g.addColorStop(1, P.dark);
  x.fillStyle = g; x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.35)'; x.lineWidth = 0.5; x.stroke();
  // camo on fuselage
  if (P.camo) {
    x.save(); x.clip();
    camo(x, P, rng(hash(d.seed, 'f')), fw * 2, len * 1.2, 0.85);
    x.restore();
  }
  // panel lines
  x.save();
  fuselagePath(x, cx, len, fw, nose, d.tailW ?? 0.18, d.maxAt ?? 0.3); x.clip();
  x.strokeStyle = P.line; x.lineWidth = 0.35;
  for (let i = 1; i < 6; i++) { const y = -len / 2 + (len * i) / 6; x.beginPath(); x.moveTo(cx - fw, y); x.lineTo(cx + fw, y); x.stroke(); }
  // cowling / nose colour
  const cowl = d.accent || d.cowl || (nose === 'radial' ? '#2a2a2a' : null);
  if (cowl && nose !== 'glass') {
    x.fillStyle = cowl;
    x.fillRect(cx - fw, -len / 2 - 2, fw * 2, len * (nose === 'radial' ? 0.15 : 0.13));
    if (nose === 'radial') { // cylinder ring
      x.strokeStyle = 'rgba(255,255,255,0.15)'; x.lineWidth = 0.4;
      x.beginPath(); x.moveTo(cx - fw, -len / 2 + len * 0.07); x.lineTo(cx + fw, -len / 2 + len * 0.07); x.stroke();
    }
  }
  if (d.accent && d.accentTail) { x.fillStyle = d.accent; x.fillRect(cx - fw, len / 2 - len * 0.16, fw * 2, len * 0.06); }
  // exhaust stains
  if (!d.jet && nose !== 'glass' && !d.engines.length) {
    x.fillStyle = 'rgba(20,18,16,0.35)';
    for (const s of [-1, 1]) x.fillRect(cx + s * fw * 0.36 - 0.5, -len / 2 + len * 0.15, 1, len * 0.18);
  }
  // fuselage highlight
  const hl = x.createLinearGradient(cx - fw / 2, 0, cx + fw / 2, 0);
  hl.addColorStop(0.3, 'rgba(255,255,255,0)'); hl.addColorStop(0.4, 'rgba(255,255,255,0.22)'); hl.addColorStop(0.5, 'rgba(255,255,255,0)');
  x.fillStyle = hl; x.fillRect(cx - fw, -len / 2 - 2, fw * 2, len + 4);
  x.restore();
  // spinner
  if (!d.jet && nose !== 'glass' && !(d.boom && cx === 0) && !d.engines.length) {
    x.fillStyle = d.spinner || shade(P.top, -0.3);
    x.beginPath(); x.ellipse(cx, -len / 2 + (nose === 'inline' ? 0 : 0.6), fw * 0.18, 1.8, 0, 0, TAU); x.fill();
  }
  x.restore();
}

function boomFuselage(x, d, P, bx) {
  const len = d.len * 0.92, fw = d.fw * 0.72;
  x.save();
  x.translate(bx, d.len * 0.02);
  fuselagePath(x, 0, len, fw, 'inline', 0.45, 0.22);
  const g = x.createLinearGradient(-fw / 2, 0, fw / 2, 0);
  g.addColorStop(0, P.dark); g.addColorStop(0.4, P.light); g.addColorStop(1, P.dark);
  x.fillStyle = g; x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.35)'; x.lineWidth = 0.5; x.stroke();
  // supercharger / radiator bulges
  x.fillStyle = shade(P.top, -0.15);
  x.beginPath(); x.ellipse(0, len * 0.08, fw * 0.62, len * 0.1, 0, 0, TAU); x.fill();
  x.fillStyle = d.accent || shade(P.top, -0.35);
  x.fillRect(-fw / 2, -len / 2 - 1, fw, len * 0.08);
  x.restore();
  // fins at the end of each boom
  x.fillStyle = shade(P.top, -0.25);
  x.beginPath(); x.ellipse(bx, d.tail[2] + d.tail[1] * 0.5, 1.1, d.tail[1] * 0.9, 0, 0, TAU); x.fill();
}

function nacelle(x, d, P, ex) {
  const nl = d.nacLen || d.chord * 1.4, nw = d.nacW || d.chord * 0.5;
  const y0 = d.wingY - nl * 0.45 + Math.abs(ex) / (d.span / 2) * d.sweep * 0.6;
  x.save();
  x.translate(ex, y0 + nl / 2);
  const g = x.createLinearGradient(-nw / 2, 0, nw / 2, 0);
  g.addColorStop(0, P.dark); g.addColorStop(0.4, P.light); g.addColorStop(1, P.dark);
  x.fillStyle = g;
  x.beginPath();
  x.moveTo(-nw * 0.42, -nl / 2);
  x.quadraticCurveTo(-nw / 2, 0, -nw * 0.25, nl / 2);
  x.lineTo(nw * 0.25, nl / 2);
  x.quadraticCurveTo(nw / 2, 0, nw * 0.42, -nl / 2);
  x.closePath();
  x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.35)'; x.lineWidth = 0.4; x.stroke();
  x.fillStyle = d.jet ? '#2b2b2b' : (d.accent || '#2a2a2a');
  x.fillRect(-nw * 0.42, -nl / 2, nw * 0.84, nl * 0.12);
  if (!d.jet) { x.fillStyle = shade(P.top, -0.35); x.beginPath(); x.ellipse(0, -nl / 2, nw * 0.16, 1.4, 0, 0, TAU); x.fill(); }
  else { x.fillStyle = '#111'; x.beginPath(); x.ellipse(0, nl / 2 - 0.5, nw * 0.24, 1, 0, 0, TAU); x.fill(); }
  x.restore();
}

function canopy(x, cx, cy, cl, cw) {
  x.save();
  const g = x.createLinearGradient(cx - cw / 2, cy, cx + cw / 2, cy + cl);
  g.addColorStop(0, '#d7eef8'); g.addColorStop(0.35, '#6c9bb6'); g.addColorStop(1, '#1d3446');
  x.fillStyle = g;
  x.beginPath(); x.ellipse(cx, cy, cw / 2, cl / 2, 0, 0, TAU); x.fill();
  x.strokeStyle = 'rgba(30,35,40,0.7)'; x.lineWidth = 0.35;
  x.stroke();
  x.beginPath(); x.moveTo(cx - cw / 2, cy - cl * 0.1); x.lineTo(cx + cw / 2, cy - cl * 0.1);
  x.moveTo(cx - cw / 2 * 0.9, cy + cl * 0.2); x.lineTo(cx + cw / 2 * 0.9, cy + cl * 0.2); x.stroke();
  x.fillStyle = 'rgba(255,255,255,0.75)';
  x.beginPath(); x.ellipse(cx - cw * 0.16, cy - cl * 0.2, cw * 0.08, cl * 0.2, 0, 0, TAU); x.fill();
  x.restore();
}

function glassNose(x, d) {
  const y = -d.len / 2;
  x.save();
  const g = x.createRadialGradient(-1, y + 2, 0.5, 0, y + 3, d.fw * 0.45);
  g.addColorStop(0, '#e3f4fb'); g.addColorStop(0.5, '#7aa6be'); g.addColorStop(1, '#2a4558');
  x.fillStyle = g;
  x.beginPath(); x.ellipse(0, y + d.fw * 0.28, d.fw * 0.3, d.fw * 0.34, 0, 0, TAU); x.fill();
  x.strokeStyle = 'rgba(20,25,30,0.6)'; x.lineWidth = 0.3;
  for (let i = -1; i <= 1; i++) { x.beginPath(); x.moveTo(i * d.fw * 0.1, y); x.lineTo(i * d.fw * 0.16, y + d.fw * 0.55); x.stroke(); }
  x.restore();
}

function camo(x, P, r, w, h, alpha = 0.9) {
  x.save();
  x.globalAlpha = alpha;
  if (P.splinter) {
    for (let i = 0; i < 14; i++) {
      x.fillStyle = P.camo[i % P.camo.length];
      x.beginPath();
      const cx = r.range(-w / 2, w / 2), cy = r.range(-h / 2, h / 2), s = r.range(4, 12);
      x.moveTo(cx - s, cy - s * 0.4); x.lineTo(cx + s * 0.6, cy - s); x.lineTo(cx + s, cy + s * 0.5); x.lineTo(cx - s * 0.3, cy + s * 0.8);
      x.closePath(); x.fill();
    }
  } else {
    for (let i = 0; i < 10; i++) {
      x.fillStyle = P.camo[i % P.camo.length];
      x.beginPath();
      const cx = r.range(-w / 2, w / 2), cy = r.range(-h / 2, h / 2);
      x.ellipse(cx, cy, r.range(4, 10), r.range(3, 7), r.range(0, 3), 0, TAU);
      x.fill();
    }
  }
  x.restore();
}

// ---------------------------------------------------------------------------
// Ground vehicles and emplacements
// ---------------------------------------------------------------------------

const ARMY = {
  jp: { body: '#857a46', dark: '#5e5530', light: '#a89b63', ins: 'jp' },
  de: { body: '#9d8d58', dark: '#6f6338', light: '#c1b07a', stripe: '#4d5a37', ins: 'de' },
  us: { body: '#5c6238', dark: '#3c4024', light: '#7c8450', ins: 'us' },
};
const NAVY = {
  jp: { hull: '#6f767c', deck: '#a1855a', dark: '#4a5056', light: '#8e969c', ins: 'jp', line: '#3b3f43' },
  de: { hull: '#8a9197', deck: '#9f9f9a', dark: '#5f666c', light: '#b0b7bc', ins: 'de', line: '#45494d' },
  us: { hull: '#5f6f80', deck: '#6f7680', dark: '#3e4a57', light: '#8796a6', ins: 'us', line: '#30383f' },
};

function boxShade(x, cx, cy, w, h, col, r = 1.5) {
  const g = x.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
  g.addColorStop(0, shade(col, 0.2)); g.addColorStop(1, shade(col, -0.25));
  x.fillStyle = g;
  roundRect(x, cx - w / 2, cy - h / 2, w, h, r); x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.4)'; x.lineWidth = 0.6; x.stroke();
}
function roundRect(x, X, Y, w, h, r) {
  x.beginPath();
  x.moveTo(X + r, Y); x.lineTo(X + w - r, Y); x.quadraticCurveTo(X + w, Y, X + w, Y + r);
  x.lineTo(X + w, Y + h - r); x.quadraticCurveTo(X + w, Y + h, X + w - r, Y + h);
  x.lineTo(X + r, Y + h); x.quadraticCurveTo(X, Y + h, X, Y + h - r);
  x.lineTo(X, Y + r); x.quadraticCurveTo(X, Y, X + r, Y); x.closePath();
}

function tracks(x, w, h) {
  for (const s of [-1, 1]) {
    x.fillStyle = '#2b2a26';
    roundRect(x, s * w / 2 - (s > 0 ? 5 : 0), -h / 2, 5, h, 2); x.fill();
    x.strokeStyle = '#4a4740'; x.lineWidth = 0.6;
    for (let y = -h / 2 + 1.5; y < h / 2; y += 2.2) { x.beginPath(); x.moveTo(s * w / 2 - (s > 0 ? 5 : 0), y); x.lineTo(s * w / 2 + (s > 0 ? 0 : 5), y); x.stroke(); }
  }
}

function tank(o) {
  return Object.assign({ type: 'tank', w: 28, h: 38, army: 'us', heavy: false, turret: 'tturret_us', draw: drawTank }, o);
}
function drawTank(x, d) {
  const A = ARMY[d.army];
  const w = d.w - 4, h = d.h - 4;
  tracks(x, w, h);
  boxShade(x, 0, 0, w - 8, h - 2, A.body, 2);
  if (A.stripe) { x.strokeStyle = rgba(A.stripe, 0.8); x.lineWidth = 2.2; x.beginPath(); x.moveTo(-w / 2 + 5, -h / 3); x.bezierCurveTo(0, -h / 6, -4, h / 6, w / 2 - 5, h / 3); x.stroke(); }
  // engine deck grilles
  x.fillStyle = 'rgba(0,0,0,0.3)';
  for (let i = 0; i < 3; i++) x.fillRect(-w / 2 + 7, h / 2 - 9 + i * 2.2, w - 14, 1);
  x.fillStyle = A.dark; x.fillRect(-2, -h / 2 + 1, 4, 3);
}
function tankTurret(army, size = 1) {
  return {
    type: 'turret', w: 24 * size, h: 40 * size, army, size, draw(x, d) {
      const A = ARMY[d.army];
      const s = d.size;
      // barrel
      x.fillStyle = shade(A.body, -0.4);
      x.fillRect(-1.3 * s, -19 * s, 2.6 * s, 16 * s);
      x.fillStyle = shade(A.body, -0.55); x.fillRect(-1.8 * s, -19.5 * s, 3.6 * s, 2.5 * s);
      const g = x.createRadialGradient(-3 * s, -3 * s, 1, 0, 0, 10 * s);
      g.addColorStop(0, A.light); g.addColorStop(1, A.dark);
      x.fillStyle = g;
      x.beginPath(); x.ellipse(0, 1 * s, 7.5 * s, 8.5 * s, 0, 0, TAU); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.45)'; x.lineWidth = 0.6; x.stroke();
      x.fillStyle = A.dark; x.beginPath(); x.arc(2 * s, 3 * s, 2.2 * s, 0, TAU); x.fill();
      insignia(x, A.ins, -3 * s, 4 * s, 1.6 * s);
    },
  };
}

function truck(army) {
  return {
    type: 'truck', w: 16, h: 34, army, draw(x, d) {
      const A = ARMY[d.army];
      x.fillStyle = '#1e1e1e';
      for (const [px, py] of [[-6.5, -10], [5, -10], [-6.5, 6], [5, 6], [-6.5, 11], [5, 11]]) x.fillRect(px, py, 1.6, 4);
      boxShade(x, 0, -10, 11, 9, shade(A.body, -0.1), 1.5);
      x.fillStyle = '#9fc0d0'; x.fillRect(-4, -13.5, 8, 2);
      // canvas top
      const g = x.createLinearGradient(-6, 0, 6, 0);
      g.addColorStop(0, shade(A.body, -0.2)); g.addColorStop(0.5, shade(A.body, 0.25)); g.addColorStop(1, shade(A.body, -0.2));
      x.fillStyle = g; roundRect(x, -6.5, -4.5, 13, 20, 2); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.25)'; x.lineWidth = 0.5;
      for (let i = 0; i < 4; i++) { x.beginPath(); x.moveTo(-6.5, -1 + i * 4.5); x.lineTo(6.5, -1 + i * 4.5); x.stroke(); }
    },
  };
}

function aaSite(army) {
  return {
    type: 'aa', w: 38, h: 38, army, draw(x, d) {
      // sandbag ring
      x.fillStyle = 'rgba(0,0,0,0.25)'; x.beginPath(); x.arc(1.5, 1.5, 17, 0, TAU); x.fill();
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * TAU;
        const g = x.createRadialGradient(Math.cos(a) * 15 - 1, Math.sin(a) * 15 - 1, 0.5, Math.cos(a) * 15, Math.sin(a) * 15, 4);
        g.addColorStop(0, '#cbbd8e'); g.addColorStop(1, '#857a55');
        x.fillStyle = g; x.beginPath(); x.ellipse(Math.cos(a) * 15, Math.sin(a) * 15, 4, 3, a + Math.PI / 2, 0, TAU); x.fill();
      }
      x.fillStyle = '#4b4636'; x.beginPath(); x.arc(0, 0, 11.5, 0, TAU); x.fill();
      x.fillStyle = 'rgba(0,0,0,0.25)';
      for (let i = 0; i < 4; i++) { const a = i * 1.7 + 0.4; x.fillRect(Math.cos(a) * 8 - 2, Math.sin(a) * 8 - 1, 4, 2.5); }
    },
  };
}
function aaGun(army) {
  return {
    type: 'turret', w: 22, h: 34, army, draw(x, d) {
      const A = ARMY[d.army];
      x.fillStyle = '#262626';
      x.fillRect(-3.2, -16, 1.6, 14); x.fillRect(1.6, -16, 1.6, 14);
      x.fillStyle = '#111'; x.fillRect(-3.6, -16.5, 2.4, 2); x.fillRect(1.2, -16.5, 2.4, 2);
      boxShade(x, 0, 0, 12, 10, A.body, 2);
      x.fillStyle = shade(A.body, -0.4); x.fillRect(-5, -6, 10, 2);
    },
  };
}

function bunker() {
  return {
    type: 'bunker', w: 44, h: 44, draw(x) {
      x.fillStyle = 'rgba(0,0,0,0.3)';
      poly(x, 6, 20, 2, 2); x.fill();
      const g = x.createRadialGradient(-6, -6, 2, 0, 0, 22);
      g.addColorStop(0, '#c2c0b6'); g.addColorStop(1, '#7c7a72');
      x.fillStyle = g; poly(x, 6, 20, 0, 0); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.4)'; x.lineWidth = 0.8; x.stroke();
      x.fillStyle = '#a9a79d'; poly(x, 6, 13, 0, 0); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.25)'; x.stroke();
      x.fillStyle = '#1b1b1b'; x.fillRect(-7, -15, 14, 2.4);
      // camouflage net patches
      x.fillStyle = 'rgba(70,90,50,0.45)';
      x.beginPath(); x.ellipse(-8, 6, 7, 5, 0.5, 0, TAU); x.ellipse(9, -4, 5, 6, 0.2, 0, TAU); x.fill();
    },
  };
}
function poly(x, n, r, cx, cy, rot = Math.PI / 6) {
  x.beginPath();
  for (let i = 0; i < n; i++) { const a = rot + (i / n) * TAU; x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); }
  x.closePath();
}

function artilleryBase(army) {
  return {
    type: 'aa', w: 30, h: 30, army, draw(x, d) {
      const A = ARMY[d.army];
      x.fillStyle = 'rgba(60,50,30,0.35)'; x.beginPath(); x.ellipse(0, 2, 14, 12, 0, 0, TAU); x.fill();
      x.strokeStyle = shade(A.body, -0.35); x.lineWidth = 2.2;
      x.beginPath(); x.moveTo(-3, 2); x.lineTo(-10, 13); x.moveTo(3, 2); x.lineTo(10, 13); x.stroke();
      x.fillStyle = '#222'; x.fillRect(-9, -2, 3, 6); x.fillRect(6, -2, 3, 6);
    },
  };
}
function artilleryGun(army) {
  return {
    type: 'turret', w: 18, h: 40, army, draw(x, d) {
      const A = ARMY[d.army];
      x.fillStyle = shade(A.body, -0.35); x.fillRect(-1.4, -19, 2.8, 18);
      boxShade(x, 0, 1, 11, 6, A.body, 1.5);
    },
  };
}

function depot() {
  return {
    type: 'depot', w: 48, h: 48, draw(x) {
      x.fillStyle = 'rgba(80,70,50,0.35)'; roundRect(x, -23, -23, 46, 46, 4); x.fill();
      for (const [cx, cy] of [[-11, -11], [11, -11], [-11, 11], [11, 11]]) {
        x.fillStyle = 'rgba(0,0,0,0.3)'; x.beginPath(); x.arc(cx + 1.5, cy + 1.5, 9, 0, TAU); x.fill();
        const g = x.createRadialGradient(cx - 3, cy - 3, 1, cx, cy, 9);
        g.addColorStop(0, '#d8d6cc'); g.addColorStop(1, '#8a877b');
        x.fillStyle = g; x.beginPath(); x.arc(cx, cy, 8.5, 0, TAU); x.fill();
        x.strokeStyle = 'rgba(0,0,0,0.35)'; x.lineWidth = 0.5;
        x.beginPath(); x.arc(cx, cy, 6, 0, TAU); x.stroke();
      }
      x.strokeStyle = '#5a5446'; x.lineWidth = 1.2;
      x.beginPath(); x.moveTo(-11, 0); x.lineTo(11, 0); x.moveTo(0, -11); x.lineTo(0, 11); x.stroke();
    },
  };
}

// ---------------------------------------------------------------------------
// Ships
// ---------------------------------------------------------------------------

function hullPath(x, w, h, bow = 0.22, stern = 0.08) {
  const hw = w / 2, hh = h / 2;
  x.beginPath();
  x.moveTo(0, -hh);
  x.bezierCurveTo(hw * 0.55, -hh + h * bow * 0.3, hw, -hh + h * bow * 0.8, hw, -hh + h * bow);
  x.lineTo(hw, hh - h * stern);
  x.quadraticCurveTo(hw * 0.95, hh, 0, hh);
  x.quadraticCurveTo(-hw * 0.95, hh, -hw, hh - h * stern);
  x.lineTo(-hw, -hh + h * bow);
  x.bezierCurveTo(-hw, -hh + h * bow * 0.8, -hw * 0.55, -hh + h * bow * 0.3, 0, -hh);
  x.closePath();
}

/**
 * Ship definition. mounts are turret slots { x, y, t: 'l'|'m'|'s'|'aa' }
 * placed by game.js; stacks are funnel positions for smoke.
 */
function ship(o) {
  return Object.assign({ type: 'ship', navy: 'us', w: 30, h: 130, mounts: [], stacks: [], blocks: [], draw: drawShip }, o);
}
function drawShip(x, d) {
  const N = NAVY[d.navy];
  const w = d.w - 2, h = d.h - 2;
  // hull
  hullPath(x, w, h, d.bow ?? 0.22, d.stern ?? 0.08);
  const g = x.createLinearGradient(-w / 2, 0, w / 2, 0);
  g.addColorStop(0, N.dark); g.addColorStop(0.5, N.light); g.addColorStop(1, N.dark);
  x.fillStyle = g; x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.5)'; x.lineWidth = 0.8; x.stroke();
  // deck
  x.save();
  x.scale(0.84, 0.97);
  hullPath(x, w, h, d.bow ?? 0.22, d.stern ?? 0.08);
  x.restore();
  x.fillStyle = d.carrier ? '#5d5f61' : N.deck; x.fill();
  x.save(); x.clip();
  if (!d.carrier) {
    x.strokeStyle = 'rgba(0,0,0,0.12)'; x.lineWidth = 0.4;
    for (let X = -w / 2; X < w / 2; X += 1.6) { x.beginPath(); x.moveTo(X, -h / 2); x.lineTo(X, h / 2); x.stroke(); }
  } else {
    // flight deck markings
    x.strokeStyle = 'rgba(255,255,255,0.75)'; x.lineWidth = 0.8;
    x.setLineDash([5, 4]);
    x.beginPath(); x.moveTo(-2, -h / 2 + 8); x.lineTo(-2, h / 2 - 6); x.stroke();
    x.setLineDash([]);
    x.strokeStyle = 'rgba(0,0,0,0.25)'; x.lineWidth = 0.4;
    for (let Y = -h / 2; Y < h / 2; Y += 6) { x.beginPath(); x.moveTo(-w / 2, Y); x.lineTo(w / 2, Y); x.stroke(); }
    if (d.navy === 'jp') { insignia(x, 'jp', -2, -h / 2 + h * 0.14, 6); }
    else { x.fillStyle = 'rgba(255,255,255,0.8)'; x.font = 'bold 14px sans-serif'; x.textAlign = 'center'; x.fillText(String(d.hullNo || 12), -2, h / 2 - 22); }
    // elevators
    x.strokeStyle = 'rgba(0,0,0,0.4)'; x.lineWidth = 0.8;
    for (const ey of [-0.18, 0.1]) x.strokeRect(-12, ey * h, 20, 20);
  }
  x.restore();
  // superstructure blocks
  for (const b of d.blocks) {
    x.fillStyle = 'rgba(0,0,0,0.35)'; roundRect(x, b.x - b.w / 2 + 1.5, b.y - b.h / 2 + 2, b.w, b.h, 1.5); x.fill();
    boxShade(x, b.x, b.y, b.w, b.h, b.c || N.light, 1.5);
    if (b.bridge) { x.fillStyle = '#1d2b36'; x.fillRect(b.x - b.w / 2 + 1, b.y - b.h / 2 + 1, b.w - 2, 2); }
  }
  // funnels
  for (const s of d.stacks) {
    x.fillStyle = 'rgba(0,0,0,0.35)'; x.beginPath(); x.ellipse(s.x + 1.5, s.y + 2, s.r * 0.75, s.r, 0, 0, TAU); x.fill();
    const fg = x.createRadialGradient(s.x - 1, s.y - 1, 0.5, s.x, s.y, s.r);
    fg.addColorStop(0, N.light); fg.addColorStop(1, N.dark);
    x.fillStyle = fg; x.beginPath(); x.ellipse(s.x, s.y, s.r * 0.75, s.r, 0, 0, TAU); x.fill();
    x.fillStyle = '#111'; x.beginPath(); x.ellipse(s.x, s.y, s.r * 0.5, s.r * 0.72, 0, 0, TAU); x.fill();
  }
  // empty turret rings (turrets are drawn by the game on top)
  for (const m of d.mounts) {
    x.fillStyle = 'rgba(0,0,0,0.35)';
    x.beginPath(); x.arc(m.x, m.y, MOUNT_R[m.t] + 1, 0, TAU); x.fill();
  }
  if (d.flagIns && !d.carrier) insignia(x, N.ins === 'us' ? 'us' : N.ins, 0, h / 2 - h * 0.1, Math.min(4, w * 0.14));
}

const MOUNT_R = { l: 8.5, m: 6, s: 4.2, aa: 3.6 };

function navalTurret(t, navy) {
  const R = MOUNT_R[t];
  const guns = t === 'l' ? 3 : t === 'm' ? 2 : t === 's' ? 1 : 2;
  const blen = t === 'l' ? 20 : t === 'm' ? 14 : t === 's' ? 10 : 7;
  return {
    type: 'turret', w: R * 2.6, h: (blen + R) * 2, navy, t, draw(x, d) {
      const N = NAVY[d.navy];
      x.fillStyle = '#2a2c2e';
      const sp = R * 0.45;
      for (let i = 0; i < guns; i++) {
        const gx = (i - (guns - 1) / 2) * sp;
        x.fillRect(gx - (t === 'aa' ? 0.45 : 0.8), -blen - R * 0.4, t === 'aa' ? 0.9 : 1.6, blen);
      }
      const g = x.createRadialGradient(-R * 0.3, -R * 0.3, 0.5, 0, 0, R);
      g.addColorStop(0, N.light); g.addColorStop(1, N.dark);
      x.fillStyle = g;
      x.beginPath();
      x.moveTo(-R, R * 0.6); x.lineTo(-R * 0.85, -R * 0.7); x.quadraticCurveTo(0, -R * 1.15, R * 0.85, -R * 0.7); x.lineTo(R, R * 0.6);
      x.quadraticCurveTo(0, R * 1.05, -R, R * 0.6); x.closePath();
      x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.5)'; x.lineWidth = 0.5; x.stroke();
      x.fillStyle = 'rgba(255,255,255,0.15)'; x.fillRect(-R * 0.6, -R * 0.4, R * 1.2, 0.6);
    },
  };
}

function submarine(navy) {
  return {
    type: 'ship', w: 14, h: 104, navy, mounts: [], stacks: [], draw(x, d) {
      const N = NAVY[d.navy];
      x.fillStyle = '#2d3236';
      x.beginPath(); x.ellipse(0, 0, 6.5, 51, 0, 0, TAU); x.fill();
      x.fillStyle = shade('#3f464b', 0.1); x.beginPath(); x.ellipse(0, 0, 3.6, 46, 0, 0, TAU); x.fill();
      boxShade(x, 0, -8, 5, 14, '#454c52', 2);
      x.fillStyle = '#222'; x.fillRect(-0.5, -22, 1, 6);
      x.fillStyle = N.ins === 'jp' ? '#a33' : '#ddd'; x.fillRect(-1.5, -10, 3, 1.2);
    },
  };
}

function ptBoat(navy) {
  return ship({ navy, w: 18, h: 58, bow: 0.3, stern: 0.02, blocks: [{ x: 0, y: -4, w: 8, h: 12, bridge: true }], mounts: [], flagIns: false });
}
function barge(navy) {
  return {
    type: 'ship', w: 18, h: 30, navy, mounts: [], stacks: [], draw(x, d) {
      const N = NAVY[d.navy];
      boxShade(x, 0, 0, 16, 28, N.hull, 2);
      x.fillStyle = shade(N.hull, -0.3); x.fillRect(-6, -10, 12, 20);
      x.fillStyle = 'rgba(70,80,50,0.9)';
      for (let i = 0; i < 6; i++) { x.beginPath(); x.arc(-3 + (i % 2) * 6, -7 + Math.floor(i / 2) * 6, 1.6, 0, TAU); x.fill(); }
      x.fillStyle = shade(N.hull, 0.2); x.fillRect(-7, -14, 14, 3);
    },
  };
}

// ---------------------------------------------------------------------------
// Trains, rail gun, flak tower, land cruiser (Europe bosses)
// ---------------------------------------------------------------------------

function locomotive() {
  return {
    type: 'vehicle', w: 22, h: 54, draw(x) {
      x.fillStyle = '#2a2a2a'; roundRect(x, -10, -26, 20, 52, 3); x.fill();
      const g = x.createLinearGradient(-8, 0, 8, 0);
      g.addColorStop(0, '#1f1f1f'); g.addColorStop(0.5, '#4a4a4a'); g.addColorStop(1, '#1f1f1f');
      x.fillStyle = g; roundRect(x, -7.5, -25, 15, 34, 6); x.fill();
      boxShade(x, 0, 16, 18, 16, '#3c3c3c', 1.5);
      x.fillStyle = '#7a2a20'; x.fillRect(-9, 8, 18, 1.5);
      x.fillStyle = '#111'; x.beginPath(); x.arc(0, -19, 2.5, 0, TAU); x.fill();
      x.fillStyle = '#555'; x.beginPath(); x.arc(0, -10, 2, 0, TAU); x.fill();
    },
  };
}
function railcar(kind) {
  return {
    type: 'vehicle', w: 20, h: 48, kind, draw(x, d) {
      x.fillStyle = '#222'; x.fillRect(-9, -23, 18, 46);
      if (d.kind === 'tank') {
        const g = x.createLinearGradient(-8, 0, 8, 0);
        g.addColorStop(0, '#2b2b2b'); g.addColorStop(0.5, '#6d6d66'); g.addColorStop(1, '#2b2b2b');
        x.fillStyle = g; roundRect(x, -8, -21, 16, 42, 8); x.fill();
      } else if (d.kind === 'flat') {
        x.fillStyle = '#6b5638'; x.fillRect(-9, -22, 18, 44);
        boxShade(x, 0, 0, 12, 22, '#5e6340', 1.5);
      } else {
        boxShade(x, 0, 0, 18, 44, '#6b3a2a', 1);
        x.strokeStyle = 'rgba(0,0,0,0.3)'; x.lineWidth = 0.5;
        for (let i = 1; i < 6; i++) { x.beginPath(); x.moveTo(-9, -22 + i * 7.3); x.lineTo(9, -22 + i * 7.3); x.stroke(); }
      }
    },
  };
}

function railgun() {
  return {
    type: 'boss', w: 96, h: 380, mounts: [], draw(x, d) {
      // tracks
      x.fillStyle = '#4b4033'; x.fillRect(-46, -190, 92, 380);
      x.strokeStyle = '#2a2520'; x.lineWidth = 2;
      for (let y = -188; y < 190; y += 7) { x.beginPath(); x.moveTo(-46, y); x.lineTo(46, y); x.stroke(); }
      x.strokeStyle = '#9a9a9a'; x.lineWidth = 2;
      for (const X of [-38, -26, 26, 38]) { x.beginPath(); x.moveTo(X, -190); x.lineTo(X, 190); x.stroke(); }
      // carriage
      boxShade(x, 0, 30, 84, 300, '#5b5f4a', 4);
      x.fillStyle = '#3f4234';
      for (let i = 0; i < 10; i++) x.fillRect(-42, -110 + i * 28, 84, 3);
      // big gun housing
      boxShade(x, 0, 40, 62, 110, '#6c705a', 6);
      // barrel
      const g = x.createLinearGradient(-9, 0, 9, 0);
      g.addColorStop(0, '#2c2e26'); g.addColorStop(0.45, '#7d8170'); g.addColorStop(1, '#2c2e26');
      x.fillStyle = g; roundRect(x, -9, -185, 18, 230, 6); x.fill();
      x.fillStyle = '#1b1c17'; x.fillRect(-11, -188, 22, 8);
      x.fillStyle = '#4a4d3f'; for (let i = 0; i < 4; i++) x.fillRect(-10, -150 + i * 40, 20, 4);
      insignia(x, 'de', 0, 140, 10);
    },
  };
}

function flaktower() {
  return {
    type: 'boss', w: 270, h: 270, mounts: [], draw(x) {
      x.fillStyle = 'rgba(0,0,0,0.4)'; roundRect(x, -122, -118, 250, 250, 8); x.fill();
      const g = x.createLinearGradient(-130, -130, 130, 130);
      g.addColorStop(0, '#b9b7ae'); g.addColorStop(1, '#6f6d66');
      x.fillStyle = g; roundRect(x, -128, -128, 256, 256, 6); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.5)'; x.lineWidth = 1.5; x.stroke();
      x.fillStyle = '#9c9a92'; roundRect(x, -96, -96, 192, 192, 4); x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.25)'; x.lineWidth = 0.8;
      for (let i = -96; i <= 96; i += 24) { x.beginPath(); x.moveTo(i, -96); x.lineTo(i, 96); x.moveTo(-96, i); x.lineTo(96, i); x.stroke(); }
      // corner gun platforms
      for (const [cx, cy] of [[-96, -96], [96, -96], [-96, 96], [96, 96]]) {
        x.fillStyle = 'rgba(0,0,0,0.35)'; x.beginPath(); x.arc(cx + 3, cy + 3, 34, 0, TAU); x.fill();
        const cg = x.createRadialGradient(cx - 10, cy - 10, 4, cx, cy, 34);
        cg.addColorStop(0, '#c9c7be'); cg.addColorStop(1, '#7c7a72');
        x.fillStyle = cg; x.beginPath(); x.arc(cx, cy, 33, 0, TAU); x.fill();
        x.strokeStyle = 'rgba(0,0,0,0.4)'; x.stroke();
      }
      // fire control in the middle
      x.fillStyle = '#6d6b64'; x.beginPath(); x.arc(0, 0, 30, 0, TAU); x.fill();
      x.fillStyle = '#4d4b45'; x.beginPath(); x.arc(0, 0, 18, 0, TAU); x.fill();
    },
  };
}

function landcruiser() {
  return {
    type: 'boss', w: 230, h: 370, mounts: [], draw(x) {
      const A = ARMY.de;
      // four track units
      for (const s of [-1, 1]) {
        for (const yy of [-1, 1]) {
          x.fillStyle = '#262521'; roundRect(x, s * 112 - (s > 0 ? 34 : 0), yy * 92 - 80, 34, 160, 6); x.fill();
          x.strokeStyle = '#47443c'; x.lineWidth = 1.4;
          for (let y = yy * 92 - 78; y < yy * 92 + 80; y += 5) { x.beginPath(); x.moveTo(s * 112 - (s > 0 ? 34 : 0), y); x.lineTo(s * 112 + (s > 0 ? 0 : 34), y); x.stroke(); }
        }
      }
      // hull
      hullPath(x, 170, 360, 0.08, 0.04);
      const g = x.createLinearGradient(-85, 0, 85, 0);
      g.addColorStop(0, A.dark); g.addColorStop(0.5, A.light); g.addColorStop(1, A.dark);
      x.fillStyle = g; x.fill();
      x.strokeStyle = 'rgba(0,0,0,0.5)'; x.lineWidth = 1.2; x.stroke();
      x.save(); x.clip();
      x.strokeStyle = rgba(A.stripe, 0.7); x.lineWidth = 9;
      for (let i = 0; i < 6; i++) { x.beginPath(); x.moveTo(-90, -160 + i * 64); x.bezierCurveTo(-30, -130 + i * 64, 20, -190 + i * 64, 90, -150 + i * 64); x.stroke(); }
      x.strokeStyle = 'rgba(0,0,0,0.25)'; x.lineWidth = 0.8;
      for (let y = -170; y < 180; y += 20) { x.beginPath(); x.moveTo(-85, y); x.lineTo(85, y); x.stroke(); }
      x.restore();
      boxShade(x, 0, 120, 120, 60, shade('#9d8d58', -0.15), 4);
      for (let i = 0; i < 4; i++) { x.fillStyle = '#2a2a2a'; x.fillRect(-50 + i * 30, 108, 18, 24); }
      insignia(x, 'de', 0, 168, 10);
    },
  };
}

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

const DEFS = {
  unknown: { w: 10, h: 10, draw(x) { x.fillStyle = '#f0f'; x.fillRect(-5, -5, 10, 10); } },

  // --- player aircraft ---
  p38: plane({ seed: 38, len: 50, fw: 7, span: 70, chord: 11, tip: 6.5, wingY: -6, sweep: 2.2, boom: 12, tail: [36, 6, 18], paint: 'baremetal', ins: 'us', canopy: [-11, 9, 5], accent: '#3b4d8f', nacLen: 16 }),
  p51: plane({ seed: 51, len: 50, fw: 7.4, span: 60, chord: 12, tip: 6, wingY: -4, sweep: 3.2, tail: [22, 7, 17], paint: 'baremetal', ins: 'us', canopy: [-3, 10, 4.8], accent: '#d8b020', accentTail: true, maxAt: 0.35 }),
  bf109: plane({ seed: 109, len: 48, fw: 6.8, span: 54, chord: 11, tip: 6, wingY: -5, sweep: 3.0, tail: [19, 6.5, 16], paint: 'de', ins: 'de', canopy: [-5, 9, 4.2], accent: '#e8c43a', spinner: '#e9e2d0', accentTail: true }),
  zero: plane({ seed: 6, len: 46, fw: 7.6, span: 62, chord: 12, tip: 5, wingY: -5, sweep: 3.2, tail: [21, 7, 15], nose: 'radial', paint: 'jpAmeiro', ins: 'jp', canopy: [-4, 11, 4.4], cowl: '#1d1d1d' }),

  // --- Japanese enemies ---
  zero_e: plane({ seed: 61, len: 40, fw: 6.6, span: 54, chord: 10.5, tip: 4.5, wingY: -4, sweep: 2.8, tail: [18, 6, 13], nose: 'radial', paint: 'jpGreen', ins: 'jp', canopy: [-3, 9.5, 3.8], cowl: '#1d1d1d', band: '#e0b33a' }),
  ki43: plane({ seed: 43, len: 40, fw: 6.2, span: 50, chord: 10, tip: 5, wingY: -4, sweep: 2, tail: [17, 6, 13], nose: 'radial', paint: 'jpDark', ins: 'jp', canopy: [-3, 9, 3.6], cowl: '#1a1a1a', band: '#e0b33a' }),
  n1k: plane({ seed: 11, len: 42, fw: 7.4, span: 52, chord: 11, tip: 5.5, wingY: -4, sweep: 2.4, tail: [18, 6.5, 14], nose: 'radial', paint: 'jpGreen', ins: 'jp', canopy: [-3, 9, 4], accent: '#c0302a', band: '#e0b33a' }),
  j7w: plane({ seed: 7, len: 42, fw: 7, span: 46, chord: 12, tip: 5, wingY: 6, sweep: 6, tail: [14, 4, -18], nose: 'inline', paint: 'jpGreen', ins: 'jp', canopy: [-6, 9, 4], jet: false, noseProp: false, propR: 1 }),
  d3a: plane({ seed: 3, len: 44, fw: 7, span: 58, chord: 11, tip: 5, wingY: -3, sweep: 2, shape: 'elliptic', tail: [20, 6.5, 15], nose: 'radial', paint: 'jpGreen', ins: 'jp', canopy: [0, 16, 4], cowl: '#222' }),
  b5n: plane({ seed: 5, len: 50, fw: 7.4, span: 66, chord: 12, tip: 5, wingY: -4, sweep: 2, tail: [22, 7, 18], nose: 'radial', paint: 'jpGreen', ins: 'jp', canopy: [0, 20, 4.2], cowl: '#222' }),
  g4m: plane({ seed: 4, len: 84, fw: 13, span: 112, chord: 18, tip: 8, wingY: -12, sweep: 3, tail: [36, 10, 32], nose: 'glass', engines: [-21, 21], paint: 'jpGreen', ins: 'jp', canopy: [-24, 12, 7], nacLen: 24, maxAt: 0.35, tailW: 0.3 }),
  h8k: plane({ seed: 8, len: 120, fw: 16, span: 170, chord: 22, tip: 9, wingY: -18, sweep: 2, tail: [52, 14, 44], nose: 'glass', engines: [-26, 26, -50, 50], paint: 'jpGreen', ins: 'jp', canopy: [-34, 14, 8], nacLen: 26, tailW: 0.35 }),
  l2d: plane({ seed: 22, len: 70, fw: 10, span: 104, chord: 16, tip: 7, wingY: -10, sweep: 2, tail: [32, 9, 27], nose: 'radial', engines: [-20, 20], paint: 'jpGreen', ins: 'jp', canopy: [-26, 8, 6], nacLen: 20, noseProp: false }),

  // --- German enemies ---
  bf109_e: plane({ seed: 190, len: 40, fw: 6, span: 46, chord: 9.5, tip: 5, wingY: -4, sweep: 2.6, tail: [16, 5.5, 13], paint: 'de', ins: 'de', canopy: [-4, 8, 3.6], accent: '#e8c43a' }),
  fw190: plane({ seed: 191, len: 40, fw: 7, span: 48, chord: 10.5, tip: 5, wingY: -4, sweep: 2.6, tail: [17, 6, 13], nose: 'radial', paint: 'de', ins: 'de', canopy: [-2, 8, 3.8], cowl: '#3a3d40' }),
  fw190d: plane({ seed: 192, len: 44, fw: 6.8, span: 48, chord: 10.5, tip: 5, wingY: -3, sweep: 2.6, tail: [17, 6, 15], nose: 'inline', paint: 'deGreen', ins: 'de', canopy: [-1, 8, 3.8], accent: '#c0302a', accentTail: true }),
  me262: plane({ seed: 262, len: 48, fw: 7, span: 52, chord: 10, tip: 6, wingY: -3, sweep: 8, tail: [18, 6, 16], nose: 'jet', jet: true, engines: [-11, 11], paint: 'deGreen', ins: 'de', canopy: [-4, 9, 4], nacLen: 20, nacW: 6.5 }),
  ju87: plane({ seed: 87, len: 46, fw: 7.4, span: 60, chord: 11, tip: 5, wingY: -4, sweep: 2, tail: [20, 7, 16], nose: 'inline', paint: 'deGreen', ins: 'de', canopy: [-1, 16, 4], accent: '#e8c43a' }),
  me410: plane({ seed: 410, len: 46, fw: 8, span: 62, chord: 12, tip: 6, wingY: -6, sweep: 2, tail: [22, 7, 17], nose: 'glass', engines: [-12, 12], paint: 'de', ins: 'de', canopy: [-11, 11, 5], nacLen: 16 }),
  ju88: plane({ seed: 88, len: 80, fw: 11, span: 108, chord: 17, tip: 8, wingY: -10, sweep: 3, tail: [34, 10, 30], nose: 'glass', engines: [-20, 20], paint: 'deGreen', ins: 'de', canopy: [-28, 10, 7], nacLen: 24 }),
  he111: plane({ seed: 111, len: 82, fw: 12, span: 116, chord: 20, tip: 7, wingY: -12, sweep: 5, shape: 'elliptic', tail: [36, 10, 31], nose: 'glass', engines: [-22, 22], paint: 'deGreen', ins: 'de', canopy: [0, 0, 0], nacLen: 24 }),
  fw200: plane({ seed: 200, len: 110, fw: 13, span: 168, chord: 20, tip: 8, wingY: -16, sweep: 3, tail: [46, 12, 42], nose: 'glass', engines: [-24, 24, -46, 46], paint: 'deGreen', ins: 'de', canopy: [-36, 10, 7], nacLen: 22 }),
  ju52: plane({ seed: 52, len: 74, fw: 11, span: 108, chord: 18, tip: 10, wingY: -8, sweep: 1, tail: [34, 10, 28], nose: 'radial', engines: [-22, 22], noseProp: true, paint: 'deGreen', ins: 'de', canopy: [-24, 8, 7], nacLen: 18 }),

  // --- Allied enemies (Europe) ---
  spitfire: plane({ seed: 300, len: 42, fw: 6.2, span: 50, chord: 11, tip: 4, wingY: -4, sweep: 0, shape: 'elliptic', tail: [17, 6, 14], paint: 'raf', ins: 'uk', canopy: [-2, 8, 3.6], spinner: '#b2242a' }),
  p47: plane({ seed: 47, len: 46, fw: 8.6, span: 54, chord: 12, tip: 5.5, wingY: -3, sweep: 2, shape: 'elliptic', tail: [20, 7, 15], nose: 'radial', paint: 'olive', ins: 'us', canopy: [-1, 9, 4.6], accent: '#f2f2f2', stripes: true }),
  tempest: plane({ seed: 33, len: 46, fw: 7.4, span: 52, chord: 12, tip: 5, wingY: -3, sweep: 1, shape: 'elliptic', tail: [19, 6.5, 15], paint: 'raf', ins: 'uk', canopy: [-1, 8, 4], accent: '#c9b98a', accentTail: true, stripes: true }),
  meteor: plane({ seed: 34, len: 50, fw: 7, span: 54, chord: 11, tip: 6, wingY: -3, sweep: 1, tail: [20, 6, 18], nose: 'jet', jet: true, engines: [-12, 12], paint: 'raf', ins: 'uk', canopy: [-10, 9, 4], nacLen: 18, nacW: 7 }),
  typhoon: plane({ seed: 35, len: 46, fw: 8, span: 56, chord: 12, tip: 5, wingY: -2, sweep: 1, tail: [19, 6.5, 16], paint: 'raf', ins: 'uk', canopy: [-1, 8, 4], stripes: true }),
  beaufighter: plane({ seed: 36, len: 58, fw: 9, span: 76, chord: 14, tip: 6, wingY: -8, sweep: 2, tail: [26, 8, 22], nose: 'inline', engines: [-14, 14], paint: 'raf', ins: 'uk', canopy: [-14, 9, 5], nacLen: 18 }),
  b25: plane({ seed: 25, len: 76, fw: 11, span: 106, chord: 17, tip: 9, wingY: -10, sweep: 1, tail: [36, 9, 30], nose: 'glass', engines: [-20, 20], paint: 'olive', ins: 'us', canopy: [-22, 10, 7], nacLen: 26 }),
  mosquito: plane({ seed: 98, len: 66, fw: 9, span: 90, chord: 15, tip: 7, wingY: -8, sweep: 1, tail: [30, 9, 25], nose: 'inline', engines: [-17, 17], paint: 'raf', ins: 'uk', canopy: [-18, 10, 6], nacLen: 22 }),
  b17: plane({ seed: 17, len: 112, fw: 14, span: 168, chord: 24, tip: 8, wingY: -16, sweep: 6, tail: [56, 15, 40], nose: 'glass', engines: [-25, 25, -48, 48], paint: 'olive', ins: 'us', canopy: [-30, 10, 8], nacLen: 26, tailW: 0.3 }),
  lancaster: plane({ seed: 1, len: 106, fw: 13, span: 172, chord: 22, tip: 9, wingY: -14, sweep: 3, tail: [54, 12, 42], nose: 'glass', engines: [-24, 24, -46, 46], paint: 'raf', ins: 'uk', canopy: [-28, 10, 8], nacLen: 26 }),
  c47: plane({ seed: 47.5, len: 76, fw: 12, span: 112, chord: 19, tip: 8, wingY: -10, sweep: 5, tail: [36, 10, 30], nose: 'inline', engines: [-21, 21], paint: 'olive', ins: 'us', canopy: [-30, 8, 7], nacLen: 22, stripes: true }),

  // --- US enemies (Pacific) ---
  f6f: plane({ seed: 66, len: 44, fw: 8.6, span: 56, chord: 12, tip: 6, wingY: -3, sweep: 1.5, tail: [20, 7, 15], nose: 'radial', paint: 'usnSea', ins: 'us', canopy: [-1, 9, 4.4], cowl: '#1a2236' }),
  p40: plane({ seed: 40, len: 44, fw: 7, span: 52, chord: 11, tip: 5, wingY: -3, sweep: 2, tail: [19, 6.5, 15], paint: 'olive', ins: 'us', canopy: [-1, 9, 4], accent: '#f2f2f2' }),
  f4u: plane({ seed: 4.4, len: 46, fw: 8, span: 56, chord: 12, tip: 5.5, wingY: -1, sweep: 2, tail: [20, 7, 16], nose: 'radial', paint: 'usnSea', ins: 'us', canopy: [3, 9, 4.2], cowl: '#1a2236' }),
  p80: plane({ seed: 80, len: 46, fw: 7.4, span: 50, chord: 10, tip: 5, wingY: -1, sweep: 2, tail: [18, 6, 16], nose: 'jet', jet: true, paint: 'baremetal', ins: 'us', canopy: [-8, 9, 4] }),
  sbd: plane({ seed: 9, len: 46, fw: 7.6, span: 60, chord: 12, tip: 5, wingY: -3, sweep: 2, tail: [21, 7, 16], nose: 'radial', paint: 'usn', ins: 'us', canopy: [1, 16, 4.2], cowl: '#1a2236' }),
  tbf: plane({ seed: 10, len: 50, fw: 9, span: 66, chord: 13, tip: 6, wingY: -3, sweep: 2, tail: [23, 8, 18], nose: 'radial', paint: 'usn', ins: 'us', canopy: [1, 18, 5], cowl: '#1a2236' }),
  b25_usn: plane({ seed: 25.5, len: 76, fw: 11, span: 106, chord: 17, tip: 9, wingY: -10, sweep: 1, tail: [36, 9, 30], nose: 'inline', engines: [-20, 20], paint: 'olive', ins: 'us', canopy: [-22, 10, 7], nacLen: 26 }),
  b24: plane({ seed: 24, len: 104, fw: 14, span: 176, chord: 18, tip: 7, wingY: -14, sweep: 1, tail: [52, 13, 40], nose: 'glass', engines: [-24, 24, -48, 48], paint: 'baremetal', ins: 'us', canopy: [-26, 10, 8], nacLen: 24 }),
  c47_usn: plane({ seed: 48, len: 76, fw: 12, span: 112, chord: 19, tip: 8, wingY: -10, sweep: 5, tail: [36, 10, 30], nose: 'inline', engines: [-21, 21], paint: 'olive', ins: 'us', canopy: [-30, 8, 7], nacLen: 22 }),

  // --- boss aircraft ---
  boss_flyingboat: plane({ seed: 801, len: 300, fw: 40, span: 440, chord: 56, tip: 24, wingY: -50, sweep: 4, tail: [130, 34, 112], nose: 'glass', engines: [-64, 64, -124, 124], paint: 'jpGreen', ins: 'jp', canopy: [-86, 34, 20], nacLen: 64, nacW: 26, propR: 26, tailW: 0.35 }),
  boss_amerika: plane({ seed: 802, len: 290, fw: 34, span: 460, chord: 60, tip: 22, wingY: -46, sweep: 14, tail: [120, 32, 108], nose: 'glass', engines: [-56, 56, -108, 108, -160, 160], paint: 'deGreen', ins: 'de', canopy: [-80, 28, 18], nacLen: 60, nacW: 22, propR: 22 }),
  boss_fortress: plane({ seed: 803, len: 280, fw: 36, span: 420, chord: 60, tip: 20, wingY: -42, sweep: 16, tail: [140, 38, 100], nose: 'glass', engines: [-62, 62, -120, 120], paint: 'olive', ins: 'us', canopy: [-76, 26, 20], nacLen: 64, nacW: 26, propR: 26, tailW: 0.3 }),
  boss_superfortress: plane({ seed: 804, len: 300, fw: 34, span: 440, chord: 54, tip: 20, wingY: -40, sweep: 10, tail: [134, 36, 110], nose: 'glass', engines: [-62, 62, -124, 124], paint: 'baremetal', ins: 'us', canopy: [0, 0, 0], nacLen: 66, nacW: 24, propR: 26 }),
  boss_colossus: plane({ seed: 805, len: 360, fw: 44, span: 560, chord: 70, tip: 26, wingY: -56, sweep: 18, tail: [160, 42, 136], nose: 'glass', engines: [-62, 62, -118, 118, -174, 174, -228, 228], paint: 'olive', ins: 'us', canopy: [-104, 30, 22], nacLen: 64, nacW: 24, propR: 24, stripes: false }),

  // --- ground ---
  tank_jp: tank({ army: 'jp', w: 24, h: 34 }),
  tank_de: tank({ army: 'de' }),
  tiger: tank({ army: 'de', w: 34, h: 44 }),
  tank_us: tank({ army: 'us' }),
  tturret_jp: tankTurret('jp', 0.85),
  tturret_de: tankTurret('de', 1),
  tturret_tiger: tankTurret('de', 1.25),
  tturret_us: tankTurret('us', 1),
  truck_jp: truck('jp'), truck_de: truck('de'), truck_us: truck('us'),
  aa_jp: aaSite('jp'), aa_de: aaSite('de'), aa_us: aaSite('us'),
  aagun_jp: aaGun('jp'), aagun_de: aaGun('de'), aagun_us: aaGun('us'),
  artillery_jp: artilleryBase('jp'), artillery_de: artilleryBase('de'), artillery_us: artilleryBase('us'),
  agun_jp: artilleryGun('jp'), agun_de: artilleryGun('de'), agun_us: artilleryGun('us'),
  bunker: bunker(),
  depot: depot(),
  loco: locomotive(), railcar_box: railcar('box'), railcar_tank: railcar('tank'), railcar_flat: railcar('flat'),

  // --- naval ---
  pt_jp: ptBoat('jp'), pt_de: ptBoat('de'), pt_us: ptBoat('us'),
  barge_jp: barge('jp'), barge_de: barge('de'), barge_us: barge('us'),
  sub_jp: submarine('jp'), sub_de: submarine('de'), sub_us: submarine('us'),
};

function destroyer(navy) {
  return ship({ navy, w: 30, h: 134, flagIns: true,
    blocks: [{ x: 0, y: -24, w: 14, h: 16, bridge: true }, { x: 0, y: 20, w: 10, h: 14 }],
    stacks: [{ x: 0, y: -4, r: 4.5 }, { x: 0, y: 8, r: 4.5 }],
    mounts: [{ x: 0, y: -44, t: 'm' }, { x: 0, y: 42, t: 'm' }, { x: 0, y: 30, t: 'aa' }] });
}
function cruiser(navy, scale = 1, name) {
  const s = scale;
  return ship({ navy, w: 42 * s, h: 196 * s, flagIns: true, name,
    blocks: [{ x: 0, y: -30 * s, w: 20 * s, h: 26 * s, bridge: true }, { x: 0, y: 26 * s, w: 16 * s, h: 22 * s }],
    stacks: [{ x: 0, y: -6 * s, r: 6 * s }, { x: 0, y: 8 * s, r: 5 * s }],
    mounts: [{ x: 0, y: -70 * s, t: 'l' }, { x: 0, y: -52 * s, t: 'l' }, { x: 0, y: 54 * s, t: 'l' }, { x: 0, y: 74 * s, t: 'l' },
      { x: -13 * s, y: -14 * s, t: 'aa' }, { x: 13 * s, y: -14 * s, t: 'aa' }, { x: -12 * s, y: 40 * s, t: 'aa' }, { x: 12 * s, y: 40 * s, t: 'aa' }] });
}
function cargo(navy) {
  return ship({ navy, w: 38, h: 152, bow: 0.16, stern: 0.1,
    blocks: [{ x: 0, y: 40, w: 26, h: 20, bridge: true, c: '#c9c3b2' }, { x: 0, y: -40, w: 20, h: 18, c: '#6b5a42' }, { x: 0, y: -8, w: 20, h: 18, c: '#6b5a42' }],
    stacks: [{ x: 0, y: 56, r: 5 }], mounts: [] });
}
function battleship(navy, scale, opts = {}) {
  const s = scale;
  return ship(Object.assign({ navy, w: 56 * s, h: 260 * s, flagIns: true,
    blocks: [{ x: 0, y: -22 * s, w: 24 * s, h: 40 * s, bridge: true }, { x: 0, y: 34 * s, w: 18 * s, h: 26 * s }],
    stacks: [{ x: 0, y: 6 * s, r: 8 * s }],
    mounts: [{ x: 0, y: -92 * s, t: 'l' }, { x: 0, y: -66 * s, t: 'l' }, { x: 0, y: 76 * s, t: 'l' },
      { x: -18 * s, y: -30 * s, t: 'm' }, { x: 18 * s, y: -30 * s, t: 'm' }, { x: -18 * s, y: 30 * s, t: 'm' }, { x: 18 * s, y: 30 * s, t: 'm' },
      { x: -20 * s, y: 0, t: 'aa' }, { x: 20 * s, y: 0, t: 'aa' }, { x: -18 * s, y: 56 * s, t: 'aa' }, { x: 18 * s, y: 56 * s, t: 'aa' }] }, opts));
}
function carrier(navy, scale = 1) {
  const s = scale;
  return ship({ navy, carrier: true, w: 84 * s, h: 380 * s, bow: 0.08, stern: 0.03, hullNo: navy === 'us' ? 17 : 0,
    blocks: [{ x: 32 * s, y: -20 * s, w: 12 * s, h: 64 * s, bridge: true }],
    stacks: [{ x: 32 * s, y: 4 * s, r: 6 * s }],
    mounts: [{ x: 32 * s, y: -66 * s, t: 'm' }, { x: 32 * s, y: 40 * s, t: 'm' }, { x: -36 * s, y: -120 * s, t: 'aa' }, { x: -36 * s, y: 120 * s, t: 'aa' }, { x: 36 * s, y: 130 * s, t: 'aa' }, { x: -36 * s, y: 0, t: 'aa' }] });
}

Object.assign(DEFS, {
  destroyer_jp: destroyer('jp'), destroyer_de: destroyer('de'), destroyer_us: destroyer('us'),
  cruiser_jp: cruiser('jp'), cruiser_de: cruiser('de'), cruiser_us: cruiser('us'),
  cargo_jp: cargo('jp'), cargo_de: cargo('de'), cargo_us: cargo('us'),
  // bosses
  boss_cruiser_jp: cruiser('jp', 1.6),
  boss_cruiser_us: cruiser('us', 1.6),
  boss_carrier_jp: carrier('jp', 1.1),
  boss_carrier_us: carrier('us', 1.1),
  boss_carrier_al: carrier('us', 1.1),
  boss_battleship_al: battleship('us', 1.7),
  boss_superbattleship: battleship('jp', 2.05),
  boss_superbattleship_us: battleship('us', 2.05),
  boss_railgun: railgun(),
  boss_flaktower: flaktower(),
  boss_landcruiser: landcruiser(),
});

for (const t of ['l', 'm', 's', 'aa']) for (const n of ['jp', 'de', 'us']) DEFS[`nt_${t}_${n}`] = navalTurret(t, n);
export { MOUNT_R };

/** Draw a propeller blur disc (call each frame; spin is a phase in radians). */
export function drawProp(x, px, py, r, spin) {
  x.save();
  x.translate(px, py);
  x.scale(1, 0.32);
  const g = x.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, 'rgba(40,40,40,0.35)'); g.addColorStop(0.8, 'rgba(60,60,60,0.18)'); g.addColorStop(1, 'rgba(200,200,200,0.12)');
  x.fillStyle = g;
  x.beginPath(); x.arc(0, 0, r, 0, TAU); x.fill();
  x.rotate(spin);
  x.strokeStyle = 'rgba(30,30,30,0.45)'; x.lineWidth = r * 0.16;
  x.beginPath(); x.moveTo(-r * 0.95, 0); x.lineTo(r * 0.95, 0); x.stroke();
  x.restore();
}
