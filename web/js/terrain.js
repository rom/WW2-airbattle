// Procedural scrolling terrain.
//
// The ground is a deterministic function of (x, gy): gy is the distance flown
// (it grows towards the top of the screen). A level gives a plan: a list of
// biome segments. For each biome a "land score" s(x, gy) says how far a point
// is inside land (s > 0) or water (s < 0); near segment borders the scores of
// the two biomes are blended, so coasts and rivers flow into each other.
//
// The ground is rendered in chunks of CHUNK world units. A chunk is built in
// two passes, spread over several frames so that scrolling never stutters:
//   1. a pixel pass at CELL units per pixel computes the land score, colours
//      it with the biome palette (water depth, sand, fields, forest, snow...),
//      adds hill shading, and is upscaled with smoothing;
//   2. a vector pass draws details at full resolution: roads and bridges,
//      railways, buildings with shadows, trees, palms, rocks, craters, waves.
// Details sit on a global grid hashed by cell, so things that cross a chunk
// border are drawn identically on both sides.

import { makeNoise, hash, rng, clamp, lerp, smooth, TAU } from './util.js';

export const CHUNK = 512;
const CELL = 2.5; // world units per pixel in the pixel pass

const PALETTES = {
  pacific: { deep: [14, 64, 116], mid: [24, 112, 160], shallow: [64, 190, 196], foam: [226, 246, 240], sand: [226, 207, 148] },
  europe: { deep: [30, 62, 84], mid: [44, 86, 104], shallow: [78, 126, 128], foam: [208, 222, 220], sand: [186, 172, 132] },
  river: { deep: [40, 82, 104], mid: [52, 100, 118], shallow: [86, 130, 128], foam: [190, 205, 200], sand: [160, 150, 112] },
  ice: { deep: [150, 178, 196], mid: [170, 196, 210], shallow: [196, 216, 226], foam: [236, 244, 248], sand: [210, 214, 216] },
};

/** Biome definitions: land score, land colour and detail density. */
const BIOMES = {
  deepsea: { water: 'sea', s: (n, x, y) => (n.fbm(x / 300, y / 300, 3) - 1.2) * 4, land: 'tropical', trees: 0 },
  ocean: { water: 'sea', s: (n, x, y) => (n.fbm(x / 300, y / 300, 4) - 0.74) * 5, land: 'tropical', trees: 0.5 },
  islands: { water: 'sea', s: (n, x, y) => (n.fbm(x / 230, y / 230, 5) - 0.54) * 4.5, land: 'tropical', trees: 0.9 },
  atoll: { water: 'sea', s: (n, x, y) => { const v = n.fbm(x / 200, y / 200, 4); return (0.08 - Math.abs(v - 0.55)) * 14 + (n(x / 30, y / 30) - 0.5) * 0.6; }, land: 'tropical', trees: 0.7 },
  jungle: { water: 'river', s: (n, x, y, t) => 1.6 + (n.fbm(x / 260, y / 260, 3) - 0.5) * 1.2 - river(t, x, y, 30), land: 'jungle', trees: 2.4 },
  coast: { water: 'sea', s: (n, x, y, t) => ((x - t.coastX(y)) / 140) * t.coastSide + (n.fbm(x / 120, y / 120, 4) - 0.5) * 1.4, land: null, trees: 1 },
  harbor: { water: 'sea', s: (n, x, y, t) => ((x - t.coastX(y) - 60) / 90) * t.coastSide + (n.fbm(x / 160, y / 160, 3) - 0.5) * 0.8, land: 'town', trees: 0.3, town: 1.5 },
  fields: { water: 'river', s: (n, x, y, t) => 1.8 + (n.fbm(x / 300, y / 300, 3) - 0.5) - river(t, x, y, 26), land: 'fields', trees: 0.5, town: 0.25, road: true, rail: 0.4 },
  forest: { water: 'river', s: (n, x, y, t) => (n.fbm(x / 240, y / 240, 4) - 0.3) * 4 - river(t, x, y, 22) * 0.5, land: 'forest', trees: 2.2, road: true, rail: 0.25 },
  town: { water: 'river', s: (n, x, y, t) => 1.6 - river(t, x, y, 34), land: 'town', trees: 0.35, town: 2.2, road: true, rail: 0.5 },
  desert: { water: 'sea', s: (n, x, y) => 2 + (n.fbm(x / 400, y / 400, 2) - 0.5), land: 'desert', trees: 0.12, town: 0.12, road: true, rail: 0.15 },
  snow: { water: 'ice', s: (n, x, y, t) => 1.6 + (n.fbm(x / 260, y / 260, 3) - 0.5) - river(t, x, y, 22), land: 'snow', trees: 1.2, town: 0.2, road: true, rail: 0.35 },
  mountains: { water: 'river', s: (n, x, y, t) => 1.8 + n.fbm(x / 200, y / 200, 5) * 2 - river(t, x, y, 18) * 1.4, land: 'mountains', trees: 0.8, road: true },
  battlefield: { water: 'river', s: (n, x, y, t) => 1.5 + (n.fbm(x / 280, y / 280, 3) - 0.5) - river(t, x, y, 24), land: 'battlefield', trees: 0.25, town: 0.4, road: true, rail: 0.3 },
};
export const BIOME_IDS = Object.keys(BIOMES);

const n2town = (x, y) => (Math.sin(x * 0.05) * Math.sin(y * 0.043) > 0.6 ? 1 : 0);

function river(t, x, y, w) {
  if (!t.hasRiver) return 0;
  const d = Math.abs(x - t.riverX(y));
  return d < w * 2.2 ? 2.6 * Math.max(0, 1 - d / (w * 1.6)) : 0;
}

/** Land colour for palette id, given land score s and noise values. */
function landColour(pal, s, nA, nB, x, y, t, out) {
  let r, g, b;
  switch (pal) {
    case 'tropical': {
      // beach, blended softly into the vegetation
      const k = clamp((s - 0.22) * 1.4, 0, 1), v = clamp((s - 0.18) / 0.07, 0, 1);
      r = lerp(230, lerp(110, 46, k) + nA * 20, v); g = lerp(212, lerp(150, 104, k) + nA * 24, v); b = lerp(156, lerp(70, 44, k), v);
      break;
    }
    case 'jungle': { const k = nA; r = 34 + k * 30; g = 82 + k * 42 + nB * 14; b = 34 + k * 14; break; }
    case 'fields': {
      // patchwork with hedges
      const wx = x + (nB - 0.5) * 60, wy = y + (nA - 0.5) * 60;
      const cx = Math.floor(wx / 92), cy = Math.floor(wy / 74);
      const fx = wx / 92 - cx, fy = wy / 74 - cy;
      if (fx < 0.035 || fy < 0.045) { r = 54; g = 74; b = 36; break; }
      const hcell = hash(cx, cy, t.seed) % 7;
      const F = [[120, 150, 64], [154, 160, 80], [196, 178, 102], [104, 132, 58], [138, 118, 74], [170, 168, 92], [92, 124, 64]][hcell];
      const stripe = (hcell % 3 === 0) ? Math.sin((hcell & 1 ? wx : wy) * 0.6) * 6 : 0;
      r = F[0] + (nA - 0.5) * 22 + stripe; g = F[1] + (nA - 0.5) * 22 + stripe; b = F[2] + (nA - 0.5) * 14;
      break;
    }
    case 'forest': { r = 38 + nA * 26; g = 66 + nA * 30 + nB * 10; b = 36 + nA * 10; break; }
    case 'town': { const k = n2town(x, y); r = 112 + nA * 26 + k * 20; g = 124 + nA * 22 + k * 10; b = 92 + nA * 12; break; }
    case 'desert': { const k = Math.sin(x * 0.03 + nB * 6 + y * 0.012) * 0.5 + 0.5; r = 214 + nA * 18 - k * 18; g = 186 + nA * 14 - k * 18; b = 128 + nA * 8 - k * 12; break; }
    case 'snow': { const k = nA; r = 222 + k * 24; g = 230 + k * 20; b = 238 + k * 14; break; }
    case 'mountains': {
      const h = s;
      if (h > 3.1) { r = 236; g = 240; b = 244; }
      else if (h > 2.4) { const k = (h - 2.4) / 0.7; r = lerp(116, 200, k * k) + nA * 18; g = lerp(110, 202, k * k) + nA * 18; b = lerp(98, 208, k * k) + nA * 14; }
      else { r = 82 + nA * 30; g = 98 + nA * 30; b = 58 + nA * 12; }
      break;
    }
    case 'battlefield': { r = 110 + nA * 30 + nB * 10; g = 98 + nA * 24; b = 70 + nA * 12; break; }
    default: { r = 100; g = 130; b = 70; }
  }
  out[0] = r; out[1] = g; out[2] = b;
}

export class Terrain {
  /**
   * plan: { seed, theatre: 'pacific'|'europe', segments: [{ to: gy, biome }] }
   * W: world width.
   */
  constructor(plan, W) {
    this.plan = plan;
    this.W = W;
    this.seed = plan.seed >>> 0;
    this.noise = makeNoise(this.seed);
    this.noise2 = makeNoise(this.seed ^ 0x5bd1e995);
    this.theatre = plan.theatre;
    const r = rng(this.seed);
    this.coastSide = r.chance(0.5) ? 1 : -1;
    this.riverPhase = r.range(0, 100);
    this.roadPhase = r.range(0, 100);
    this.hasRiver = true;
    this.chunks = new Map();
    this.queue = [];
    this.q = 2;
  }

  /** Resolution of chunk canvases (pixels per world unit). */
  setQuality(q) {
    if (Math.abs(q - this.q) > 0.01) { this.q = q; this.chunks.clear(); this.queue = []; }
  }

  coastX(y) { return this.W * 0.5 + Math.sin(y / 900 + this.riverPhase) * 130 + Math.sin(y / 340) * 40; }
  riverX(y) { return this.W * 0.5 + Math.sin(y / 700 + this.riverPhase) * 170 + Math.sin(y / 260 + 1.3) * 50; }
  roadX(y) { return this.W * 0.5 + Math.sin(y / 1100 + this.roadPhase) * 190 + Math.sin(y / 420 + 2.1) * 45; }

  /** Biome segment index and blend for gy: returns [biomeA, biomeB, t]. */
  biomesAt(gy) {
    const S = this.plan.segments;
    let i = 0;
    while (i < S.length - 1 && gy > S[i].to) i++;
    const cur = S[i].biome;
    const BL = 420;
    if (i < S.length - 1 && gy > S[i].to - BL) {
      const t = (gy - (S[i].to - BL)) / (BL * 2);
      return [cur, S[i + 1].biome, clamp(t, 0, 1)];
    }
    if (i > 0 && gy < S[i - 1].to + BL) {
      const t = 0.5 + (gy - S[i - 1].to) / (BL * 2);
      return [S[i - 1].biome, cur, clamp(t, 0, 1)];
    }
    return [cur, cur, 0];
  }
  biomeAt(gy) { const [a, b, t] = this.biomesAt(gy); return t < 0.5 ? a : b; }

  /** Land score at (x, gy): > 0 land, < 0 water. */
  score(x, gy) {
    const [a, b, t] = this.biomesAt(gy);
    const sa = BIOMES[a].s(this.noise, x, gy, this);
    if (t <= 0 || a === b) return sa;
    const sb = BIOMES[b].s(this.noise, x, gy, this);
    return lerp(sa, sb, t);
  }
  isWater(x, gy) { return this.score(x, gy) < 0; }
  /** Does the biome at gy have a road? */
  hasRoad(gy) { return !!BIOMES[this.biomeAt(gy)].road; }
  /** Railway crossing (horizontal) positions between gy0 and gy1. */
  rails(gy0, gy1) {
    const out = [];
    for (let k = Math.floor(gy0 / CHUNK); k <= Math.floor(gy1 / CHUNK); k++) {
      const y = k * CHUNK + CHUNK * 0.5;
      if (y < gy0 || y > gy1) continue;
      const B = BIOMES[this.biomeAt(y)];
      if (B.rail && (hash(k, this.seed, 'rail') % 1000) / 1000 < B.rail) out.push(y);
    }
    return out;
  }

  /** Make sure the chunks covering [scroll, scroll + viewH + ahead] exist; spends about budgetMs building. */
  /** Land palette of a biome: sea biomes in Europe get green islands, not tropical ones. */
  landOf(B) {
    if (B.land === 'tropical' && this.theatre !== 'pacific') return 'fields';
    return B.land || (this.theatre === 'pacific' ? 'tropical' : 'fields');
  }

  update(scroll, viewH, budgetMs = 4) {
    const k0 = Math.floor(scroll / CHUNK), k1 = Math.floor((scroll + viewH + CHUNK * 0.75) / CHUNK);
    for (let k = k0; k <= k1; k++) {
      if (!this.chunks.has(k)) { const c = { k, ready: false, phase: 0, row: 0, canvas: null }; this.chunks.set(k, c); this.queue.push(c); }
    }
    for (const k of this.chunks.keys()) if (k < k0 - 1) this.chunks.delete(k);
    this.queue = this.queue.filter((c) => this.chunks.get(c.k) === c);
    this.queue.sort((a, b) => a.k - b.k);
    const start = performance.now();
    while (this.queue.length) {
      const c = this.queue[0];
      const urgent = c.k * CHUNK < scroll + viewH;
      this.build(c, urgent ? Infinity : 16);
      if (c.ready) this.queue.shift();
      if (!urgent && performance.now() - start > budgetMs) break;
    }
  }

  /** Build all chunks needed for a view at once (loading screens). */
  prepare(scroll, viewH) {
    this.update(scroll, viewH, 1e9);
  }

  /**
   * Advance the build of chunk c by up to maxRows rows. Phase 0 computes the
   * land score, phase 1 colours and shades, phase 2 upscales and draws details.
   */
  build(c, maxRows) {
    const W = this.W;
    const pw = Math.ceil(W / CELL) + 2, ph = Math.ceil(CHUNK / CELL) + 2;
    if (!c.img) {
      c.small = makeCanvas(pw, ph);
      c.sctx = c.small.getContext('2d');
      c.img = c.sctx.createImageData(pw, ph);
      c.sbuf = new Float32Array(pw * ph);
    }
    const data = c.img.data, sbuf = c.sbuf;
    const n = this.noise, n2 = this.noise2;
    const out = [0, 0, 0];
    const gyTop = (c.k + 1) * CHUNK;
    let rows = 0;
    while (c.phase === 0 && rows < maxRows) {
      const j = c.row;
      const gy = gyTop - (j - 1) * CELL;
      const [ba, bb, bt] = this.biomesAt(gy);
      const BA = BIOMES[ba], BB = BIOMES[bb];
      for (let i = 0; i < pw; i++) {
        const x = (i - 1) * CELL;
        let s = BA.s(n, x, gy, this);
        if (bt > 0 && ba !== bb) s = lerp(s, BB.s(n, x, gy, this), bt);
        sbuf[j * pw + i] = s;
      }
      rows++;
      if (++c.row >= ph) { c.phase = 1; c.row = 0; }
    }
    while (c.phase === 1 && rows < maxRows) {
      const j = c.row;
      const gy = gyTop - (j - 1) * CELL;
      const [ba, bb, bt] = this.biomesAt(gy);
      for (let i = 0; i < pw; i++) {
        const x = (i - 1) * CELL;
        const s = sbuf[j * pw + i];
        const nA = n2.fbm(x / 70, gy / 70, 3), nB = n(x / 25, gy / 25);
        const sl = sbuf[j * pw + Math.max(0, i - 1)], sr = sbuf[j * pw + Math.min(pw - 1, i + 1)];
        const su = sbuf[Math.max(0, j - 1) * pw + i], sd = sbuf[Math.min(ph - 1, j + 1) * pw + i];
        const shadeV = ((sl - sr) + (su - sd));
        let w = 0;
        if (ba !== bb) w = clamp((bt - 0.5) * 3 + (n2(x / 40, gy / 40) - 0.5) * 1.2 + 0.5, 0, 1);
        this.colour(BIOMES[w < 1 ? ba : bb], s, x, gy, nA, nB, shadeV, out);
        let r = out[0], g = out[1], b = out[2];
        if (w > 0 && w < 1) {
          this.colour(BIOMES[bb], s, x, gy, nA, nB, shadeV, out);
          r = lerp(r, out[0], w); g = lerp(g, out[1], w); b = lerp(b, out[2], w);
        }
        const o = (j * pw + i) * 4;
        data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
      }
      rows++;
      if (++c.row >= ph) { c.phase = 2; }
    }
    if (c.phase !== 2 || rows >= maxRows) return;
    c.sctx.putImageData(c.img, 0, 0);
    // full resolution canvas
    const q = this.q;
    const cw = Math.ceil(W * q), ch = Math.ceil(CHUNK * q);
    c.canvas = makeCanvas(cw, ch + 2);
    const x = c.canvas.getContext('2d');
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(c.small, 1, 1, pw - 2, ph - 2, 0, 0, cw, ch + 2);
    x.setTransform(q, 0, 0, q, 0, 0);
    this.details(x, c.k);
    c.img = null; c.sbuf = null; c.small = null; c.sctx = null;
    c.ready = true;
  }

  /**
   * Colour of one ground pixel of biome with land score s into out. Pixels
   * on the shore line mix the land and water colours by coverage, so the
   * upscaled coast is smooth instead of stair-stepped.
   */
  colour(biome, s, x, gy, nA, nB, shadeV, out) {
    const e = clamp(Math.abs(shadeV) * 0.6, 0.004, 0.4); // ~ score change across one pixel
    if (Math.abs(s) >= e) { this.colourRaw(biome, s, x, gy, nA, nB, shadeV, out); return; }
    const land = 0.5 + s / (2 * e);
    this.colourRaw(biome, 0.0001, x, gy, nA, nB, shadeV, out);
    const r = out[0], g = out[1], b = out[2];
    this.colourRaw(biome, -0.0001, x, gy, nA, nB, shadeV, out);
    out[0] = lerp(out[0], r, land); out[1] = lerp(out[1], g, land); out[2] = lerp(out[2], b, land);
  }

  colourRaw(biome, s, x, gy, nA, nB, shadeV, out) {
    let r, g, b;
    if (s < 0) {
      const pal = PALETTES[biome.water === 'sea' ? this.theatre : biome.water];
      const d = clamp(-s, 0, 2.2);
      const k = biome.water !== 'sea' ? clamp(d / 1.2, 0, 1) : d / 2.2;
      const A = k < 0.12 ? pal.shallow : pal.mid, B = k < 0.12 ? pal.mid : pal.deep;
      const kk = k < 0.12 ? k / 0.12 : (k - 0.12) / 0.88;
      r = lerp(A[0], B[0], kk); g = lerp(A[1], B[1], kk); b = lerp(A[2], B[2], kk);
      const w = (nB - 0.5) * 16; r += w * 0.4; g += w * 0.7; b += w;
      if (d < 0.16) { const f = smooth(d / 0.16) * 0.35 + 0.65 * (d / 0.16); r = lerp(pal.foam[0], r, f); g = lerp(pal.foam[1], g, f); b = lerp(pal.foam[2], b, f); }
    } else {
      const pal = this.landOf(biome);
      landColour(pal, s, nA, nB, x, gy, this, out);
      r = out[0]; g = out[1]; b = out[2];
      if (s < 0.1 && biome.water === 'sea' && pal !== 'tropical') { const k = s / 0.1; const P = PALETTES[this.theatre].sand; r = lerp(P[0], r, k); g = lerp(P[1], g, k); b = lerp(P[2], b, k); }
      // hill shading from the score gradient (light from the top left)
      const sh = clamp(shadeV * (pal === 'mountains' ? 70 : 26), -40, 40);
      r += sh; g += sh; b += sh * 0.9;
    }
    out[0] = r; out[1] = g; out[2] = b;
  }

  /** Vector detail pass for chunk k, in chunk-local coordinates (y down). */
  details(x, k) {
    const W = this.W;
    const gyTop = (k + 1) * CHUNK, gyBot = k * CHUNK;
    const toY = (gy) => gyTop - gy;
    const M = 40; // margin so objects crossing the border are drawn on both sides

    // --- waves on open sea (short light strokes)
    x.save();
    x.lineWidth = 1;
    const wr = rng(hash(k, this.seed, 'w'));
    for (let i = 0; i < 160; i++) {
      const wx = wr() * W, gy = gyBot + wr() * CHUNK;
      const s = this.score(wx, gy);
      if (s > -0.25) continue;
      const B = BIOMES[this.biomeAt(gy)];
      x.strokeStyle = B.water === 'ice' ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.12)';
      const y = toY(gy), L = 6 + wr() * 12;
      x.beginPath(); x.moveTo(wx - L / 2, y); x.quadraticCurveTo(wx, y - 2, wx + L / 2, y); x.stroke();
    }
    x.restore();

    // --- rivers get a soft bank line, ice gets cracks
    // --- railways (horizontal)
    for (const gy of this.rails(gyBot - M, gyTop + M)) this.drawRail(x, toY(gy));

    // --- roads
    this.drawRoad(x, gyBot - M, gyTop + M, toY);

    // --- grid of details: trees, buildings, rocks, craters
    const G = 26;
    const gx0 = 0, gx1 = Math.ceil(W / G);
    const gy0 = Math.floor((gyBot - M) / G), gy1 = Math.ceil((gyTop + M) / G);
    const items = [];
    for (let cy = gy0; cy <= gy1; cy++) {
      for (let cx = gx0; cx <= gx1; cx++) {
        const h = hash(cx, cy, this.seed);
        const r1 = (h & 0xffff) / 65536, r2 = ((h >>> 16) & 0xffff) / 65536;
        const px = (cx + r1) * G, gy = (cy + r2) * G;
        const s = this.score(px, gy);
        if (s < 0.12) continue;
        const B = BIOMES[this.biomeAt(gy)];
        const pal = this.landOf(B);
        const roadD = B.road ? Math.abs(px - this.roadX(gy)) : 999;
        if (roadD < 12) continue;
        const r3 = ((h * 2654435761) >>> 0) / 4294967296;
        const townP = (B.town || 0) * (roadD < 150 ? 1 : roadD < 260 ? 0.3 : 0.05);
        if (r3 < townP * 0.22) { items.push({ t: 'house', x: px, y: toY(gy), h, pal, roadD }); continue; }
        const treeP = (B.trees || 0) * 0.3 * (pal === 'fields' ? (this.noise2(px / 120, gy / 120) > 0.6 ? 3 : 0.4) : 1);
        if (r3 < treeP) {
          const n = pal === 'forest' || pal === 'jungle' ? 3 : 1 + (h % 2);
          for (let i = 0; i < n; i++) {
            const hh = hash(h, i);
            items.push({ t: pal === 'tropical' && s < 0.9 ? 'palm' : pal === 'snow' || pal === 'mountains' || pal === 'forest' ? 'pine' : 'tree', x: px + ((hh & 255) / 255 - 0.5) * G, y: toY(gy) + (((hh >> 8) & 255) / 255 - 0.5) * G, h: hh, pal, s });
          }
        } else if (pal === 'battlefield' && r3 < 0.45) items.push({ t: 'crater', x: px, y: toY(gy), h });
        else if ((pal === 'desert' || pal === 'mountains') && r3 > 0.93) items.push({ t: 'rock', x: px, y: toY(gy), h, pal });
      }
    }
    // shadows first, then objects, sorted top to bottom
    items.sort((a, b) => a.y - b.y);
    for (const it of items) if (it.t !== 'crater') this.shadow(x, it);
    for (const it of items) this.item(x, it);
  }

  drawRail(x, y) {
    const W = this.W;
    x.fillStyle = 'rgba(70,62,52,0.9)'; x.fillRect(0, y - 9, W, 18);
    x.fillStyle = '#3a2f26';
    for (let X = 0; X < W; X += 5) x.fillRect(X, y - 7, 2.2, 14);
    x.fillStyle = '#b9bcc0';
    x.fillRect(0, y - 4.5, W, 1.3); x.fillRect(0, y + 3.2, W, 1.3);
  }

  drawRoad(x, g0, g1, toY) {
    const pts = [];
    for (let gy = g0; gy <= g1; gy += 8) if (this.hasRoad(gy)) pts.push([this.roadX(gy), toY(gy), gy]); else pts.push(null);
    const segs = [];
    let cur = [];
    for (const p of pts) { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } }
    if (cur.length) segs.push(cur);
    for (const seg of segs) {
      if (seg.length < 2) continue;
      const B = BIOMES[this.biomeAt(seg[0][2])];
      const dirt = B.land === 'desert' || B.land === 'battlefield';
      const line = (w, col) => { x.strokeStyle = col; x.lineWidth = w; x.beginPath(); seg.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py))); x.stroke(); };
      line(15, 'rgba(0,0,0,0.18)');
      line(12, dirt ? '#a08a62' : '#6b6a66');
      if (!dirt) { line(10, '#7c7b76'); x.setLineDash([7, 9]); line(0.8, 'rgba(240,235,210,0.7)'); x.setLineDash([]); }
      // bridges over water
      for (let i = 0; i < seg.length - 1; i++) {
        const [px, py, gy] = seg[i];
        if (this.isWater(px, gy)) {
          const [qx, qy] = seg[i + 1];
          x.save(); x.translate(px, py); x.rotate(Math.atan2(qy - py, qx - px));
          const L = Math.hypot(qx - px, qy - py) + 1;
          x.fillStyle = 'rgba(0,0,0,0.3)'; x.fillRect(0, -7 + 4, L, 16);
          x.fillStyle = '#8a8378'; x.fillRect(0, -8, L, 16);
          x.fillStyle = '#5b554c'; x.fillRect(0, -8, L, 2); x.fillRect(0, 6, L, 2);
          x.restore();
        }
      }
    }
  }

  shadow(x, it) {
    x.fillStyle = 'rgba(0,0,0,0.22)';
    if (it.t === 'house') return;
    if (it.t === 'tree' || it.t === 'pine' || it.t === 'palm') {
      const r = it.t === 'palm' ? 7 : 5 + (it.h % 4);
      x.beginPath(); x.ellipse(it.x + 3, it.y + 3, r, r * 0.8, 0, 0, TAU); x.fill();
    } else if (it.t === 'rock') {
      x.beginPath(); x.ellipse(it.x + 3, it.y + 3, 6, 4, 0, 0, TAU); x.fill();
    }
  }

  item(x, it) {
    const h = it.h;
    switch (it.t) {
      case 'tree': {
        const r = 4.5 + (h % 4);
        const g = x.createRadialGradient(it.x - r * 0.35, it.y - r * 0.35, 0.5, it.x, it.y, r);
        const base = it.pal === 'jungle' ? ['#5aa04a', '#1d4a22'] : it.pal === 'tropical' ? ['#6fb24e', '#245a26'] : ['#6c9a46', '#29451f'];
        g.addColorStop(0, base[0]); g.addColorStop(1, base[1]);
        x.fillStyle = g; x.beginPath(); x.arc(it.x, it.y, r, 0, TAU); x.fill();
        break;
      }
      case 'pine': {
        const r = 4 + (h % 3);
        const snow = it.pal === 'snow' || (it.pal === 'mountains' && it.s > 2.6);
        const g = x.createRadialGradient(it.x - 1, it.y - 1, 0.3, it.x, it.y, r);
        g.addColorStop(0, snow ? '#e6eef2' : '#4f7a44'); g.addColorStop(0.5, snow ? '#7d9a86' : '#28482a'); g.addColorStop(1, '#16291a');
        x.fillStyle = g;
        x.beginPath();
        for (let i = 0; i < 8; i++) { const a = (i / 8) * TAU, rr = i % 2 ? r * 0.55 : r; x.lineTo(it.x + Math.cos(a) * rr, it.y + Math.sin(a) * rr); }
        x.closePath(); x.fill();
        break;
      }
      case 'palm': {
        x.strokeStyle = '#2e6b2a'; x.lineWidth = 2;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * TAU + (h % 7) * 0.3;
          x.beginPath(); x.moveTo(it.x, it.y);
          x.quadraticCurveTo(it.x + Math.cos(a + 0.4) * 5, it.y + Math.sin(a + 0.4) * 5, it.x + Math.cos(a) * 8, it.y + Math.sin(a) * 8);
          x.stroke();
        }
        x.fillStyle = '#6a4a2a'; x.beginPath(); x.arc(it.x, it.y, 1.6, 0, TAU); x.fill();
        break;
      }
      case 'house': {
        const w = 10 + (h % 14), d = 8 + ((h >> 4) % 10);
        const pacific = this.theatre === 'pacific';
        const roofs = pacific ? ['#7b6a48', '#8d7a52', '#5f5a4a'] : it.pal === 'snow' ? ['#e9eef0', '#d8e0e4'] : it.pal === 'desert' ? ['#d8c49a', '#c9b289'] : ['#a4523a', '#8e4a36', '#6f6a66', '#b06a44'];
        const roof = roofs[(h >> 8) % roofs.length];
        const rot = it.roadD < 150 ? 0 : ((h >> 12) % 4) * 0.2;
        x.save(); x.translate(it.x, it.y); x.rotate(rot);
        x.fillStyle = 'rgba(0,0,0,0.25)'; x.fillRect(-w / 2 + 2.5, -d / 2 + 3, w, d);
        x.fillStyle = roof; x.fillRect(-w / 2, -d / 2, w, d);
        const g = x.createLinearGradient(0, -d / 2, 0, d / 2);
        g.addColorStop(0, 'rgba(255,255,255,0.25)'); g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(0.51, 'rgba(0,0,0,0.15)'); g.addColorStop(1, 'rgba(0,0,0,0.25)');
        x.fillStyle = g; x.fillRect(-w / 2, -d / 2, w, d);
        x.strokeStyle = 'rgba(0,0,0,0.35)'; x.lineWidth = 0.6; x.strokeRect(-w / 2, -d / 2, w, d);
        x.beginPath(); x.moveTo(-w / 2, 0); x.lineTo(w / 2, 0); x.stroke();
        x.restore();
        break;
      }
      case 'crater': {
        const r = 4 + (h % 7);
        const g = x.createRadialGradient(it.x + 1, it.y + 1, 0.5, it.x, it.y, r);
        g.addColorStop(0, '#2e271d'); g.addColorStop(0.7, '#5a4c38'); g.addColorStop(1, 'rgba(160,140,100,0)');
        x.fillStyle = g; x.beginPath(); x.arc(it.x, it.y, r, 0, TAU); x.fill();
        break;
      }
      case 'rock': {
        x.fillStyle = it.pal === 'desert' ? '#9c8360' : '#77746e';
        x.beginPath(); x.ellipse(it.x, it.y, 5 + (h % 3), 3.5, (h % 10) * 0.3, 0, TAU); x.fill();
        x.fillStyle = 'rgba(255,255,255,0.2)'; x.beginPath(); x.ellipse(it.x - 1, it.y - 1, 2.5, 1.5, 0, 0, TAU); x.fill();
        break;
      }
    }
  }

  /** Draw the visible ground. ctx is in world units with y=0 at the top of the view. */
  draw(ctx, scroll, viewH) {
    const top = scroll + viewH;
    for (let k = Math.floor(scroll / CHUNK); k <= Math.floor(top / CHUNK); k++) {
      const c = this.chunks.get(k);
      const y = top - (k + 1) * CHUNK; // screen y of the chunk's top edge
      if (c && c.ready) ctx.drawImage(c.canvas, 0, y, this.W, CHUNK + 2 / this.q);
      else { ctx.fillStyle = this.theatre === 'pacific' ? '#1a6a9a' : '#4a6a3a'; ctx.fillRect(0, y, this.W, CHUNK + 1); }
    }
  }
}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}
