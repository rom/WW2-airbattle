// The simulation of one level: the player's aircraft and weapons, enemy
// waves (air units on splines, ground and naval units on the scrolling
// terrain), bullets, bombs, flak, rockets, pickups, the boss and scoring.
// It knows nothing about the DOM; render.js draws its state and main.js
// reacts to its events.
//
// Coordinates: world units, x in [0, W], y in [0, H] from the top of the
// view. Ground and naval units live on the terrain: every frame they move
// down by the distance the ground scrolled. Headings (a) are radians with
// 0 = right and +y down; sprites point up, so they are drawn rotated by
// a + PI/2.

import { DIFFICULTIES, PLANES, ROSTERS, UNITS, CAMPAIGNS, POWERUPS, LEVELS } from './data.js';
import { SCROLL_SPEED } from './levels.js';
import { Terrain } from './terrain.js';
import { FX } from './fx.js';
import { bossDef, BOSS_WEAPONS } from './bosses.js';
import * as Sprites from './sprites.js';
import { rng, clamp, lerp, TAU, Path, angleTo, angDiff, turnTo, dist2 } from './util.js';
import { opName } from './levels.js';
import { t as tr, N_ } from './i18n.js';

const PLAYER_R = 7; // the player's hit box is deliberately small
const BULLET_SPEED = 950;

export class Game {
  /**
   * o: { level (from buildLevel), difficulty id, run (persistent run state),
   *      W, H, audio, settings, demo: bool, onEvent(type, data) }
   */
  constructor(o) {
    this.L = o.level;
    this.W = o.W; this.H = o.H;
    this.audio = o.audio;
    this.settings = o.settings || {};
    this.demo = !!o.demo;
    this.emit = o.onEvent || (() => {});
    this.D = DIFFICULTIES[o.difficulty] || DIFFICULTIES.normal;
    this.diffId = o.difficulty;
    this.C = CAMPAIGNS[this.L.campaign];
    this.R = ROSTERS[this.C.enemy];
    this.plane = PLANES[this.C.plane];
    this.run = o.run;
    this.n = this.L.n;
    this.r = rng(this.L.seed ^ 0x2545f491);

    this.terrain = new Terrain(this.L.terrain, this.W);
    this.fx = new FX();
    this.scroll = 0;
    this.scrollMul = 1;
    this.time = 0;
    this.phase = 'intro';
    this.phaseT = 0;
    this.waveIndex = 0;
    this.units = [];
    this.pb = []; // player bullets
    this.eb = []; // enemy bullets
    this.flaks = [];
    this.bombs = [];
    this.rockets = [];
    this.pickups = [];
    this.wingmen = [];
    this.boss = null;
    this.groups = new Map();
    this.shake = 0;
    this.flashT = 0;
    this.lightning = 0;
    this.message = null;
    this.combo = { n: 0, t: 0, best: 0 };
    this.stats = { score: 0, kills: 0, air: 0, ground: 0, naval: 0, shots: 0, hits: 0, damage: 0, medals: 0, deaths: 0, time: 0 };
    this.hpMul = this.D.enemyHp * (1 + 0.024 * (this.n - 1));
    this.fireMul = this.D.fire * (1 + 0.012 * (this.n - 1));
    this.bulletMul = this.D.bullet * (1 + 0.004 * this.n);

    const maxHp = Math.round(this.plane.hp + (this.run ? this.run.stamina : 0));
    this.player = {
      x: this.W / 2, y: this.H + 80, vx: 0, vy: 0, hp: maxHp, maxHp, alive: true, inv: 2.5,
      rollT: 0, rollDur: 0.85, rolls: 3, bombCd: 0, fireCd: 0, rockets: this.run ? this.run.rockets : 2,
      power: this.run ? this.run.power : 1, shieldT: 0, bank: 0, volley: 0, respawnT: 0, lowT: 0,
      strength: this.run ? this.run.strength : 1,
    };
    this.terrain.setQuality(o.quality || 2);
  }

  resize(W, H) { this.H = H; }

  // ------------------------------------------------------------------ helpers

  get lives() { return this.run ? this.run.lives : 3; }
  sprite(arch) { const v = this.R[arch]; return Array.isArray(v) ? this.r.pick(v) : v; }
  gyOf(y) { return this.scroll + this.H - y; }
  waterAt(x, y) { return this.terrain.isWater(x, this.gyOf(y)); }

  /** A banner. text and sub are functions, read each time it is drawn. */
  message_(text, sub, t = 2.5, color) { this.message = { text, sub, t, life: t, color }; }

  sfx(name, x, vol = 1) {
    if (!this.audio || this.demo) return;
    this.audio.sfx(name, { pan: x == null ? 0 : clamp((x / this.W) * 2 - 1, -1, 1) * 0.7, vol });
  }

  addScore(v, x, y, show = true) {
    if (this.demo) return;
    const mult = 1 + Math.min(this.combo.n - 1, 20) * 0.1;
    const pts = Math.round(v * this.D.score * Math.max(1, mult) / 10) * 10;
    this.run.score += pts;
    this.stats.score += pts;
    if (show && x != null) this.fx.text(x, y, String(pts), mult > 1.05 ? '#ffb347' : '#ffe680', pts >= 1000 ? 18 : 14);
  }

  // ------------------------------------------------------------------ main loop

  /** Advance the simulation by dt seconds with input state inp. */
  update(dt, inp) {
    dt = Math.min(dt, 1 / 30);
    this.time += dt;
    this.phaseT += dt;
    this.stats.time += dt;
    if (this.message) { this.message.t -= dt; if (this.message.t <= 0) this.message = null; }
    if (this.combo.t > 0) { this.combo.t -= dt; if (this.combo.t <= 0) this.combo.n = 0; }
    this.shake = Math.max(0, this.shake - dt * 18);
    this.flashT = Math.max(0, this.flashT - dt);

    // scrolling
    let target = 1;
    if (this.boss && this.boss.def.stopScroll && !this.boss.dead) target = 0;
    else if (this.boss) target = 0.45;
    this.scrollMul = lerp(this.scrollMul, target, 1 - Math.exp(-dt * 1.5));
    const dy = SCROLL_SPEED * this.scrollMul * dt;
    this.scroll += dy;
    this.terrain.update(this.scroll, this.H);

    // weather
    if (this.L.weather === 'storm') {
      this.lightning = Math.max(0, this.lightning - dt * 3);
      if (this.r.chance(dt * 0.12)) { this.lightning = 1; if (!this.demo) this.sfx('explodeBig', this.r.range(0, this.W), 0.25); }
    }

    this.updatePhase(dt, inp);
    this.spawnWaves();
    this.updatePlayer(dt, inp);
    this.updateUnits(dt, dy);
    if (this.boss) this.updateBoss(dt, dy);
    this.updateBullets(dt, dy);
    this.updatePickups(dt, dy);
    this.fx.update(dt, dy);
  }

  updatePhase(dt, inp) {
    const P = this.player;
    switch (this.phase) {
      case 'intro':
        if (this.phaseT < 0.05 && !this.demo) this.message_(() => tr('MISSION {n}', { n: this.n }), () => opName(this.L), 3);
        if (this.phaseT > 2.2) { this.phase = 'play'; this.phaseT = 0; }
        break;
      case 'play': {
        const wavesDone = this.waveIndex >= this.L.waves.length;
        if (wavesDone && this.scroll > this.L.length) {
          const alive = this.units.filter((u) => !u.dead && (u.kind === 'air' || u.y > -50)).length;
          if (this.L.boss) {
            if (alive === 0 || this.phaseT > 6 + this.L.length / SCROLL_SPEED) { this.phase = 'warning'; this.phaseT = 0; if (!this.demo) { this.sfx('alarm'); this.emit('warning'); } }
          } else if (alive === 0) {
            this.levelClear();
          }
        }
        break;
      }
      case 'warning':
        if (this.phaseT < 0.05 && !this.demo) this.message_(() => tr('WARNING'), () => tr(this.L.bossName), 3, '#ff4a3a');
        if (this.phaseT > 3) { this.spawnBoss(); this.phase = 'boss'; this.phaseT = 0; }
        break;
      case 'boss':
        if (this.boss && this.boss.dead && this.boss.deadT > 3.2) this.levelClear();
        break;
      case 'clear':
        P.inv = 10;
        if (this.phaseT > 3.2 && !this.clearedEmitted) { this.clearedEmitted = true; this.emit('clear', this.levelStats()); }
        break;
      case 'dead':
        if (this.phaseT > 2.2 && !this.deadEmitted) {
          this.deadEmitted = true;
          if (this.run.lives > 0) this.respawn();
          else this.emit('gameover', this.levelStats());
        }
        break;
    }
  }

  levelClear() {
    if (this.phase === 'clear') return;
    this.phase = 'clear'; this.phaseT = 0;
    if (!this.demo) { this.message_(() => tr('MISSION COMPLETE'), () => opName(this.L), 3.2, '#7dff9a'); this.sfx('levelClear'); }
    // enemy bullets fizzle
    for (const b of this.eb) this.fx.hit(b.x, b.y, 1);
    this.eb.length = 0; this.flaks.length = 0;
  }

  levelStats() {
    return Object.assign({}, this.stats, {
      level: this.n, boss: !!this.L.boss, hpLeft: this.player.hp / this.player.maxHp, combo: this.combo.best,
      accuracy: this.stats.shots ? this.stats.hits / this.stats.shots : 0,
    });
  }

  // ------------------------------------------------------------------ player

  updatePlayer(dt, inp) {
    const P = this.player, W = this.W, H = this.H;
    if (!P.alive) return;
    P.inv = Math.max(0, P.inv - dt);
    P.bombCd = Math.max(0, P.bombCd - dt);
    P.fireCd = Math.max(0, P.fireCd - dt);
    P.shieldT = Math.max(0, P.shieldT - dt);
    if (this.demo) inp = this.demoInput(dt);

    if (this.phase === 'intro') {
      P.y = lerp(P.y, H - 130, 1 - Math.exp(-dt * 2.2));
      P.x = lerp(P.x, W / 2, 1 - Math.exp(-dt * 2));
    } else if (this.phase === 'clear') {
      P.vy = Math.min(P.vy - 500 * dt, -40);
      P.y += P.vy * dt;
      P.x = lerp(P.x, W / 2, 1 - Math.exp(-dt));
    } else {
      const sp = 330 * this.plane.speed * (P.rollT > 0 ? 1.15 : 1);
      let mx = inp.x, my = inp.y;
      const m = Math.hypot(mx, my);
      if (m > 1) { mx /= m; my /= m; }
      const tvx = mx * sp, tvy = my * sp;
      P.vx = lerp(P.vx, tvx, 1 - Math.exp(-dt * 14));
      P.vy = lerp(P.vy, tvy, 1 - Math.exp(-dt * 14));
      P.x += P.vx * dt + (inp.dx || 0);
      P.y += P.vy * dt + (inp.dy || 0);
      P.x = clamp(P.x, 24, W - 24);
      P.y = clamp(P.y, 60, H - 34);
      if (inp.dx) P.vx = lerp(P.vx, inp.dx / dt, 0.3);
    }
    P.bank = lerp(P.bank, clamp(P.vx / 330, -1, 1), 1 - Math.exp(-dt * 8));

    if (P.rollT > 0) { P.rollT -= dt; if (P.rollT <= 0) P.rollT = 0; }
    const canAct = this.phase !== 'clear' && this.phase !== 'intro';
    if (canAct && inp.roll && P.rollT <= 0 && P.rolls > 0) {
      P.rollT = P.rollDur * this.plane.rollCooldown; P.rollDur = P.rollT; P.rolls--;
      this.sfx('roll', P.x);
    }
    if (canAct && (inp.fire || this.settings.autoFire) && P.fireCd <= 0 && P.rollT <= 0) this.playerFire();
    if (canAct && inp.bomb && P.bombCd <= 0 && P.rollT <= 0) this.dropBombs();
    if (canAct && inp.special && P.rockets > 0) this.fireSalvo();

    // wingmen follow in formation
    for (const w of this.wingmen) {
      w.x = lerp(w.x, P.x + w.side * 46, 1 - Math.exp(-dt * 6));
      w.y = lerp(w.y, P.y + 18, 1 - Math.exp(-dt * 6));
      w.t -= dt;
      w.inv = Math.max(0, (w.inv || 0) - dt);
    }
    this.wingmen = this.wingmen.filter((w) => w.t > 0 && w.hp > 0);

    // damage smoke
    const k = P.hp / P.maxHp;
    if (k < 0.5 && this.r.chance(dt * (k < 0.25 ? 30 : 12))) this.fx.trail(P.x + this.r.range(-6, 6), P.y + 8, true, 1, 5);
    if (k < 0.25) { P.lowT -= dt; if (P.lowT <= 0) { P.lowT = 1.2; this.sfx('lowHealth'); } if (this.r.chance(dt * 10)) this.fx.fireTrail(P.x, P.y + 6); }
  }

  /** A simple autopilot for the attract-mode demo. */
  demoInput(dt) {
    const P = this.player;
    let tx = this.W / 2 + Math.sin(this.time * 0.6) * 160, ty = this.H - 160;
    let best = null, bd = 1e9;
    for (const u of this.units) if (!u.dead && u.y > 20 && u.y < this.H - 200) { const d = Math.abs(u.x - P.x) + (u.kind === 'air' ? 0 : 200); if (d < bd) { bd = d; best = u; } }
    if (best) tx = best.x;
    const B = this.boss;
    if (B && !B.dead && !B.enter) {
      const open = B.parts.filter((q) => !q.dead && (!q.core || B.coreOpen));
      const q = open.length ? open[Math.floor(this.time / 3) % open.length] : null;
      tx = q ? this.partPos(q)[0] : B.x;
    }
    for (const b of this.eb) if (Math.abs(b.x - P.x) < 30 && b.y < P.y && P.y - b.y < 140) tx = P.x + (b.x < P.x ? 80 : -80);
    return { x: clamp((tx - P.x) / 60, -1, 1), y: clamp((ty - P.y) / 60, -1, 1), fire: true, bomb: this.r.chance(dt * (B && B.def.kind !== 'air' ? 3 : 0.8)), roll: false, special: false };
  }

  playerFire() {
    const P = this.player, pl = this.plane;
    P.fireCd = 0.1 / pl.fireRate;
    P.volley++;
    const dmg = 1 * pl.damage * P.strength;
    const guns = pl.guns;
    const pw = P.power;
    // streams: [x offset, y offset, angle]
    const shots = [];
    const sp = pl.spread;
    const pick = (i) => guns[Math.min(i, guns.length - 1)];
    if (pw >= 1) { shots.push([pick(0)[0], pick(0)[1], 0]); shots.push([pick(1)[0], pick(1)[1], 0]); }
    if (pw >= 2) { shots.push([pick(2)[0] - 2, pick(2)[1], -0.015 * sp]); shots.push([pick(3)[0] + 2, pick(3)[1], 0.015 * sp]); }
    if (pw >= 3) { shots.push([-10, -6, -0.09 * sp]); shots.push([10, -6, 0.09 * sp]); }
    if (pw >= 4) { shots.push([-16, -2, -0.18 * sp]); shots.push([16, -2, 0.18 * sp]); }
    for (const [ox, oy, a] of shots) {
      // the angled outer streams of power 3+ cover the sky but hit lighter
      const d = Math.abs(a) > 0.05 ? dmg * 0.6 : dmg;
      this.pb.push({ x: P.x + ox, y: P.y + oy, vx: Math.sin(a) * BULLET_SPEED, vy: -Math.cos(a) * BULLET_SPEED, dmg: d, r: 4, life: 1.2 });
      this.stats.shots++;
    }
    if (pw >= 5 && P.volley % 3 === 0) {
      const c = pl.cannon || [0, -26];
      this.pb.push({ x: P.x + c[0], y: P.y + c[1], vx: 0, vy: -BULLET_SPEED * 0.85, dmg: dmg * 3, r: 6, life: 1.4, heavy: true });
      this.fx.muzzle(P.x + c[0], P.y + c[1] - 4, 1.8);
    }
    if (P.volley % 2 === 0) this.fx.muzzle(P.x, P.y - 24, 1);
    this.sfx(pw >= 5 && P.volley % 3 === 0 ? 'shootHeavy' : 'shoot', P.x, 0.55);
    for (const w of this.wingmen) {
      this.pb.push({ x: w.x - 3, y: w.y - 18, vx: 0, vy: -BULLET_SPEED, dmg: dmg * 0.7, r: 4, life: 1.2 });
      this.pb.push({ x: w.x + 3, y: w.y - 18, vx: 0, vy: -BULLET_SPEED, dmg: dmg * 0.7, r: 4, life: 1.2 });
    }
  }

  dropBombs() {
    const P = this.player;
    P.bombCd = 0.75;
    for (const s of [-1, 1]) {
      this.bombs.push({ x: P.x + s * 10, y: P.y, sx: P.x + s * 10, sy: P.y, tx: P.x + s * 14, ty: P.y - 170, t: 0, dur: 0.75 });
    }
    this.sfx('bombDrop', P.x, 0.7);
  }

  fireSalvo() {
    const P = this.player;
    P.rockets--;
    this.run.rockets = P.rockets;
    this.sfx('rocket', P.x);
    this.shake = Math.max(this.shake, 4);
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i - 4.5) * 0.22;
      this.rockets.push({ x: P.x, y: P.y - 10, a, v: 260, t: 0, target: null, dmg: 14 * P.strength, i });
    }
    // the shock wave clears enemy bullets near the player
    this.fx.add({ kind: 'shock', x: P.x, y: P.y, size: 10, grow: 900, life: 0.5, a: 0.8 });
    for (const b of this.eb) if (dist2(b.x, b.y, P.x, P.y) < 260 * 260) { b.dead = true; this.fx.hit(b.x, b.y, 1, 'blue'); }
    this.flaks = this.flaks.filter((f) => dist2(f.x, f.y, P.x, P.y) > 260 * 260);
    P.inv = Math.max(P.inv, 0.8);
  }

  damagePlayer(amount, x, y) {
    const P = this.player;
    if (!P.alive || P.inv > 0 || P.rollT > 0 || this.phase === 'clear' || this.demo) return false;
    if (P.shieldT > 0) { amount *= 0.25; this.sfx('shieldHit', P.x); }
    amount *= this.D.damage;
    P.hp -= amount;
    this.stats.damage += amount;
    P.inv = 0.45;
    this.shake = Math.max(this.shake, 6);
    this.flashT = 0.12;
    this.fx.hit(x ?? P.x, y ?? P.y, 1);
    this.sfx('hitPlayer', P.x);
    if (P.hp <= 0) this.killPlayer();
    return true;
  }

  killPlayer() {
    const P = this.player;
    P.alive = false;
    P.hp = 0;
    this.fx.explode(P.x, P.y, 2.2);
    this.shake = 14;
    this.sfx('explodeBig', P.x);
    this.run.lives--;
    this.stats.deaths++;
    this.wingmen.length = 0;
    this.combo.n = 0;
    this.deadFrom = this.phase;
    this.phase = 'dead'; this.phaseT = 0; this.deadEmitted = false;
    this.emit('lifelost', { lives: this.run.lives });
  }

  /** Bring the player back after losing a life (or after a continue). */
  respawn() {
    const P = this.player;
    Object.assign(P, { alive: true, hp: P.maxHp, x: this.W / 2, y: this.H + 60, vx: 0, vy: -200, inv: 3, rolls: 3, rollT: 0, power: Math.max(1, P.power - 1), shieldT: 0 });
    this.run.power = P.power;
    if (P.rockets < 2) { P.rockets = 2; this.run.rockets = 2; }
    this.phase = this.deadFrom === 'dead' ? 'play' : (this.deadFrom || 'play');
    if (this.phase === 'warning') this.phase = 'play';
    this.phaseT = 0;
    this.emit('respawn');
  }

  /** Use a continue: refill the lives and fly on. */
  continueRun() {
    this.run.lives = this.run.livesPerCredit || this.D.lives;
    this.run.continuesUsed = (this.run.continuesUsed || 0) + 1;
    this.respawn();
  }

  // ------------------------------------------------------------------ waves

  spawnWaves() {
    if (this.phase !== 'play' && this.phase !== 'intro') return;
    const waves = this.L.waves;
    while (this.waveIndex < waves.length && waves[this.waveIndex].at <= this.scroll) {
      const w = waves[this.waveIndex++];
      this.spawnWave(w);
    }
  }

  count(n) { return Math.max(1, Math.round(n * this.D.density)); }

  spawnWave(w) {
    const r = rng(w.seed);
    const ok = this.wave(w.type, w, r);
    if (!ok) this.wave('fighters_snake', w, r); // nothing suitable on the ground here
  }

  /** Create a wave; returns false when the terrain does not allow it. */
  wave(type, w, r) {
    const W = this.W, H = this.H, s = w.side;
    const n = this.count(w.n);
    switch (type) {
      case 'fighters_v': {
        const x0 = r.range(140, W - 140);
        const path = new Path([[x0, -60], [x0, H * 0.32], [x0 + s * 110, H * 0.55], [x0 + s * 230, H * 0.3], [x0 + s * 300, -140]]);
        const offs = [[0, 0], [-34, -30], [34, -30], [-68, -60], [68, -60], [-102, -90], [102, -90]];
        for (let i = 0; i < Math.min(n, offs.length); i++) this.air('fighter', this.sprite('fighter'), path, 0, { ox: offs[i][0], oy: offs[i][1] });
        return true;
      }
      case 'red':
      case 'fighters_snake': {
        const sx = s > 0 ? -50 : W + 50;
        const y0 = r.range(60, 200);
        const path = new Path([[sx, y0], [W / 2 - s * 120, y0 + 60], [W / 2 + s * 120, y0 + 200], [W / 2 - s * 60, y0 + 380], [W / 2 - s * 200, H * 0.6], [-s * 80 + (s > 0 ? W : 0), H + 80]]);
        const group = type === 'red' ? { n: 5, killed: 0, x: 0, y: 0, red: true } : null;
        const cnt = type === 'red' ? 5 : n;
        const spr = this.sprite('fighter');
        for (let i = 0; i < cnt; i++) this.air('fighter', type === 'red' ? 'red:' + spr : spr, path, i * 0.3, { group, speed: 230 });
        return true;
      }
      case 'fighters_side': {
        const y0 = r.range(80, H * 0.35);
        const sx = s > 0 ? -50 : W + 50, ex = s > 0 ? W + 60 : -60;
        const path = new Path([[sx, y0], [W * 0.5 - s * 150, y0 + 120], [W * 0.5 + s * 150, y0 + 90], [ex, y0 - 30]]);
        for (let i = 0; i < n; i++) this.air('fighter', this.sprite('fighter'), path, i * 0.32, { speed: 250 });
        return true;
      }
      case 'fighters_behind': {
        const x0 = r.range(120, W - 120);
        const path = new Path([[x0, H + 60], [x0, H * 0.25], [x0 + s * 90, 70], [x0 + s * 160, H * 0.4], [x0 + s * 170, H + 90]]);
        for (let i = 0; i < Math.min(n, 4); i++) this.air('fighter', this.sprite('fighter'), path, i * 0.35, { speed: 300, ox: (i % 2 ? 1 : -1) * 18 });
        return true;
      }
      case 'fighters_loop': {
        const x0 = r.range(160, W - 160), cy = H * 0.38;
        const pts = [[x0, -60], [x0, cy - 60]];
        for (let k = 0; k <= 8; k++) { const a = -Math.PI / 2 + s * (k / 8) * TAU; pts.push([x0 + s * 70 + Math.cos(a + Math.PI) * 70 * s, cy + 10 + Math.sin(a) * 70]); }
        pts.push([x0, cy + 160], [x0 - s * 60, H + 80]);
        const path = new Path(pts);
        for (let i = 0; i < n; i++) this.air('fighter', this.sprite('fighter'), path, i * 0.28, { speed: 240 });
        return true;
      }
      case 'divebombers': {
        const x0 = clamp(this.player.x + r.range(-80, 80), 90, W - 90);
        for (let i = 0; i < Math.min(n, 4); i++) {
          const ox = (i - 1.5) * 48;
          const path = new Path([[x0 + ox, -60], [x0 + ox, H * 0.42], [x0 + ox + s * 70, H * 0.58], [x0 + ox + s * 260, H * 0.42], [x0 + ox + s * 420, -60]]);
          this.air('dive', this.sprite('dive'), path, i * 0.2, { speed: 190 });
        }
        return true;
      }
      case 'torpedo': {
        const y0 = r.range(H * 0.15, H * 0.4);
        const sx = s > 0 ? -60 : W + 60;
        for (let i = 0; i < Math.min(n, 4); i++) {
          const path = new Path([[sx, y0 + i * 40], [W / 2, y0 + i * 40 + 30 * s], [W - sx, y0 + i * 40 + 10]]);
          this.air('torpedo', this.sprite('torpedo'), path, i * 0.4, { speed: 170 });
        }
        return true;
      }
      case 'aces': {
        for (let i = 0; i < 2 + (this.n > 25 ? 1 : 0); i++) {
          const x0 = i % 2 ? W * 0.25 : W * 0.75;
          const u = this.air('ace', this.sprite('ace'), new Path([[x0, -60], [x0, 120]]), i * 0.6, { speed: 240 });
          u.chase = 6 + r.range(0, 3);
        }
        return true;
      }
      case 'bombers': {
        const m = Math.min(3, 1 + Math.floor(n / 3));
        for (let i = 0; i < m; i++) {
          const x0 = W * (m === 1 ? 0.5 : 0.25 + 0.5 * i / (m - 1));
          const path = new Path([[x0, -90], [x0 + s * 30, H * 0.4], [x0 - s * 20, H + 120]]);
          this.air('medium', this.sprite('medium'), path, i * 0.7, { speed: 80 });
        }
        const esc = new Path([[W / 2, -60], [W / 2, H * 0.3], [W / 2 + s * 150, H * 0.5], [W / 2 + s * 300, -100]]);
        for (let i = 0; i < 2; i++) this.air('fighter', this.sprite('fighter'), esc, 1 + i * 0.3, { ox: (i ? 1 : -1) * 40 });
        return true;
      }
      case 'heavy': {
        const m = this.n > 28 ? 2 : 1;
        for (let i = 0; i < m; i++) {
          const x0 = m === 1 ? W / 2 : W * (0.3 + 0.4 * i);
          const path = new Path([[x0, -130], [x0, H * 0.3], [x0 + s * 40, H + 160]]);
          this.air('heavy', this.sprite('heavy'), path, i * 1.2, { speed: 60 });
        }
        return true;
      }
      case 'jets': {
        for (let i = 0; i < Math.min(n, 4); i++) {
          const x0 = r.range(80, W - 80);
          const tx = clamp(this.player.x + r.range(-100, 100), 40, W - 40);
          const path = new Path([[x0, -60], [lerp(x0, tx, 0.6), H * 0.5], [tx + (tx - x0) * 0.4, H + 80]]);
          this.air('jet', this.sprite('jet'), path, i * 0.5, { speed: 380 });
        }
        return true;
      }
      case 'transport': {
        const y0 = r.range(H * 0.12, H * 0.3);
        const sx = s > 0 ? -70 : W + 70;
        this.air('transport', this.sprite('transport'), new Path([[sx, y0], [W / 2, y0 + 50], [W - sx, y0 + 20]]), 0, { speed: 75 });
        return true;
      }
      // ---------------- ground
      case 'tanks': case 'convoy': {
        const arch = type === 'tanks' ? (this.n > 15 && r.chance(0.35) ? 'heavytank' : 'tank') : 'truck';
        const m = type === 'tanks' ? Math.min(n, 5) : Math.min(n + 2, 7);
        const gy = this.gyOf(-40);
        if (this.terrain.hasRoad(gy) && !this.terrain.isWater(this.terrain.roadX(gy), gy)) {
          const dir = type === 'convoy' && r.chance(0.5) ? -1 : 1; // 1 = driving down the screen
          for (let i = 0; i < m; i++) {
            const g = gy + i * (arch === 'truck' ? 42 : 58);
            const x = this.terrain.roadX(g);
            if (this.terrain.isWater(x, g)) continue;
            this.ground(arch, x, this.H - (g - this.scroll), { road: true, dir });
          }
          return true;
        }
        const pts = this.landSpots(m, 26);
        if (pts.length < Math.min(2, m)) return false;
        for (const [x, y] of pts) this.ground(arch, x, y, { dir: 1 });
        return true;
      }
      case 'aa': case 'bunkers': case 'depot': {
        const list = type === 'aa' ? Array(Math.min(3, 1 + Math.ceil(n / 3))).fill('aa')
          : type === 'bunkers' ? ['bunker', 'artillery', 'artillery', 'bunker'].slice(0, 2 + Math.min(2, Math.floor(n / 4)))
            : ['depot', 'aa'];
        const pts = this.landSpots(list.length, 40);
        if (pts.length < list.length) return false;
        list.forEach((a, i) => this.ground(a, pts[i][0], pts[i][1], {}));
        return true;
      }
      case 'train': {
        const rails = this.terrain.rails(this.scroll + this.H + 10, this.scroll + this.H + 500);
        if (!rails.length) return this.wave('tanks', w, r);
        const gy = rails[0];
        const y = this.H - (gy - this.scroll);
        const dir = s;
        const cars = ['loco', 'railcar_box', 'railcar_tank', 'railcar_flat', 'railcar_box', 'railcar_tank', 'railcar_box'].slice(0, 3 + Math.min(4, Math.floor(n / 2)));
        cars.forEach((spr, i) => {
          const x = dir > 0 ? -40 - i * 52 : this.W + 40 + i * 52;
          const u = this.ground(i === 0 ? 'tank' : 'truck', x, y, { train: dir, sprite: spr });
          u.hp = u.maxHp = (i === 0 ? 16 : spr === 'railcar_tank' ? 6 : 8) * this.hpMul;
          u.score = i === 0 ? 600 : 250;
          u.weapon = i === 0 || spr === 'railcar_flat' ? { type: 'flak', n: 1, every: 3.2, speed: 0 } : null;
          u.big = spr === 'railcar_tank';
          u.turret = spr === 'railcar_flat' ? 'aagun_' + this.armyKey() : null;
        });
        return true;
      }
      // ---------------- naval
      case 'pt_boats': case 'barges': case 'destroyers': case 'shipping': case 'subs': case 'cruiser': {
        const list = type === 'pt_boats' ? Array(Math.min(n, 4)).fill('pt')
          : type === 'barges' ? Array(Math.min(n + 2, 8)).fill('barge')
            : type === 'destroyers' ? Array(this.n > 20 && n > 3 ? 2 : 1).fill('destroyer')
              : type === 'shipping' ? ['cargo', 'destroyer'].concat(n > 4 ? ['cargo'] : [])
                : type === 'subs' ? ['sub', 'sub'] : ['cruiser'];
        let placed = 0;
        for (const a of list) {
          const len = (Sprites.def(this.R[a]).h || 40);
          const spot = this.waterSpot(len, 36);
          if (!spot) continue;
          const heading = a === 'barge' ? Math.PI / 2 : a === 'pt' ? r.range(0, TAU) : r.chance(0.5) ? -Math.PI / 2 + r.range(-0.4, 0.4) : Math.PI / 2 + r.range(-0.4, 0.4);
          this.naval(a, spot[0], spot[1], heading);
          placed++;
        }
        return placed > 0;
      }
    }
    return false;
  }

  armyKey() { return this.C.enemy === 'jp' ? 'jp' : this.C.enemy === 'de' ? 'de' : 'us'; }

  /** Up to n land positions above the view, at least gap apart. */
  landSpots(n, gap) {
    const out = [];
    for (let tries = 0; tries < 60 && out.length < n; tries++) {
      const x = this.r.range(40, this.W - 40), y = -30 - this.r.range(0, 220);
      const gy = this.gyOf(y);
      if (this.terrain.score(x, gy) < 0.35) continue;
      if (this.terrain.hasRoad(gy) && Math.abs(this.terrain.roadX(gy) - x) < 20) continue;
      if (out.some(([a, b]) => dist2(a, b, x, y) < gap * gap)) continue;
      out.push([x, y]);
    }
    return out;
  }

  /** A water position above the view where a ship of length len fits. */
  waterSpot(len, gap) {
    for (let tries = 0; tries < 40; tries++) {
      const x = this.r.range(50, this.W - 50), y = -len / 2 - 20 - this.r.range(0, 200);
      const gy = this.gyOf(y);
      let ok = true;
      for (const k of [-0.6, 0, 0.6]) for (const kx of [-18, 0, 18]) if (this.terrain.score(x + kx, gy + k * len) > -0.15) ok = false;
      if (!ok) continue;
      if (this.units.some((u) => u.kind === 'naval' && !u.dead && dist2(u.x, u.y, x, y) < (len + gap) * (len + gap) * 0.5)) continue;
      return [x, y];
    }
    return null;
  }

  // ------------------------------------------------------------------ unit factories

  base(arch, spr) {
    const U = UNITS[arch];
    const u = {
      arch, kind: U.kind, sprite: spr, x: 0, y: 0, a: Math.PI / 2, hp: U.hp * this.hpMul, maxHp: U.hp * this.hpMul, r: U.r,
      score: U.score, weapon: U.weapon, drops: !!U.drops, fireT: 0.35 + this.r.range(0, 0.9), hitT: 0, t: 0, dead: false,
      turrets: null, big: arch === 'medium' || arch === 'heavy' || arch === 'transport',
    };
    this.units.push(u);
    return u;
  }

  air(arch, spr, path, delay, o = {}) {
    const u = this.base(arch, spr);
    u.path = path; u.d = 0; u.delay = delay; u.speed = (o.speed || UNITS[arch].speed); u.ox = o.ox || 0; u.oy = o.oy || 0;
    u.group = o.group || null;
    if (u.group) u.drops = false;
    const p0 = path.at(0);
    u.x = p0.x + u.ox; u.y = p0.y + u.oy; u.a = p0.a;
    u.props = Sprites.def(spr).props || [];
    u.spin = this.r.range(0, TAU);
    return u;
  }

  ground(arch, x, y, o = {}) {
    const army = this.armyKey();
    const spr = o.sprite || this.R[arch] || arch;
    const u = this.base(arch, spr);
    u.x = x; u.y = y;
    u.road = !!o.road; u.dir = o.dir || 1; u.train = o.train || 0;
    u.a = u.train ? (u.train > 0 ? 0 : Math.PI) : u.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (!u.road && !u.train && (arch === 'tank' || arch === 'heavytank' || arch === 'truck')) u.a = Math.PI / 2 + this.r.range(-0.6, 0.6);
    if (arch === 'tank') u.turret = 'tturret_' + army;
    if (arch === 'heavytank') u.turret = army === 'de' ? 'tturret_tiger' : 'tturret_' + army;
    if (arch === 'aa') u.turret = 'aagun_' + army;
    if (arch === 'artillery') u.turret = 'agun_' + army;
    if (arch === 'depot') u.sprite = 'depot';
    if (arch === 'bunker') u.sprite = 'bunker';
    u.ta = Math.PI / 2;
    return u;
  }

  naval(arch, x, y, heading) {
    const spr = this.R[arch];
    const u = this.base(arch, spr);
    u.x = x; u.y = y; u.a = heading;
    const d = Sprites.def(spr);
    u.len = d.h; u.beam = d.w;
    u.mounts = (d.mounts || []).map((m) => ({ x: m.x, y: m.y, t: m.t, sprite: `nt_${m.t}_${d.navy}`, a: -Math.PI / 2, fireT: this.r.range(0.5, 2) }));
    u.stacks = d.stacks || [];
    if (arch === 'sub') { u.subT = this.r.range(2, 5); u.submerged = false; }
    return u;
  }

  // ------------------------------------------------------------------ units

  updateUnits(dt, dy) {
    const P = this.player;
    for (const u of this.units) {
      if (u.dead) {
        if (u.dying != null) this.updateDying(u, dt, dy);
        continue;
      }
      u.t += dt;
      u.hitT = Math.max(0, u.hitT - dt);
      if (u.kind === 'air') this.moveAir(u, dt);
      else if (u.kind === 'ground') this.moveGround(u, dt, dy);
      else this.moveNaval(u, dt, dy);
      if (u.dead) continue;

      // firing
      const onScreen = u.y > 8 && u.y < this.H - 30 && u.x > 0 && u.x < this.W;
      if (u.weapon && onScreen && P.alive && this.phase !== 'clear' && !u.submerged) {
        u.fireT -= dt * this.fireMul;
        if (u.fireT <= 0) {
          u.fireT = u.weapon.every * this.r.range(0.8, 1.25);
          this.enemyFire(u);
        }
      }
      // naval turrets track the player
      if (u.mounts) for (const m of u.mounts) {
        const [mx, my] = this.mountPos(u, m);
        m.a = turnTo(m.a, angleTo(mx, my, P.x, P.y), dt * 1.5);
      }
      if (u.turret) {
        const want = angleTo(u.x, u.y, P.x, P.y);
        u.ta = turnTo(u.ta, want, dt * 2);
      }
      // collisions with the player's plane
      if (u.kind === 'air' && P.alive && P.rollT <= 0 && dist2(u.x, u.y, P.x, P.y) < (u.r * 0.7 + PLAYER_R + 4) ** 2) {
        if (this.damagePlayer(30, (u.x + P.x) / 2, (u.y + P.y) / 2)) this.hurt(u, 12, true);
      }
      // smoke from damaged units
      if (u.hp < u.maxHp * 0.5 && this.r.chance(dt * (u.big ? 14 : 7))) this.fx.trail(u.x + this.r.range(-u.r / 2, u.r / 2), u.y, true, u.kind === 'air' ? 1 : 0, u.big ? 9 : 6);
    }
    // wingmen are hit by colliding planes too
    this.units = this.units.filter((u) => !(u.dead && u.dying == null) && !u.gone);
  }

  moveAir(u, dt) {
    if (u.delay > 0) { u.delay -= dt; u.x = -999; return; }
    if (u.chase > 0) {
      // aces turn towards the player, then leave
      u.chase -= dt;
      const P = this.player;
      const want = angleTo(u.x, u.y, P.x, P.y - 120);
      u.a = turnTo(u.a, want, dt * 2.4);
      u.x += Math.cos(u.a) * u.speed * dt; u.y += Math.sin(u.a) * u.speed * dt;
      if (u.chase <= 0) u.path = new Path([[u.x, u.y], [u.x + Math.cos(u.a) * 120, u.y + Math.sin(u.a) * 120], [u.x < this.W / 2 ? -100 : this.W + 100, -100]]), u.d = 0, u.ox = u.oy = 0;
      return;
    }
    u.d += u.speed * dt;
    if (u.d >= u.path.length) { u.gone = true; u.dead = true; return; }
    const p = u.path.at(u.d);
    u.x = p.x + u.ox; u.y = p.y + u.oy; u.a = p.a;
    u.spin += dt * 50;
  }

  moveGround(u, dt, dy) {
    u.y += dy;
    if (u.train) {
      u.x += u.train * 48 * dt;
      if ((u.train > 0 && u.x > this.W + 400) || (u.train < 0 && u.x < -400)) { u.gone = u.dead = true; }
    } else if (u.road) {
      const sp = (u.arch === 'truck' ? 46 : 20) * u.dir;
      u.y += sp * dt;
      const gy = this.gyOf(u.y);
      const nx = this.terrain.roadX(gy);
      const ahead = this.terrain.roadX(gy - u.dir * 10);
      u.x = nx;
      u.a = Math.atan2(u.dir * 10, ahead - nx) ;
    } else if (u.arch === 'tank' || u.arch === 'heavytank' || u.arch === 'truck') {
      const sp = UNITS[u.arch].speed;
      const nx = u.x + Math.cos(u.a) * sp * dt, ny = u.y + Math.sin(u.a) * sp * dt;
      if (this.terrain.score(nx, this.gyOf(ny)) > 0.2) { u.x = nx; u.y = ny; } else u.a += 0.8;
    }
    if (u.y > this.H + 80) u.gone = u.dead = true;
  }

  moveNaval(u, dt, dy) {
    u.y += dy;
    const sp = UNITS[u.arch].speed;
    const nx = u.x + Math.cos(u.a) * sp * dt, ny = u.y + Math.sin(u.a) * sp * dt;
    const bowX = nx + Math.cos(u.a) * u.len * 0.5, bowY = ny + Math.sin(u.a) * u.len * 0.5;
    if (this.terrain.score(bowX, this.gyOf(bowY)) < -0.1 && bowX > -60 && bowX < this.W + 60) { u.x = nx; u.y = ny; }
    else u.a += dt * 0.8 * (u.arch === 'pt' ? 3 : 1);
    if (u.arch === 'pt') u.a += Math.sin(u.t * 0.7 + u.x) * dt * 0.6;
    // wake
    if (!u.submerged && this.r.chance(dt * (u.arch === 'pt' ? 30 : 16))) {
      const sx = u.x - Math.cos(u.a) * u.len * 0.45, sy = u.y - Math.sin(u.a) * u.len * 0.45;
      this.fx.wake(sx, sy, u.beam * 0.8, u.a);
    }
    if (u.arch === 'pt' && this.r.chance(dt * 20)) this.fx.wake(u.x - Math.cos(u.a) * u.len * 0.3, u.y - Math.sin(u.a) * u.len * 0.3, 10, u.a);
    // funnel smoke
    for (const s of u.stacks) if (this.r.chance(dt * 4)) {
      const [sx, sy] = this.localToWorld(u, s.x, s.y);
      this.fx.add({ kind: 'smoke', x: sx, y: sy, vx: 10, vy: 6, size: 4, grow: 10, life: 2, layer: 0, a: 0.35, var: 0, light: false });
    }
    if (u.arch === 'sub') {
      u.subT -= dt;
      if (u.subT <= 0) { u.submerged = !u.submerged; u.subT = u.submerged ? 2.5 : this.r.range(3, 5); if (!u.submerged) this.fx.splash(u.x, u.y, 0.7); }
    }
    if (u.y > this.H + u.len) u.gone = u.dead = true;
  }

  localToWorld(u, lx, ly) {
    const rot = u.a + Math.PI / 2;
    const c = Math.cos(rot), s = Math.sin(rot);
    return [u.x + lx * c - ly * s, u.y + lx * s + ly * c];
  }
  mountPos(u, m) { return this.localToWorld(u, m.x, m.y); }

  // ------------------------------------------------------------------ enemy fire

  aimAt(x, y, speed) {
    const P = this.player;
    const d = Math.hypot(P.x - x, P.y - y);
    const t = d / (speed * this.bulletMul);
    const lead = this.D.aim;
    return angleTo(x, y, P.x + P.vx * t * lead, P.y + P.vy * t * lead);
  }

  shoot(x, y, a, speed, o = {}) {
    speed *= this.bulletMul;
    this.eb.push(Object.assign({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, r: 4, dmg: 10, t: 0, kind: 'b' }, o));
  }

  enemyFire(u) {
    const w = u.weapon;
    const P = this.player;
    switch (w.type) {
      case 'aimed': {
        const a = this.aimAt(u.x, u.y, w.speed);
        for (let i = 0; i < w.n; i++) this.shoot(u.x, u.y, a + (i - (w.n - 1) / 2) * 0.08, w.speed);
        this.sfx('enemyShoot', u.x, 0.4);
        break;
      }
      case 'burst': {
        const a = this.aimAt(u.x, u.y, w.speed);
        for (let i = 0; i < w.n; i++) this.shoot(u.x, u.y, a, w.speed * (1 - i * 0.08));
        this.sfx('enemyShoot', u.x, 0.4);
        break;
      }
      case 'spread': {
        const a = this.aimAt(u.x, u.y, w.speed);
        for (let i = 0; i < w.n; i++) this.shoot(u.x, u.y, a + (i - (w.n - 1) / 2) * 0.22, w.speed);
        this.sfx('enemyShoot', u.x, 0.4);
        break;
      }
      case 'shell': {
        const a = u.ta;
        const mx = u.x + Math.cos(a) * 16, my = u.y + Math.sin(a) * 16;
        for (let i = 0; i < w.n; i++) this.shoot(mx, my, a + (i - (w.n - 1) / 2) * 0.12, w.speed, { r: 5, dmg: 16, kind: 'shell' });
        this.fx.muzzle(mx, my, 1.4);
        this.sfx('shootHeavy', u.x, 0.35);
        break;
      }
      case 'flak': {
        const t = 1.1;
        this.flaks.push({ x: P.x + P.vx * t * this.D.aim * 0.8 + this.r.range(-30, 30), y: P.y + P.vy * t * this.D.aim * 0.8 + this.r.range(-30, 30), t: 0, dur: t, r: 34, dmg: 18 });
        if (u.turret) this.fx.muzzle(u.x + Math.cos(u.ta) * 14, u.y + Math.sin(u.ta) * 14, 1.2);
        break;
      }
      case 'turrets': {
        if (u.mounts && u.mounts.length) {
          for (const m of u.mounts) {
            const [mx, my] = this.mountPos(u, m);
            if (m.t === 'l') this.shoot(mx, my, m.a, 205, { r: 6, dmg: 18, kind: 'shell' });
            else if (m.t === 'm') { this.shoot(mx, my, m.a - 0.05, 255); this.shoot(mx, my, m.a + 0.05, 255); }
            else this.shoot(mx, my, this.aimAt(mx, my, 290), 290, { r: 3 });
          }
          this.sfx('shootHeavy', u.x, 0.35);
        } else {
          // bomber gunners: from wing tips and tail
          const d = Sprites.def(u.sprite);
          const spots = [[0, d.len * 0.4], [-d.span * 0.25, 0], [d.span * 0.25, 0], [0, -d.len * 0.2]].slice(0, w.n);
          for (const [lx, ly] of spots) {
            const [x, y] = this.localToWorld(u, lx, ly);
            this.shoot(x, y, this.aimAt(x, y, w.speed), w.speed);
          }
          this.sfx('enemyShoot', u.x, 0.4);
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------------ damage and death

  /** Damage unit u; returns true if it died. */
  hurt(u, dmg, collision = false) {
    if (u.dead || u.submerged) return false;
    u.hp -= dmg;
    u.hitT = 0.08;
    if (u.hp > 0) return false;
    this.killUnit(u, collision);
    return true;
  }

  killUnit(u, collision) {
    u.dead = true;
    const big = u.big || u.arch === 'destroyer' || u.arch === 'cruiser' || u.arch === 'cargo';
    if (u.kind === 'air') {
      this.stats.air++;
      if (big) { u.dying = 1.3; this.fx.explode(u.x, u.y, 1.5); this.sfx('explodeBig', u.x); }
      else { this.fx.explode(u.x, u.y, 1); this.sfx('explodeSmall', u.x); }
    } else if (u.kind === 'ground') {
      this.stats.ground++;
      const s = u.arch === 'depot' || u.big ? 2.6 : u.arch === 'bunker' ? 2 : 1.3;
      this.fx.explode(u.x, u.y, s, 0, { dust: true });
      this.fx.decals.push({ x: u.x, y: u.y, r: 16 + s * 6, a: 0, kind: 'scorch' });
      this.sfx(s > 2 ? 'explodeBig' : 'bombHit', u.x);
      if (u.arch === 'depot' || u.big) { this.shake = Math.max(this.shake, 8); for (let i = 0; i < 6; i++) this.fx.add({ kind: 'fire', x: u.x + this.r.range(-14, 14), y: u.y + this.r.range(-14, 14), size: 18, grow: -6, life: 1.6, layer: 0 }); }
    } else {
      this.stats.naval++;
      u.dying = big ? 2.4 : 1.2;
      this.fx.explode(u.x, u.y, big ? 3 : 1.4, 0);
      this.fx.splash(u.x, u.y, big ? 1.6 : 0.8);
      this.sfx('explodeBig', u.x);
      if (big) this.shake = Math.max(this.shake, 8);
    }
    this.stats.kills++;
    this.combo.n++; this.combo.t = 2.2; this.combo.best = Math.max(this.combo.best, this.combo.n);
    this.addScore(u.score, u.x, u.y - 10);
    // drops
    if (u.group) {
      u.group.killed++; u.group.x = u.x; u.group.y = u.y;
      if (u.group.killed >= u.group.n) { this.dropPickup(u.x, u.y, this.r.chance(0.3) ? 'pow' : null); this.fx.text(u.x, u.y - 30, N_('SQUADRON BONUS'), '#ff7a6a', 16); this.addScore(1500, null, null, false); }
    } else if (u.drops) this.dropPickup(u.x, u.y);
    else if (this.r.chance(0.035)) this.dropPickup(u.x, u.y, 'medal');
    if (!this.demo && !collision) this.emit('kill', u);
  }

  updateDying(u, dt, dy) {
    u.dying -= dt;
    if (u.kind === 'air') {
      u.a += dt * 1.6;
      u.x += Math.cos(u.a) * 40 * dt; u.y += (Math.sin(u.a) * 40 + 30) * dt;
      u.fall = (u.fall || 1) - dt * 0.25;
      if (this.r.chance(dt * 40)) this.fx.fireTrail(u.x + this.r.range(-u.r / 2, u.r / 2), u.y);
      if (this.r.chance(dt * 30)) this.fx.trail(u.x, u.y, true, 1, 10);
      if (u.dying <= 0) { this.fx.explode(u.x, u.y, 2, 0); this.fx.groundHit(u.x, u.y, this.waterAt(u.x, u.y), 50); this.sfx('explodeBig', u.x, 0.7); u.dying = null; u.gone = true; }
    } else {
      u.y += dy;
      u.sink = (u.sink || 0) + dt / 2.4;
      if (this.r.chance(dt * 12)) this.fx.add({ kind: 'fire', x: u.x + this.r.range(-u.beam / 2, u.beam / 2), y: u.y + this.r.range(-u.len / 3, u.len / 3), size: 10, grow: -4, life: 0.8, layer: 0 });
      if (this.r.chance(dt * 10)) this.fx.trail(u.x, u.y, true, 0, 12);
      if (u.dying <= 0) { u.dying = null; u.gone = true; this.fx.splash(u.x, u.y, 1.2); }
    }
  }

  dropPickup(x, y, type) {
    if (!type) type = this.r.weighted([['pow', 18], ['repair', 28], ['rocket', 13], ['wing', 9], ['shield', 10], ['medal', 14], ['life', 2]]);
    this.pickups.push({ x, y, type, t: 0, vy: 45 });
  }

  updatePickups(dt, dy) {
    const P = this.player;
    for (const k of this.pickups) {
      k.t += dt;
      k.y += k.vy * dt;
      k.x += Math.sin(k.t * 2.4) * 30 * dt;
      if (P.alive && dist2(k.x, k.y, P.x, P.y) < 110 * 110) { const a = angleTo(k.x, k.y, P.x, P.y); k.x += Math.cos(a) * 160 * dt; k.y += Math.sin(a) * 160 * dt; }
      if (P.alive && dist2(k.x, k.y, P.x, P.y) < 30 * 30) { this.collect(k); k.dead = true; }
      if (k.y > this.H + 40) k.dead = true;
    }
    this.pickups = this.pickups.filter((k) => !k.dead);
  }

  collect(k) {
    const P = this.player;
    const name = POWERUPS[k.type].name;
    switch (k.type) {
      case 'pow':
        if (P.power < 5) { P.power++; this.run.power = P.power; this.fx.text(P.x, P.y - 40, N_('POWER UP'), '#ffcf3a', 16); }
        else this.addScore(2000, P.x, P.y - 40);
        this.sfx('powerup', P.x); break;
      case 'repair': P.hp = Math.min(P.maxHp, P.hp + P.maxHp * 0.45); this.fx.text(P.x, P.y - 40, N_('REPAIRED'), '#4ee38a', 16); this.sfx('repair', P.x); break;
      case 'rocket': P.rockets = Math.min(9, P.rockets + 1); this.run.rockets = P.rockets; this.fx.text(P.x, P.y - 40, N_('+1 ROCKETS'), '#ff6a3d', 16); this.sfx('powerup', P.x); break;
      case 'wing':
        this.wingmen = [-1, 1].map((side) => ({ side, x: P.x + side * 120, y: P.y + 120, t: 25, hp: 3 }));
        this.fx.text(P.x, P.y - 40, N_('WINGMEN'), '#59c7ff', 16); this.sfx('powerup', P.x); break;
      case 'shield': P.shieldT = 12; this.fx.text(P.x, P.y - 40, N_('ARMOUR'), '#b88cff', 16); this.sfx('powerup', P.x); break;
      case 'life': this.run.lives = Math.min(9, this.run.lives + 1); this.fx.text(P.x, P.y - 40, N_('1UP'), '#ff5fb8', 18); this.sfx('extraLife', P.x); break;
      case 'medal': this.stats.medals++; this.addScore(500 + 250 * Math.min(8, this.stats.medals), P.x, P.y - 40); this.sfx('medal', P.x); break;
    }
    this.emit('pickup', { type: k.type, name });
  }

  // ------------------------------------------------------------------ bullets, bombs, flak, rockets

  updateBullets(dt, dy) {
    const P = this.player, W = this.W, H = this.H;
    // player bullets
    for (const b of this.pb) {
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      if (b.y < -20 || b.life <= 0) { b.dead = true; continue; }
      // boss parts first
      if (this.boss && !this.boss.dead && this.boss.y > -this.boss.h / 2 + 30 && this.bossHit(b)) continue;
      for (const u of this.units) {
        if (u.dead || u.submerged) continue;
        if (u.kind === 'air' && u.delay > 0) continue;
        const rr = (u.r + b.r);
        if (dist2(u.x, u.y, b.x, b.y) < rr * rr) {
          const dmg = u.kind === 'air' ? b.dmg : b.dmg * 0.5;
          b.dead = true;
          this.stats.hits++;
          this.fx.hit(b.x, b.y, u.kind === 'air' ? 1 : 0);
          if (!this.hurt(u, dmg)) this.sfx('hit', u.x, 0.35);
          break;
        }
      }
    }
    this.pb = this.pb.filter((b) => !b.dead);

    // bombs
    for (const b of this.bombs) {
      b.t += dt;
      b.ty += dy;
      const k = Math.min(1, b.t / b.dur);
      b.x = lerp(b.sx, b.tx, k); b.y = lerp(b.sy, b.ty, k);
      if (k >= 1) { b.dead = true; this.bombHit(b.tx, b.ty); }
    }
    this.bombs = this.bombs.filter((b) => !b.dead);

    // rockets (special)
    for (const r of this.rockets) {
      r.t += dt;
      if (!r.target || r.target.dead || r.target.gone) r.target = this.nearestTarget(r.x, r.y);
      if (r.t > 0.18 && r.target) r.a = turnTo(r.a, angleTo(r.x, r.y, r.target.x, r.target.y), dt * 6);
      r.v = Math.min(720, r.v + dt * 900);
      r.x += Math.cos(r.a) * r.v * dt; r.y += Math.sin(r.a) * r.v * dt;
      if (this.r.chance(dt * 60)) this.fx.trail(r.x, r.y, false, 1, 4);
      let hit = false;
      if (r.target && dist2(r.x, r.y, r.target.x, r.target.y) < (r.target.r + 6) ** 2) hit = true;
      if (this.boss && !this.boss.dead) for (const p of this.boss.parts) if (!p.dead && dist2(r.x, r.y, ...this.partPos(p)) < (p.r + 8) ** 2) { hit = true; this.hurtPart(p, r.dmg); break; }
      if (hit || r.t > 3 || r.y < -40 || r.x < -40 || r.x > W + 40 || r.y > H + 40) {
        r.dead = true;
        if (hit) {
          this.fx.explode(r.x, r.y, 0.8);
          if (r.target && !r.target.boss) this.hurt(r.target, r.dmg);
          this.sfx('explodeSmall', r.x, 0.4);
        }
      }
    }
    this.rockets = this.rockets.filter((r) => !r.dead);

    // enemy bullets
    for (const b of this.eb) {
      b.t += dt;
      if (b.warn > 0) {
        // telegraphed heavy shell: waits on its line, then fires
        b.warn -= dt;
        if (b.warn <= 0) { b.vx = Math.cos(b.a) * b.speed; b.vy = Math.sin(b.a) * b.speed; this.shake = Math.max(this.shake, 6); this.sfx('explodeBig', b.x, 0.6); }
        continue;
      }
      if (b.homing && b.t < 3.5) { const a = turnTo(Math.atan2(b.vy, b.vx), angleTo(b.x, b.y, P.x, P.y), dt * 1.4); const v = Math.hypot(b.vx, b.vy); b.vx = Math.cos(a) * v; b.vy = Math.sin(a) * v; if (this.r.chance(dt * 30)) this.fx.trail(b.x, b.y, false, 1, 3); }
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (b.x < -30 || b.x > W + 30 || b.y < -40 || b.y > H + 30 || b.t > 8) { b.dead = true; continue; }
      if (P.alive && dist2(b.x, b.y, P.x, P.y) < (b.r + PLAYER_R) ** 2) {
        if (this.damagePlayer(b.dmg, b.x, b.y)) { b.dead = true; continue; }
      }
      for (const w of this.wingmen) if (!w.inv && dist2(b.x, b.y, w.x, w.y) < (b.r + 8) ** 2) { w.hp--; w.inv = 0.5; b.dead = true; this.fx.hit(b.x, b.y); if (w.hp <= 0) this.fx.explode(w.x, w.y, 1); }
      // homing rockets can be shot down
      if (b.homing) for (const pb of this.pb) if (!pb.dead && dist2(pb.x, pb.y, b.x, b.y) < 100) { b.dead = pb.dead = true; this.fx.explode(b.x, b.y, 0.5); this.addScore(50, b.x, b.y); break; }
    }
    this.eb = this.eb.filter((b) => !b.dead);

    // flak: a warning marker, then a burst
    for (const f of this.flaks) {
      f.t += dt;
      if (f.t >= f.dur) {
        f.dead = true;
        this.fx.flak(f.x, f.y);
        this.sfx('flak', f.x, 0.6);
        if (P.alive && dist2(f.x, f.y, P.x, P.y) < (f.r + PLAYER_R) ** 2) this.damagePlayer(f.dmg, P.x, P.y);
        for (const w of this.wingmen) if (dist2(f.x, f.y, w.x, w.y) < f.r * f.r) w.hp--;
      }
    }
    this.flaks = this.flaks.filter((f) => !f.dead);
  }

  nearestTarget(x, y) {
    let best = null, bd = 1e12;
    for (const u of this.units) {
      if (u.dead || u.submerged || u.y < -10 || u.y > this.H || (u.kind === 'air' && u.delay > 0)) continue;
      const d = dist2(x, y, u.x, u.y) * (u.kind === 'air' ? 1 : 1.6);
      if (d < bd) { bd = d; best = u; }
    }
    if (!best && this.boss && !this.boss.dead) {
      const parts = this.boss.parts.filter((p) => !p.dead && (!p.core || this.boss.coreOpen));
      if (parts.length) { const p = parts[(Math.random() * parts.length) | 0]; const [px, py] = this.partPos(p); return { x: px, y: py, r: p.r, boss: true, dead: false }; }
    }
    return best;
  }

  bombHit(x, y) {
    const R = 46 * this.plane.bombPower;
    const water = this.waterAt(x, y);
    this.fx.groundHit(x, y, water, R);
    this.shake = Math.max(this.shake, 3);
    this.sfx(water ? 'splash' : 'bombHit', x, 0.8);
    const dmg = 13 * this.player.strength * this.plane.bombPower;
    for (const u of this.units) {
      if (u.dead || u.kind === 'air' || u.submerged) continue;
      const d = Math.sqrt(dist2(u.x, u.y, x, y)) - u.r * (u.kind === 'naval' ? 1.6 : 1);
      if (d < R) this.hurt(u, dmg * (d < R * 0.5 ? 1 : 0.6));
    }
    if (this.boss && !this.boss.dead && this.boss.def.kind !== 'air') {
      for (const p of this.boss.parts) {
        if (p.dead) continue;
        const [px, py] = this.partPos(p);
        if (dist2(px, py, x, y) < (R + p.r) ** 2) this.hurtPart(p, dmg * 0.8);
      }
    }
  }

  // ------------------------------------------------------------------ boss

  spawnBoss() {
    const def = bossDef(this.L.boss);
    const sd = Sprites.def(def.sprite);
    const tier = Math.max(1, Math.round(this.n / 10));
    const hpMul = [1, 1, 1.5, 2.1, 3.0][tier] * this.D.enemyHp * (def.mega ? 1.25 : 1);
    const parts = def.parts.map((p) => Object.assign({}, p, { hp: p.hp * hpMul, maxHp: p.hp * hpMul, a: Math.PI / 2, fireT: 1 + Math.random() * 2, dead: false, hitT: 0, burst: 0 }));
    this.boss = {
      def, sprite: def.sprite, w: sd.w, h: sd.h, x: this.W / 2, y: -sd.h / 2 - 30, t: 0, parts, tier,
      targetY: def.kind === 'air' ? Math.min(sd.h * 0.5 + 40, this.H * 0.32) : Math.min(sd.h * 0.5 + 20, this.H * 0.42),
      coreOpen: false, phase: 1, dead: false, deadT: 0, spiralA: 0, enter: true,
      props: sd.props || [], spin: 0,
    };
    this.boss.total = parts.reduce((s, p) => s + p.maxHp, 0);
    this.emit('boss', { name: this.L.bossName, mega: !!def.mega });
  }

  partPos(p) {
    const B = this.boss;
    return [B.x + p.x, B.y + p.y];
  }

  bossHp() {
    const B = this.boss;
    if (!B) return 0;
    return B.parts.reduce((s, p) => s + Math.max(0, p.hp), 0) / B.total;
  }

  bossHit(b) {
    const B = this.boss;
    for (const p of B.parts) {
      if (p.dead) continue;
      const [px, py] = this.partPos(p);
      if (dist2(px, py, b.x, b.y) < (p.r + b.r) ** 2) {
        if (p.core && !B.coreOpen) {
          // the armoured core: bullets glance off it and fly on to the parts behind
          if (!b.glanced) { b.glanced = true; this.fx.hit(b.x, b.y, 0.6, 'blue'); this.sfx('shieldHit', b.x, 0.12); }
          continue;
        }
        b.dead = true;
        this.stats.hits++;
        this.fx.hit(b.x, b.y, 1);
        this.hurtPart(p, b.dmg);
        this.sfx('hit', b.x, 0.3);
        return true;
      }
    }
    // the hull of an aircraft boss soaks up bullets
    if (B.def.kind === 'air') {
      const d = Sprites.def(B.sprite);
      const lx = b.x - B.x, ly = b.y - B.y;
      const inFuselage = Math.abs(lx) < d.fw * 0.6 && Math.abs(ly) < d.len / 2;
      const inWing = Math.abs(lx) < d.span / 2 && ly > d.wingY && ly < d.wingY + d.chord + d.sweep;
      // bullets lined up with a live part fly on to it (it sits on top of the hull)
      const lined = B.parts.some((p) => !p.dead && Math.abs(lx - p.x) < p.r && ly > p.y);
      if ((inFuselage || inWing) && !lined) { b.dead = true; this.fx.hit(b.x, b.y, 1); return true; }
    }
    return false;
  }

  hurtPart(p, dmg) {
    const B = this.boss;
    if (p.dead || (p.core && !B.coreOpen)) return;
    p.hp -= dmg;
    p.hitT = 0.07;
    if (p.hp > 0) return;
    p.dead = true;
    const [px, py] = this.partPos(p);
    this.fx.explode(px, py, p.core ? 4 : 1.8, B.def.kind === 'air' ? 1 : 0);
    this.shake = Math.max(this.shake, p.core ? 16 : 7);
    this.sfx('explodeBig', px);
    this.addScore(p.core ? 3000 * B.tier : 600 * B.tier, px, py);
    const others = B.parts.filter((q) => !q.core);
    const down = others.filter((q) => q.dead).length;
    if (!B.coreOpen && down >= Math.ceil(others.length * 0.6)) {
      B.coreOpen = true; B.phase = 2;
      this.message_(() => tr('CORE EXPOSED'), () => tr('Hit the weak point!'), 2, '#ffcf3a');
      this.sfx('alarm', B.x, 0.5);
    }
    if (p.core) this.killBoss();
  }

  killBoss() {
    const B = this.boss;
    B.dead = true; B.deadT = 0;
    for (const p of B.parts) p.dead = true;
    this.eb.length = 0; this.flaks.length = 0;
    this.addScore(5000 * B.tier * (B.def.mega ? 3 : 1), B.x, B.y);
    this.stats.kills++;
    this.sfx('explodeHuge', B.x);
    this.shake = 20;
    this.flashT = 0.4;
    if (!this.demo) this.emit('bossdown', { name: this.L.bossName });
  }

  updateBoss(dt, dy) {
    const B = this.boss, P = this.player;
    B.t += dt;
    B.spin += dt * 40;
    if (B.dead) {
      B.deadT += dt;
      if (B.def.kind === 'air') { B.y += 30 * dt; B.x += Math.sin(B.deadT * 2) * 20 * dt; } else B.y += dy * 0.5;
      if (this.r.chance(dt * 14) && B.deadT < 2.6) {
        const x = B.x + this.r.range(-B.w * 0.4, B.w * 0.4), y = B.y + this.r.range(-B.h * 0.4, B.h * 0.4);
        this.fx.explode(x, y, this.r.range(1.5, 3.5), B.def.kind === 'air' ? 1 : 0);
        this.sfx('explodeBig', x, 0.5);
        this.shake = Math.max(this.shake, 8);
      }
      if (B.deadT > 2.4 && !B.finalBoom) { B.finalBoom = true; this.fx.explode(B.x, B.y, 7, 1); this.flashT = 0.5; this.shake = 24; }
      return;
    }
    // movement
    if (B.enter) {
      B.y = lerp(B.y, B.targetY, 1 - Math.exp(-dt * 0.8));
      if (Math.abs(B.y - B.targetY) < 4) B.enter = false;
    } else {
      const amp = Math.max(0, (this.W - B.w) / 2 - 10) + 50;
      B.x = this.W / 2 + Math.sin(B.t * 0.32) * Math.min(amp, 140);
      B.y = B.targetY + Math.sin(B.t * 0.5) * 16;
    }
    if (B.def.kind === 'naval' && this.r.chance(dt * 25)) this.fx.wake(B.x + this.r.range(-B.w * 0.3, B.w * 0.3), B.y + B.h * 0.45, B.w * 0.6);
    // the core gets angrier
    const coreP = B.parts.find((p) => p.core);
    if (B.def.mega && B.coreOpen && coreP && coreP.hp < coreP.maxHp * 0.5 && B.phase < 3) {
      B.phase = 3; this.message_(() => tr('FINAL FURY'), null, 1.8, '#ff4a3a'); this.sfx('alarm');
    }
    const rage = B.phase === 3 ? 1.6 : B.phase === 2 ? 1.25 : 1;
    if (B.y < 0 || P.alive === false || this.phase !== 'boss') return;
    for (const p of B.parts) {
      if (p.dead) continue;
      p.hitT = Math.max(0, p.hitT - dt);
      const [px, py] = this.partPos(p);
      p.a = turnTo(p.a, angleTo(px, py, P.x, P.y), dt * 1.8);
      if (!p.w || (p.core && !B.coreOpen && p.w !== 'ring')) continue;
      if (p.core && !B.coreOpen) continue;
      p.fireT -= dt * this.fireMul * rage;
      if (p.burst > 0) {
        p.burstT -= dt;
        if (p.burstT <= 0) { p.burst--; p.burstT = 0.08; this.shoot(px, py, this.aimAt(px, py, 280), 280, { r: 3.5 }); }
      }
      if (p.fireT <= 0) {
        p.fireT = BOSS_WEAPONS[p.w] * this.r.range(0.85, 1.2);
        this.bossWeapon(p, px, py);
      }
    }
    // engines: dead engines smoke
    for (const p of B.parts) if (p.engine && p.dead && this.r.chance(dt * 12)) { const [px, py] = this.partPos(p); this.fx.trail(px, py, true, 1, 10); if (this.r.chance(0.3)) this.fx.fireTrail(px, py); }
  }

  bossWeapon(p, x, y) {
    const B = this.boss, P = this.player;
    switch (p.w) {
      case 'shell3': {
        const a = p.a;
        for (let i = -1; i <= 1; i++) this.shoot(x + Math.cos(a) * 18, y + Math.sin(a) * 18, a + i * 0.14, 165, { r: 6, dmg: 18, kind: 'shell' });
        this.fx.muzzle(x + Math.cos(a) * 20, y + Math.sin(a) * 20, 2);
        this.sfx('shootHeavy', x, 0.5);
        break;
      }
      case 'aimed2': {
        const a = this.aimAt(x, y, 230);
        this.shoot(x, y, a - 0.06, 230); this.shoot(x, y, a + 0.06, 230);
        this.sfx('enemyShoot', x, 0.4);
        break;
      }
      case 'mg': p.burst = 5; p.burstT = 0; this.sfx('enemyShoot', x, 0.4); break;
      case 'spread': {
        const a = this.aimAt(x, y, 200);
        for (let i = -3; i <= 3; i++) this.shoot(x, y, a + i * 0.16, 200);
        this.sfx('enemyShoot', x, 0.5);
        break;
      }
      case 'ring': {
        const n = B.phase === 3 ? 24 : 16;
        const off = this.r.range(0, TAU);
        for (let i = 0; i < n; i++) this.shoot(x, y, off + (i / n) * TAU, 150, { r: 5 });
        this.sfx('shootHeavy', x, 0.5);
        break;
      }
      case 'spiral': {
        B.spiralA += 0.33;
        const arms = B.phase === 3 ? 4 : 2;
        for (let i = 0; i < arms; i++) this.shoot(x, y, B.spiralA + (i / arms) * TAU, 140, { r: 4.5 });
        if (B.phase === 3 && Math.random() < 0.04) { const a = this.aimAt(x, y, 240); for (let i = -2; i <= 2; i++) this.shoot(x, y, a + i * 0.1, 240); }
        break;
      }
      case 'flak':
        for (let i = 0; i < 3; i++) this.flaks.push({ x: P.x + this.r.range(-70, 70), y: P.y + this.r.range(-70, 50), t: 0, dur: 1 + i * 0.25, r: 34, dmg: 18 });
        break;
      case 'launch': {
        if (this.units.filter((u) => u.kind === 'air' && !u.dead).length > 8) break;
        const s = this.r.chance(0.5) ? 1 : -1;
        const path = new Path([[x, y], [x, y - 80], [x + s * 160, y + 40], [P.x, this.H * 0.6], [P.x - s * 200, this.H + 80]]);
        for (let i = 0; i < 2; i++) this.air('fighter', this.sprite('fighter'), path, i * 0.4, { speed: 220 });
        break;
      }
      case 'bigshot': {
        // telegraphed heavy shell along a locked line
        const a = angleTo(x, y, P.x, P.y);
        this.eb.push({ x, y, vx: 0, vy: 0, r: 10, dmg: 34, t: 0, kind: 'big', warn: 1.1, a, speed: 520 * this.bulletMul });
        this.sfx('alarm', x, 0.15);
        break;
      }
      case 'rockets':
        for (let i = 0; i < 2; i++) this.shoot(x, y, Math.PI / 2 + (i ? 0.5 : -0.5), 120, { r: 5, dmg: 16, kind: 'rocket', homing: true });
        this.sfx('rocket', x, 0.5);
        break;
    }
  }
}

export { LEVELS };
