// Drawing a running game onto the screen canvas: layout (a fixed-width
// playfield that fits any aspect ratio, with side panels on wide screens),
// terrain, units, shadows, clouds, effects, weather, time-of-day lighting
// and the HUD.

import * as Sprites from './sprites.js';
import { TEX, initTextures } from './fx.js';
import { POWERUPS, DIFFICULTIES, RANKS, rankFor } from './data.js';
import { TAU, clamp, fmt, rng, lerp, dec } from './util.js';
import { opName } from './levels.js';
import { t as tr } from './i18n.js';

export const WORLD_W = 600;
export const FONT_D = '"Black Ops One", Impact, "Arial Black", sans-serif';
export const FONT_T = 'Oswald, "Arial Narrow", Arial, sans-serif';

let cloudTex = null;
function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
function buildClouds() {
  cloudTex = [];
  for (let k = 0; k < 6; k++) {
    const S = 256;
    const c = makeCanvas(S, S);
    const x = c.getContext('2d');
    const r = rng(1000 + k * 77);
    const blobs = [];
    for (let i = 0; i < 16; i++) {
      const a = r() * TAU, d = r() * S * 0.26;
      blobs.push([S / 2 + Math.cos(a) * d * 1.3, S / 2 + Math.sin(a) * d * 0.8, S * (0.1 + r() * 0.12)]);
    }
    // shaded underside, then lit tops
    for (const [cx, cy, rr] of blobs) {
      const g = x.createRadialGradient(cx + rr * 0.25, cy + rr * 0.3, 0, cx, cy, rr * 1.1);
      g.addColorStop(0, 'rgba(170,178,192,0.9)'); g.addColorStop(0.7, 'rgba(160,168,182,0.5)'); g.addColorStop(1, 'rgba(160,168,182,0)');
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, rr * 1.1, 0, TAU); x.fill();
    }
    for (const [cx, cy, rr] of blobs) {
      const g = x.createRadialGradient(cx - rr * 0.35, cy - rr * 0.35, 0, cx - rr * 0.1, cy - rr * 0.1, rr);
      g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(0.6, 'rgba(246,248,252,0.55)'); g.addColorStop(1, 'rgba(240,244,250,0)');
      x.fillStyle = g; x.beginPath(); x.arc(cx - rr * 0.1, cy - rr * 0.1, rr, 0, TAU); x.fill();
    }
    cloudTex.push(c);
  }
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.W = WORLD_W;
    this.H = 900;
    this.clouds = [];
    this.rain = [];
    initTextures();
    buildClouds();
  }

  /** Compute the layout for the current window. Returns the playfield height. */
  resize() {
    const cw = window.innerWidth, ch = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = this.W;
    const H = clamp(Math.round(W * ch / cw), 800, 1300);
    const scale = Math.min(cw / W, ch / H);
    this.H = H;
    this.scale = scale; // CSS pixels per world unit
    this.cssW = cw; this.cssH = ch;
    this.dpr = dpr;
    // cap the backing store on huge screens: 4K TVs render at native height
    let px = dpr;
    const maxPix = 3840 * 2160 * 1.05;
    if (cw * ch * px * px > maxPix) px = Math.sqrt(maxPix / (cw * ch));
    this.px = px;
    this.canvas.width = Math.round(cw * px);
    this.canvas.height = Math.round(ch * px);
    this.canvas.style.width = cw + 'px';
    this.canvas.style.height = ch + 'px';
    this.ox = (cw - W * scale) / 2; // playfield offset in CSS px
    this.oy = (ch - H * scale) / 2;
    this.sideW = this.ox; // room for side panels
    this.panels = this.ox >= 210;
    this.q = clamp(scale * px, 1, 4); // sprite resolution
    Sprites.setQuality(this.q);
    return H;
  }

  /** Convert a client (CSS px) position to world units. */
  toWorld(cx, cy) { return [(cx - this.ox) / this.scale, (cy - this.oy) / this.scale]; }

  /** Clouds and rain for a level. */
  setupWeather(level) {
    const r = rng(level.seed ^ 0xc10d);
    this.clouds = [];
    const n = Math.round(4 + level.clouds * 10);
    for (let i = 0; i < n; i++) {
      this.clouds.push({ x: r.range(-120, this.W + 120), y: r.range(0, 2400), s: r.range(0.9, 2.1), alt: r.chance(0.45) ? 1 : 0, tex: r.int(0, 5), flip: r.chance(0.5) });
    }
    this.rain = [];
    if (level.weather === 'rain' || level.weather === 'storm' || level.weather === 'snow') {
      for (let i = 0; i < 160; i++) this.rain.push({ x: r() * this.W, y: r() * 1300, v: r.range(0.7, 1.3), s: r.range(0.5, 1) });
    }
    this.level = level;
  }

  // ------------------------------------------------------------------ frame

  /**
   * Draw a frame. g: Game (or null for an empty backdrop). o: { settings,
   * hiScore, run, paused, hud: bool }
   */
  draw(g, o = {}) {
    const ctx = this.ctx, px = this.px;
    ctx.setTransform(px, 0, 0, px, 0, 0);
    ctx.fillStyle = '#05070b';
    ctx.fillRect(0, 0, this.cssW, this.cssH);
    if (!g) return;
    const S = this.scale;
    ctx.save();
    ctx.translate(this.ox, this.oy);
    ctx.scale(S, S);
    ctx.beginPath(); ctx.rect(0, 0, this.W, this.H); ctx.clip();
    const shake = (o.settings && o.settings.screenShake === false) ? 0 : g.shake;
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    this.scene(ctx, g, o);
    ctx.restore();
    if (o.hud !== false) {
      if (this.panels) this.sidePanels(ctx, g, o);
      ctx.save();
      ctx.translate(this.ox, this.oy);
      ctx.scale(S, S);
      this.hud(ctx, g, o);
      ctx.restore();
    }
  }

  scene(ctx, g, o) {
    const W = this.W, H = this.H, L = g.L;
    const t = g.time;
    // ground
    g.terrain.draw(ctx, g.scroll, H);
    // cloud shadows on the ground
    this.cloudLayer(ctx, g, -1);
    g.fx.drawDecals(ctx);

    // ground and naval units
    for (const u of g.units) if (u.kind !== 'air' && u.y > -200 && u.y < H + 200) this.groundUnit(ctx, u, g);
    if (g.boss && g.boss.def.kind !== 'air') this.bossDraw(ctx, g);
    g.fx.draw(ctx, 0);

    // flak warnings
    for (const f of g.flaks) {
      const k = f.t / f.dur;
      ctx.strokeStyle = `rgba(255,80,60,${0.25 + k * 0.5})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1.4 - k * 0.4), 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(f.x - 6, f.y); ctx.lineTo(f.x + 6, f.y); ctx.moveTo(f.x, f.y - 6); ctx.lineTo(f.x, f.y + 6); ctx.stroke();
    }
    // bombs: target reticle and the falling bomb
    for (const b of g.bombs) {
      const k = b.t / b.dur;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(b.tx, b.ty, 10 + (1 - k) * 12, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath(); ctx.ellipse(lerp(b.sx + 20, b.tx, k), lerp(b.sy + 32, b.ty, k), 3, 5, 0, 0, TAU); ctx.fill();
      ctx.save(); ctx.translate(b.x, b.y); ctx.scale(1 - k * 0.5, 1 - k * 0.5);
      ctx.fillStyle = '#3a3d35'; ctx.beginPath(); ctx.ellipse(0, 0, 3.2, 7, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#25271f'; ctx.fillRect(-3.5, 5, 7, 3);
      ctx.restore();
    }
    // reticle where bombs would land when ground targets are near
    if (g.player.alive && g.phase !== 'clear' && !g.demo) {
      const P = g.player;
      ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(P.x, P.y - 170, 12, 0, TAU); ctx.stroke();
    }

    // low clouds (under the aircraft)
    this.cloudLayer(ctx, g, 0);

    // aircraft shadows
    ctx.globalAlpha = 0.28;
    for (const u of g.units) if (u.kind === 'air' && u.x > -200) this.spr(ctx, u.sprite, u.x + 26, u.y + 44, u.a + Math.PI / 2, 0.62 * (u.fall || 1), 's');
    if (g.boss && g.boss.def.kind === 'air') this.spr(ctx, g.boss.sprite, g.boss.x + 40, g.boss.y + 70, 0, 0.7, 's');
    if (g.player.alive) this.spr(ctx, g.plane.sprite, g.player.x + 30, g.player.y + 50, 0, 0.62 * (1 + rollLift(g.player) * 0.2), 's');
    ctx.globalAlpha = 1;

    // aircraft: big ones first
    const air = g.units.filter((u) => u.kind === 'air' && u.x > -200);
    air.sort((a, b) => (b.big ? 1 : 0) - (a.big ? 1 : 0));
    for (const u of air) this.airUnit(ctx, u, g);
    if (g.boss && g.boss.def.kind === 'air') this.bossDraw(ctx, g);

    // enemy bullets
    this.enemyBullets(ctx, g);
    // player bullets
    for (const b of g.pb) {
      const L2 = b.heavy ? 26 : 18;
      const vx = b.vx / 950, vy = b.vy / 950;
      ctx.strokeStyle = b.heavy ? 'rgba(255,140,40,0.9)' : 'rgba(255,190,60,0.8)';
      ctx.lineWidth = b.heavy ? 4.5 : 3;
      ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - vx * L2, b.y - vy * L2); ctx.stroke();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(255,240,170,0.9)'; ctx.lineWidth = b.heavy ? 1.8 : 1.2;
      ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - vx * L2 * 0.6, b.y - vy * L2 * 0.6); ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const r of g.rockets) {
      ctx.save(); ctx.translate(r.x, r.y); ctx.rotate(r.a + Math.PI / 2);
      ctx.fillStyle = '#ddd'; ctx.fillRect(-1.5, -6, 3, 12);
      ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(TEX.fire, -5, 4, 10, 14);
      ctx.restore();
    }

    // the player
    this.playerDraw(ctx, g);

    // explosions in the air
    g.fx.draw(ctx, 1);

    // pickups
    for (const k of g.pickups) this.pickup(ctx, k, t);

    // high clouds (over everything)
    this.cloudLayer(ctx, g, 1);

    // weather, time of day
    this.atmosphere(ctx, g, o);

    g.fx.drawTexts(ctx, FONT_D);

    // damage flash
    if (g.flashT > 0) {
      ctx.fillStyle = g.player.alive ? `rgba(255,40,20,${g.flashT * 1.6})` : `rgba(255,255,255,${g.flashT})`;
      if (g.boss && g.boss.dead) ctx.fillStyle = `rgba(255,250,230,${g.flashT * 1.5})`;
      ctx.fillRect(0, 0, W, H);
    }
    // low health vignette
    if (g.player.alive && g.player.hp < g.player.maxHp * 0.25 && !g.demo) {
      const a = 0.25 + Math.sin(t * 8) * 0.12;
      const gr = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.75);
      gr.addColorStop(0, 'rgba(255,0,0,0)'); gr.addColorStop(1, `rgba(200,0,0,${a})`);
      ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
    }
  }

  spr(ctx, id, x, y, a, s = 1, v = 'n') { Sprites.draw(ctx, id, x, y, a, s, v); }

  groundUnit(ctx, u, g) {
    const rot = u.a + Math.PI / 2;
    if (u.dying != null || u.sink) {
      ctx.globalAlpha = clamp(1 - (u.sink || 0), 0, 1);
      ctx.filter = 'brightness(0.45)';
      this.spr(ctx, u.sprite, u.x, u.y, rot, 1 - (u.sink || 0) * 0.08);
      ctx.filter = 'none';
      ctx.globalAlpha = 1;
      return;
    }
    if (u.submerged) {
      ctx.globalAlpha = 0.28;
      this.spr(ctx, u.sprite, u.x, u.y, rot, 1);
      ctx.globalAlpha = 1;
      return;
    }
    if (u.kind === 'ground') { ctx.globalAlpha = 0.3; this.spr(ctx, u.sprite, u.x + 3, u.y + 4, rot, 1, 's'); ctx.globalAlpha = 1; }
    this.spr(ctx, u.sprite, u.x, u.y, rot);
    if (u.mounts) for (const m of u.mounts) { const [mx, my] = g.mountPos(u, m); this.spr(ctx, m.sprite, mx, my, m.a + Math.PI / 2); }
    if (u.turret) this.spr(ctx, u.turret, u.x, u.y, u.ta + Math.PI / 2);
    if (u.hitT > 0) { ctx.globalAlpha = 0.6; this.spr(ctx, u.sprite, u.x, u.y, rot, 1, 'w'); ctx.globalAlpha = 1; }
  }

  airUnit(ctx, u, g) {
    const rot = u.a + Math.PI / 2;
    const s = u.fall || 1;
    this.spr(ctx, u.sprite, u.x, u.y, rot, s);
    if (u.hitT > 0) { ctx.globalAlpha = 0.65; this.spr(ctx, u.sprite, u.x, u.y, rot, s, 'w'); ctx.globalAlpha = 1; }
    if (u.props && u.props.length && u.dying == null) {
      ctx.save(); ctx.translate(u.x, u.y); ctx.rotate(rot); ctx.scale(s, s);
      for (const p of u.props) Sprites.drawProp(ctx, p.x, p.y, p.r, u.spin + p.x);
      ctx.restore();
    }
  }

  playerDraw(ctx, g) {
    const P = g.player;
    if (!P.alive) return;
    const blink = P.inv > 0 && P.rollT <= 0 && g.phase !== 'intro' && g.phase !== 'clear' && Math.floor(g.time * 16) % 2 === 0;
    const id = g.plane.sprite;
    const def = Sprites.def(id);
    // wingmen
    for (const w of g.wingmen) {
      this.spr(ctx, id, w.x + 22, w.y + 40, 0, 0.5, 's');
      this.spr(ctx, id, w.x, w.y, 0, 0.72);
      ctx.save(); ctx.translate(w.x, w.y); ctx.scale(0.72, 0.72);
      for (const p of def.props) Sprites.drawProp(ctx, p.x, p.y, p.r, g.time * 50 + p.x);
      ctx.restore();
    }
    if (blink) ctx.globalAlpha = 0.45;
    ctx.save();
    ctx.translate(P.x, P.y);
    let sx = 1, sc = 1;
    if (P.rollT > 0) {
      const k = 1 - P.rollT / P.rollDur;
      sx = Math.cos(k * TAU);
      sc = 1 + Math.sin(k * Math.PI) * 0.35;
    } else {
      sx = 1 - Math.abs(P.bank) * 0.28;
    }
    ctx.rotate(P.bank * 0.06);
    ctx.scale(sx * sc, sc);
    const s = Sprites.get(id);
    ctx.drawImage(s.img, -s.w / 2, -s.h / 2, s.w, s.h);
    // underside darker when rolled over
    if (sx < 0) { ctx.globalAlpha = 0.35 * -sx; ctx.drawImage(Sprites.get(id, 's').img, -s.w / 2, -s.h / 2, s.w, s.h); ctx.globalAlpha = blink ? 0.45 : 1; }
    for (const p of def.props) Sprites.drawProp(ctx, p.x, p.y, p.r, g.time * 55 + p.x);
    ctx.restore();
    ctx.globalAlpha = 1;
    // exhaust glow
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.25 + Math.random() * 0.1;
    ctx.drawImage(TEX.fire, P.x - 8, P.y + 6, 16, 16);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (P.shieldT > 0) {
      const a = P.shieldT < 2 ? (Math.sin(g.time * 20) * 0.5 + 0.5) * 0.5 : 0.45;
      ctx.strokeStyle = `rgba(184,140,255,${a})`; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(P.x, P.y, 38, 0, TAU); ctx.stroke();
      ctx.fillStyle = `rgba(184,140,255,${a * 0.15})`; ctx.fill();
    }
  }

  bossDraw(ctx, g) {
    const B = g.boss;
    const fadeOut = B.dead ? clamp(1 - (B.deadT - 2.4) / 0.8, 0, 1) : 1;
    if (fadeOut <= 0) return;
    ctx.globalAlpha = fadeOut;
    if (B.def.kind === 'air') { /* shadow drawn with the other shadows */ } else { ctx.globalAlpha = 0.3 * fadeOut; this.spr(ctx, B.sprite, B.x + 6, B.y + 8, 0, 1, 's'); ctx.globalAlpha = fadeOut; }
    if (B.dead) ctx.filter = `brightness(${0.4 + 0.6 * fadeOut})`;
    this.spr(ctx, B.sprite, B.x, B.y, 0);
    ctx.filter = 'none';
    if (B.def.kind === 'naval') {
      // bow wave
      ctx.globalAlpha = 0.5 * fadeOut;
      ctx.drawImage(TEX.water[0], B.x - B.w * 0.45, B.y - B.h / 2 - 16, B.w * 0.9, 36);
      ctx.globalAlpha = fadeOut;
    }
    if (B.def.kind === 'air' && !B.dead) {
      ctx.save(); ctx.translate(B.x, B.y);
      B.props.forEach((p, i) => {
        const eng = B.parts.filter((q) => q.engine)[i];
        if (!eng || !eng.dead) Sprites.drawProp(ctx, p.x, p.y, p.r, B.spin + i);
      });
      ctx.restore();
    }
    for (const p of B.parts) {
      const x = B.x + p.x, y = B.y + p.y;
      if (p.dead) {
        const gr = ctx.createRadialGradient(x, y, 0, x, y, p.r * 1.3);
        gr.addColorStop(0, 'rgba(20,16,12,0.9)'); gr.addColorStop(1, 'rgba(20,16,12,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(x, y, p.r * 1.3, 0, TAU); ctx.fill();
        if (Math.random() < 0.3) { ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(TEX.fire, x - 8, y - 8, 16, 16); ctx.globalCompositeOperation = 'source-over'; }
        continue;
      }
      if (p.t) this.spr(ctx, `nt_${p.t}_${p.navy || 'us'}`, x, y, p.a + Math.PI / 2, p.t === 'aa' ? 1.4 : 1.25);
      if (p.core) {
        const open = B.coreOpen;
        const pulse = Math.sin(g.time * 6) * 0.5 + 0.5;
        ctx.strokeStyle = open ? `rgba(255,80,40,${0.5 + pulse * 0.5})` : `rgba(140,200,255,${0.25 + pulse * 0.25})`;
        ctx.lineWidth = open ? 3 : 2;
        ctx.beginPath(); ctx.arc(x, y, p.r + 4 + pulse * 3, 0, TAU); ctx.stroke();
        if (open) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = (0.3 + pulse * 0.3) * fadeOut; ctx.drawImage(TEX.red, x - p.r, y - p.r, p.r * 2, p.r * 2); ctx.globalAlpha = fadeOut; ctx.globalCompositeOperation = 'source-over'; }
      }
      if (p.engine && p.hp < p.maxHp * 0.5 && Math.random() < 0.5) g.fx.trail(x, y + 6, true, 1, 7);
      if (p.hitT > 0) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.8; ctx.drawImage(TEX.flash, x - p.r, y - p.r, p.r * 2, p.r * 2); ctx.globalAlpha = fadeOut; ctx.globalCompositeOperation = 'source-over'; }
    }
    ctx.globalAlpha = 1;
  }

  enemyBullets(ctx, g) {
    for (const b of g.eb) {
      if (b.kind === 'big' && b.warn > 0) {
        ctx.strokeStyle = `rgba(255,60,40,${0.3 + Math.sin(g.time * 30) * 0.2})`;
        ctx.lineWidth = 2; ctx.setLineDash([10, 8]);
        ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x + Math.cos(b.a) * 1400, b.y + Math.sin(b.a) * 1400); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.globalCompositeOperation = 'lighter';
    for (const b of g.eb) {
      if (b.warn > 0) continue;
      const r = b.r;
      if (b.kind === 'rocket') {
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(Math.atan2(b.vy, b.vx) + Math.PI / 2);
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#c9c4b0'; ctx.fillRect(-2, -7, 4, 13); ctx.fillStyle = '#a33'; ctx.fillRect(-2, -8, 4, 3);
        ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(TEX.fire, -6, 5, 12, 16);
        ctx.restore();
        continue;
      }
      const tex = b.kind === 'shell' || b.kind === 'big' ? TEX.fire : TEX.red;
      const s = r * (b.kind === 'big' ? 3.2 : 2.6);
      ctx.drawImage(tex, b.x - s, b.y - s, s * 2, s * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const b of g.eb) {
      if (b.warn > 0 || b.kind === 'rocket') continue;
      ctx.fillStyle = b.kind === 'shell' || b.kind === 'big' ? '#fff3c4' : '#ffe1d6';
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r * 0.55, 0, TAU); ctx.fill();
    }
  }

  pickup(ctx, k, t) {
    const P = POWERUPS[k.type];
    const bob = Math.sin(k.t * 5) * 2;
    ctx.save();
    ctx.translate(k.x, k.y + bob);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.5 + Math.sin(k.t * 8) * 0.2;
    ctx.drawImage(TEX.flash, -24, -24, 48, 48);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const g = ctx.createLinearGradient(0, -13, 0, 13);
    g.addColorStop(0, '#fff'); g.addColorStop(0.25, P.color); g.addColorStop(1, '#222');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#111';
    ctx.font = `${P.label.length > 2 ? 9 : 13}px ${FONT_D}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(P.label, 0, 1);
    ctx.restore();
  }

  cloudLayer(ctx, g, layer) {
    // layer -1: shadows on the ground, 0: low clouds, 1: high clouds
    const H = this.H, W = this.W;
    const span = H + 900;
    for (const c of this.clouds) {
      const alt = c.alt;
      if (layer >= 0 && alt !== layer) continue;
      const speed = alt ? 1.9 : 1.35;
      const y = ((c.y + g.scroll * speed) % span) - 450;
      const tex = cloudTex[c.tex];
      const size = 220 * c.s * (alt ? 1.2 : 1);
      if (layer === -1) {
        ctx.globalAlpha = 0.16 * (this.level ? this.level.clouds : 0.6);
        ctx.filter = 'brightness(0)';
        ctx.drawImage(tex, c.x - size / 2 + 60, y - size / 2 + 110, size, size * 0.7);
        ctx.filter = 'none';
      } else {
        const night = this.level && this.level.time === 'night';
        ctx.globalAlpha = (alt ? 0.5 : 0.82) * (night ? 0.5 : 1);
        ctx.save();
        ctx.translate(c.x, y);
        if (c.flip) ctx.scale(-1, 1);
        ctx.drawImage(tex, -size / 2, -size * 0.35, size, size * 0.7);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    void W;
  }

  atmosphere(ctx, g, o) {
    const W = this.W, H = this.H, L = g.L;
    // overcast / rain dims the scene
    if (L.weather === 'overcast' || L.weather === 'rain' || L.weather === 'storm') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = L.weather === 'storm' ? '#7f8a96' : '#a9b2bb';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (L.time === 'dusk' || L.time === 'dawn') {
      const gr = ctx.createLinearGradient(0, 0, 0, H);
      if (L.time === 'dusk') { gr.addColorStop(0, 'rgba(255,120,40,0.32)'); gr.addColorStop(1, 'rgba(110,40,120,0.28)'); }
      else { gr.addColorStop(0, 'rgba(255,190,150,0.28)'); gr.addColorStop(1, 'rgba(120,140,220,0.18)'); }
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (L.time === 'night') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#2a3560';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      // lights: fires, bullets, explosions, searchlights
      for (const p of g.fx.p) {
        if ((p.kind === 'fire' || p.kind === 'flash') && p.t < p.life) {
          const s = p.size * 2.6;
          ctx.globalAlpha = 0.18 * (1 - p.t / p.life);
          ctx.drawImage(TEX.fire, p.x - s, p.y - s, s * 2, s * 2);
        }
      }
      for (const u of g.units) {
        if (u.arch === 'aa' && !u.dead && u.y > -100 && u.y < H + 100) {
          const a = u.ta + Math.sin(g.time * 0.7 + u.x) * 0.5;
          const gr = ctx.createLinearGradient(u.x, u.y, u.x + Math.cos(a) * 420, u.y + Math.sin(a) * 420);
          gr.addColorStop(0, 'rgba(220,230,255,0.22)'); gr.addColorStop(1, 'rgba(220,230,255,0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = gr;
          ctx.beginPath(); ctx.moveTo(u.x, u.y);
          ctx.lineTo(u.x + Math.cos(a - 0.07) * 420, u.y + Math.sin(a - 0.07) * 420);
          ctx.lineTo(u.x + Math.cos(a + 0.07) * 420, u.y + Math.sin(a + 0.07) * 420);
          ctx.closePath(); ctx.fill();
        }
      }
      if (g.player.alive) { ctx.globalAlpha = 0.25; ctx.drawImage(TEX.flash, g.player.x - 60, g.player.y - 60, 120, 120); }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      // re-draw bullets so they glow
      this.enemyBullets(ctx, g);
    }
    // rain and snow
    if (this.rain.length) {
      const snow = L.weather === 'snow';
      ctx.strokeStyle = snow ? 'rgba(255,255,255,0.8)' : 'rgba(200,215,235,0.35)';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1;
      const tt = g.time;
      ctx.beginPath();
      for (const d of this.rain) {
        const x = (d.x + (snow ? Math.sin(tt + d.y) * 20 : -tt * 120 * d.v)) % W;
        const y = (d.y + tt * (snow ? 90 : 900) * d.v) % (H + 40) - 20;
        const xx = x < 0 ? x + W : x;
        if (snow) { ctx.moveTo(xx + 1.6 * d.s, y); ctx.arc(xx, y, 1.6 * d.s, 0, TAU); }
        else { ctx.moveTo(xx, y); ctx.lineTo(xx - 4, y + 22 * d.v); }
      }
      if (snow) ctx.fill(); else ctx.stroke();
    }
    if (g.lightning > 0) {
      ctx.fillStyle = `rgba(230,235,255,${g.lightning * 0.5})`;
      ctx.fillRect(0, 0, W, H);
    }
    // vignette
    const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.78);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
  }

  // ------------------------------------------------------------------ HUD

  hud(ctx, g, o) {
    if (g.demo) return;
    const W = this.W, H = this.H, P = g.player, run = g.run;
    const accent = (o.settings && o.settings.hudColor) || '#ffd23f';
    const panels = this.panels;
    ctx.textBaseline = 'alphabetic';
    const text = (s, x, y, size, col = '#fff', align = 'left', font = FONT_D) => {
      ctx.font = `${size}px ${font}`; ctx.textAlign = align;
      ctx.lineWidth = Math.max(2, size / 6); ctx.strokeStyle = 'rgba(0,0,0,0.75)'; ctx.lineJoin = 'round';
      ctx.strokeText(s, x, y); ctx.fillStyle = col; ctx.fillText(s, x, y);
    };
    if (!panels) {
      text(tr('SCORE'), 14, 24, 12, accent, 'left', FONT_T);
      text(fmt(run.score), 14, 48, 24);
      text(tr('HI'), W / 2, 24, 12, accent, 'center', FONT_T);
      text(fmt(Math.max(o.hiScore || 0, run.score)), W / 2, 48, 20, '#ddd', 'center');
      // behind a menu the language flags have the corner
      const rx = W - 14 - (o.menu ? Math.max(0, 84 / this.scale - this.ox / this.scale) : 0);
      text(tr('MISSION {n}', { n: g.n }), rx, 24, 12, accent, 'right', FONT_T);
      text(`${g.n}/40`, rx, 48, 20, '#fff', 'right');
      // bottom bar
      this.staminaBar(ctx, 14, H - 26, 170, 12, P, accent);
      for (let i = 0; i < Math.min(run.lives, 6); i++) this.spr(ctx, g.plane.sprite, 22 + i * 26, H - 48, 0, 0.36);
      this.weaponPips(ctx, W - 14, H - 24, P, g, accent, true);
    }
    // combo
    if (g.combo.n > 1 && !panels) {
      const m = (1 + Math.min(g.combo.n - 1, 20) * 0.1).toFixed(1);
      text(tr('{n} CHAIN  x{mult}', { n: g.combo.n, mult: dec(m) }), panels ? 14 : 14, panels ? 32 : 72, 14, '#ffb347');
    }
    // level progress
    if (!g.boss) {
      const k = clamp(g.scroll / g.L.length, 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(W - 6, 70, 3, H - 160);
      ctx.fillStyle = accent; ctx.fillRect(W - 6, 70 + (H - 160) * (1 - k), 3, (H - 160) * k);
    }
    // boss bar
    if (g.boss && !g.boss.dead && g.phase === 'boss') {
      const k = g.bossHp();
      const bw = W - 120, bx = 60, by = panels ? 18 : 64;
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(bx - 2, by - 2, bw + 4, 12);
      const gr = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      gr.addColorStop(0, '#ff3a2a'); gr.addColorStop(1, '#ffb347');
      ctx.fillStyle = gr; ctx.fillRect(bx, by, bw * k, 8);
      text(tr(g.L.bossName).toUpperCase(), W / 2, by + 26, 12, '#ffcbb8', 'center', FONT_T);
    }
    // banner messages
    if (g.message) {
      const m = g.message;
      const k = m.t / m.life;
      const a = k > 0.85 ? (1 - k) / 0.15 : k < 0.15 ? k / 0.15 : 1;
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, H * 0.36 - 44, W, m.sub ? 84 : 64);
      text(m.text(), W / 2, H * 0.36, 38, m.color || accent, 'center');
      if (m.sub) text(m.sub().toUpperCase(), W / 2, H * 0.36 + 28, 16, '#fff', 'center', FONT_T);
      ctx.globalAlpha = 1;
    }
  }

  staminaBar(ctx, x, y, w, h, P, accent) {
    const k = clamp(P.hp / P.maxHp, 0, 1);
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
    const col = k > 0.5 ? '#4ee38a' : k > 0.25 ? '#ffcf3a' : '#ff4a3a';
    const gr = ctx.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, '#fff'); gr.addColorStop(0.3, col); gr.addColorStop(1, col);
    ctx.fillStyle = gr; ctx.fillRect(x, y, w * k, h);
    ctx.font = `10px ${FONT_T}`; ctx.fillStyle = '#000'; ctx.textAlign = 'left';
    ctx.fillText(tr('STAMINA {hp}/{max}', { hp: Math.ceil(P.hp), max: P.maxHp }), x + 4, y + h - 2);
    void accent;
  }

  weaponPips(ctx, x, y, P, g, accent, right) {
    ctx.textAlign = right ? 'right' : 'left';
    ctx.font = `12px ${FONT_T}`;
    let s = tr('PWR') + ' ';
    for (let i = 1; i <= 5; i++) s += i <= P.power ? '■' : '□';
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    const lines = [s, tr('ROCKETS {rockets}   ROLLS {rolls}', { rockets: P.rockets, rolls: P.rolls })];
    lines.forEach((l, i) => { ctx.strokeText(l, x, y - i * 16); ctx.fillStyle = i ? '#fff' : accent; ctx.fillText(l, x, y - i * 16); });
    void g;
  }

  /** Side panels for wide screens, drawn in CSS pixels. */
  sidePanels(ctx, g, o) {
    if (g.demo) return;
    const run = g.run, P = g.player;
    const accent = (o.settings && o.settings.hudColor) || '#ffd23f';
    const w = Math.min(this.ox - 40, 340);
    const k = clamp(this.cssH / 900, 0.8, 2.2);
    const lx = this.ox - w - 20, rx = this.ox + this.W * this.scale + 20;
    const panel = (x) => {
      const gr = ctx.createLinearGradient(x, 0, x + w, 0);
      gr.addColorStop(0, 'rgba(20,24,18,0.92)'); gr.addColorStop(1, 'rgba(32,36,28,0.92)');
      ctx.fillStyle = gr;
      ctx.fillRect(x, 20, w, this.cssH - 40);
      ctx.strokeStyle = 'rgba(255,210,63,0.25)'; ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, 20.5, w - 1, this.cssH - 41);
      // rivets
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      for (const [rx2, ry] of [[8, 28], [w - 8, 28], [8, this.cssH - 28], [w - 8, this.cssH - 28]]) { ctx.beginPath(); ctx.arc(x + rx2, ry, 2.5, 0, TAU); ctx.fill(); }
    };
    panel(lx); panel(rx);
    const put = (s, x, y, size, col = '#fff', font = FONT_D, align = 'left') => { ctx.font = `${size * k}px ${font}`; ctx.textAlign = align; ctx.fillStyle = col; ctx.fillText(s, x, y); };
    let y = 60 * k;
    const L = lx + 20;
    put(tr('SCORE'), L, y, 14, accent, FONT_T); y += 34 * k;
    put(fmt(run.score), L, y, 28); y += 36 * k;
    put(tr('HI-SCORE'), L, y, 14, accent, FONT_T); y += 28 * k;
    put(fmt(Math.max(o.hiScore || 0, run.score)), L, y, 20, '#ccc'); y += 44 * k;
    put(tr('MISSION {n} / {max}', { n: g.n, max: 40 }), L, y, 16, accent, FONT_T); y += 26 * k;
    put(opName(g.L).toUpperCase(), L, y, 13, '#fff', FONT_T); y += 22 * k;
    put(`${tr(g.L.actTitle)} · ${tr(g.L.missionName)}`, L, y, 12, '#aaa', FONT_T); y += 22 * k;
    put(tr(DIFFICULTIES[g.diffId].name), L, y, 12, DIFFICULTIES[g.diffId].color, FONT_T); y += 40 * k;
    // lives
    put(tr('PLANES'), L, y, 14, accent, FONT_T); y += 12 * k;
    for (let i = 0; i < Math.min(run.lives, 9); i++) {
      ctx.save(); ctx.translate(L + 18 * k + i * 34 * k, y + 22 * k); ctx.scale(k, k);
      Sprites.draw(ctx, g.plane.sprite, 0, 0, 0, 0.5); ctx.restore();
    }
    y += 60 * k;
    if (g.combo.n > 1) put(tr('CHAIN {n}  x{mult}', { n: g.combo.n, mult: dec((1 + Math.min(g.combo.n - 1, 20) * 0.1).toFixed(1)) }), L, y, 16, '#ffb347');

    // right panel: pilot
    y = 60 * k;
    const R = rx + 20, bw = w - 40;
    const ri = rankFor(run.xp);
    put(tr('PILOT'), R, y, 14, accent, FONT_T); y += 28 * k;
    put(run.pilot || tr('PILOT'), R, y, 20); y += 24 * k;
    put(tr(RANKS[ri].name).toUpperCase(), R, y, 13, '#ccc', FONT_T); y += 26 * k;
    const bar = (label, val, max, col) => {
      put(label, R, y, 12, '#bbb', FONT_T);
      ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(R, y + 6 * k, bw, 10 * k);
      ctx.fillStyle = col; ctx.fillRect(R, y + 6 * k, bw * clamp(val / max, 0, 1), 10 * k);
      y += 36 * k;
    };
    const next = RANKS[Math.min(ri + 1, RANKS.length - 1)].xp;
    bar(`XP ${fmt(run.xp)}${ri < RANKS.length - 1 ? ' / ' + fmt(next) : ''}`, run.xp - RANKS[ri].xp, Math.max(1, next - RANKS[ri].xp), '#59c7ff');
    bar(tr('STAMINA {hp} / {max}', { hp: Math.ceil(P.hp), max: P.maxHp }), P.hp, P.maxHp, P.hp > P.maxHp * 0.5 ? '#4ee38a' : P.hp > P.maxHp * 0.25 ? '#ffcf3a' : '#ff4a3a');
    bar(tr('STRENGTH {n}%', { n: Math.round(run.strength * 100) }), run.strength - 0.5, 2.5, '#ff8a4a');
    y += 10 * k;
    put(tr('WEAPONS'), R, y, 14, accent, FONT_T); y += 28 * k;
    let s = '';
    for (let i = 1; i <= 5; i++) s += i <= P.power ? '■' : '□';
    put(tr('POWER {level}', { level: s }), R, y, 14, '#fff', FONT_T); y += 24 * k;
    put(tr('ROCKETS {n}', { n: P.rockets }), R, y, 14, '#ff6a3d', FONT_T); y += 24 * k;
    put(tr('ROLLS {n}', { n: P.rolls }), R, y, 14, '#b8d8ff', FONT_T); y += 24 * k;
    if (g.wingmen.length) { put(tr('WINGMEN {s}s', { s: Math.ceil(g.wingmen[0].t) }), R, y, 14, '#59c7ff', FONT_T); y += 24 * k; }
    if (P.shieldT > 0) { put(tr('ARMOUR {s}s', { s: Math.ceil(P.shieldT) }), R, y, 14, '#b88cff', FONT_T); y += 24 * k; }
  }
}

function rollLift(P) { return P.rollT > 0 ? Math.sin((1 - P.rollT / P.rollDur) * Math.PI) : 0; }
