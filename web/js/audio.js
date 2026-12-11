/**
 * audio.js — WW2 Air Battle audio engine (sound effects + procedural music).
 *
 * Everything is synthesized at run time with the WebAudio API: there are no
 * sample files, no workers and no AudioWorklets, so the module works under the
 * page's strict CSP. When no AudioContext exists (node, very old browsers)
 * every public method silently degrades to a no-op; playMusic() still returns
 * the deterministic track title.
 *
 * ── Bus graph ──────────────────────────────────────────────────────────────
 *
 *   music track (one per playing song, used for cross-fades)
 *     instrument channel ─┬─► track.bus ─────────────► musicBus ──┐
 *                         ├─► send ─► track.wet ─► musicWet ─┐     │
 *                         └─► send ─► track.dly ─► delayIn   │     │
 *   delayIn ─► DelayNode ⇄ (feedback ─► lowpass) ─► delayOut ─► musicBus
 *   sfx voice ─► gain ─► StereoPanner ─► sfxBus ──────────────────┤
 *                  └──► send ─► sfxWet ─┐                          │
 *   musicWet + sfxWet ─► Convolver (generated impulse) ─► reverbOut┤
 *                                                                  ▼
 *   mix ─► DynamicsCompressor (glue) ─► DynamicsCompressor (limiter)
 *       ─► out (master volume) ─► destination   (+ AnalyserNode tap, debug)
 *
 *   musicBus / musicWet carry the music volume, sfxBus / sfxWet the sfx
 *   volume, `out` the master volume. The player engine drone feeds sfxBus.
 *
 * ── Voices ─────────────────────────────────────────────────────────────────
 *
 *   Every note / effect is a short-lived `Voice`: a bag of nodes whose sources
 *   are started and stopped at exact AudioContext times. The source that stops
 *   last gets an `onended` handler that disconnects the whole bag, so nothing
 *   leaks. Music notes are capped (MAX_MUSIC_VOICES); sound effects are limited
 *   per name (max concurrent voices + minimum retrigger interval) and globally
 *   (MAX_SFX_VOICES), so a flood of 'shoot' calls never clips or stalls. One
 *   white-noise AudioBuffer is created once and shared by all noise sources.
 *
 * ── Scheduler ──────────────────────────────────────────────────────────────
 *
 *   A song is pure data: a list of 16-step (4/4, 16th-note) bars, each holding
 *   note events {s: step (may be fractional for rolls), i: instrument,
 *   n: midi note or chord array, d: duration in steps, v: velocity}. A 25 ms
 *   setInterval tick looks ~0.12 s ahead on the AudioContext clock and
 *   schedules only the steps that fall inside that window. At the end of the
 *   bar list it jumps back to `loopBar` (seamless loop) or finishes (jingles).
 *   Swing is applied at schedule time by delaying the off-beat 8th. Changing
 *   songs creates a new track whose bus fades in while the old one keeps being
 *   scheduled and fades out (~1 s cross-fade). Pausing suspends the context,
 *   which freezes the clock and therefore the scheduler as well.
 *
 * ── Composition ────────────────────────────────────────────────────────────
 *
 *   The spec {kind, faction, theatre, level, seed} is hashed (FNV-1a) into the
 *   seed of a small PRNG (mulberry32); the same spec always yields the same
 *   song and the same title. The composer then:
 *     1. picks a style (from the player faction: US swing/big band, German
 *        march, Japanese pentatonic/taiko, or neutral heroic orchestral), a
 *        mode/scale, a key, a tempo (rising with the level) and an intensity;
 *     2. picks chord progressions for the A, B and bridge sections from
 *        curated lists per mode, forcing cadences (… V I) at phrase ends;
 *     3. generates short motifs (1-bar rhythm from a style rhythm bank + a
 *        contour of scale steps with occasional leaps that are "gap filled"
 *        by a step back) and lays them out in 8-bar phrases using AABA or
 *        ABAC plans; strong beats and long notes snap to chord tones, the
 *        phrase midpoint ends on a half cadence and the phrase end resolves to
 *        the chord root; the middle 2-bar unit may be answered by a second
 *        instrument (call and response);
 *     4. builds the form intro → A → B → A' (varied A with ornaments and
 *        doublings) → bridge (motifs developed over new harmony) → loop to A;
 *     5. arranges each bar: bass line (walking / oom-pah / ostinato …),
 *        accompaniment (brass stabs / string ostinato / koto arpeggios / pads),
 *        drums (swing ride, march snare with rolls, taiko patterns, boss
 *        double-kick, timpani …), and layers in more parts as intensity rises.
 *   Short jingles (victory, game over) are composed from fixed figures that
 *   are transposed/varied by the seed.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Constants and small utilities
// ─────────────────────────────────────────────────────────────────────────────

const LOOKAHEAD = 0.12; // seconds scheduled ahead of the audio clock
const TICK_MS = 25; // scheduler interval
const STEPS = 16; // 16th-note steps per bar
const MAX_MUSIC_VOICES = 56;
const MAX_SFX_VOICES = 40;
const XFADE = 1.0;
const MUSIC_LEVEL = 0.5; // music sits below sfx in the mix (applied on top of the music volume)

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const mod = (a, n) => ((a % n) + n) % n;
const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

/** FNV-1a 32-bit string hash. */
function hashStr(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic PRNG (mulberry32) with convenience helpers. */
class Rng {
  constructor(seed) {
    this.s = seed >>> 0 || 0x6d2b79f5;
  }
  next() {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n) {
    return Math.floor(this.next() * n);
  }
  range(a, b) {
    return a + (b - a) * this.next();
  }
  pick(arr) {
    return arr[this.int(arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
  /** Pick from [[value, weight], ...]. */
  weighted(pairs) {
    let total = 0;
    for (const p of pairs) total += p[1];
    let r = this.next() * total;
    for (const p of pairs) {
      r -= p[1];
      if (r <= 0) return p[0];
    }
    return pairs[pairs.length - 1][0];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Envelopes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Linear ADSR on an AudioParam. Holds the sustain until t+dur, then releases.
 * @returns {number} time at which the envelope reaches zero
 */
function adsr(p, t, dur, a, d, s, r, peak) {
  const tA = t + a;
  const rt = t + Math.max(dur, a + 0.005);
  const tD = Math.min(tA + d, rt);
  const frac = d > 0 ? (tD - tA) / d : 1;
  const sv = peak * (1 - (1 - s) * frac);
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, tA);
  p.linearRampToValueAtTime(sv, tD);
  if (rt > tD) p.setValueAtTime(sv, rt);
  p.linearRampToValueAtTime(0, rt + r);
  return rt + r;
}

/** Percussive envelope: 2 ms attack, exponential decay to silence. */
function perc(p, t, peak, dec) {
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + 0.002);
  p.exponentialRampToValueAtTime(0.0001, t + dec);
  p.setValueAtTime(0, t + dec + 0.001);
}

/** End time of an adsr() call with the same timing arguments (plus margin). */
const relEnd = (t, dur, a, r) => t + Math.max(dur, a + 0.005) + r + 0.03;

/** Exponential frequency sweep helper (values must be > 0). */
function sweep(p, t, from, to, dur) {
  p.setValueAtTime(Math.max(1, from), t);
  p.exponentialRampToValueAtTime(Math.max(1, to), t + Math.max(0.005, dur));
}

// ─────────────────────────────────────────────────────────────────────────────
// Voice: a disposable group of nodes that cleans itself up
// ─────────────────────────────────────────────────────────────────────────────

class Voice {
  /** @param {AudioContext} ctx @param {AudioBuffer} noiseBuf */
  constructor(ctx, noiseBuf) {
    this.ctx = ctx;
    this.nb = noiseBuf;
    this.nodes = [];
    this.srcs = [];
    this.last = null;
    this.lastStop = -1;
  }
  add(n) {
    this.nodes.push(n);
    return n;
  }
  gain(v = 1) {
    const g = this.ctx.createGain();
    g.gain.value = v;
    return this.add(g);
  }
  filter(type, f, q = 0.707) {
    const b = this.ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return this.add(b);
  }
  osc(type, f, t, stop) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    this._src(o, t, stop, 0);
    return o;
  }
  noise(t, stop) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.nb;
    s.loop = true;
    this._src(s, t, stop, Math.random() * (this.nb.duration - 0.2));
    return s;
  }
  _src(s, t, stop, offset) {
    this.add(s);
    this.srcs.push(s);
    if (offset) s.start(t, offset);
    else s.start(t);
    s.stop(stop);
    if (stop >= this.lastStop) {
      this.lastStop = stop;
      this.last = s;
    }
  }
  /** Disconnect everything once the last source has ended, then call cb. */
  done(cb) {
    const nodes = this.nodes;
    if (!this.last) {
      if (cb) cb();
      return;
    }
    this.last.onended = () => {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch (e) {
          /* already disconnected */
        }
      }
      nodes.length = 0;
      if (cb) cb();
    };
  }
  /** Stop all sources at time t (used when pausing). */
  stop(t) {
    for (const s of this.srcs) {
      try {
        s.stop(t);
      } catch (e) {
        /* ignore */
      }
    }
  }
}

/** Vibrato: LFO into the detune params of the given oscillators. */
function vibrato(V, oscs, t, end, rate, cents, delay) {
  const lfo = V.osc('sine', rate, t, end);
  const g = V.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(cents, t + delay);
  lfo.connect(g);
  for (const o of oscs) g.connect(o.detune);
}

// ─────────────────────────────────────────────────────────────────────────────
// Music instruments: fn(V, out, t, midi, durSeconds, velocity)
// ─────────────────────────────────────────────────────────────────────────────

const INSTR = {
  /** Bright trumpet-like section: 2 detuned saws, pitch scoop, filter envelope. */
  brass(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.025, 0.12);
    const lp = V.filter('lowpass', f, 1.4);
    const g = V.gain(0);
    for (const dt of [-8, 8]) {
      const o = V.osc('sawtooth', f, t, end);
      o.detune.setValueAtTime(dt - 40, t);
      o.detune.linearRampToValueAtTime(dt, t + 0.06);
      o.connect(lp);
    }
    const pk = Math.min(9000, f * (2.2 + 5 * v));
    lp.frequency.setValueAtTime(f * 1.1, t);
    lp.frequency.exponentialRampToValueAtTime(pk, t + 0.05);
    lp.frequency.exponentialRampToValueAtTime(Math.max(f * 1.7, pk * 0.55), t + 0.35);
    lp.connect(g).connect(out);
    adsr(g.gain, t, dur, 0.025, 0.2, 0.7, 0.12, 0.15 * v);
  },
  /** Short brass chord stab. */
  stab(V, out, t, m, dur, v) {
    INSTR.brass(V, out, t, m, Math.min(dur, 0.14), v * 1.05);
  },
  /** Darker, rounder horn / low brass. */
  horn(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.06, 0.18);
    const lp = V.filter('lowpass', f * 2, 0.9);
    const g = V.gain(0);
    const o1 = V.osc('sawtooth', f, t, end);
    const o2 = V.osc('triangle', f, t, end);
    o1.detune.value = -5;
    o2.detune.value = 5;
    o1.connect(lp);
    o2.connect(lp);
    lp.frequency.setValueAtTime(f * 1.2, t);
    lp.frequency.linearRampToValueAtTime(Math.min(4000, f * (2 + 2.5 * v)), t + 0.08);
    lp.frequency.linearRampToValueAtTime(Math.min(3000, f * 1.8), t + 0.5);
    lp.connect(g).connect(out);
    adsr(g.gain, t, dur, 0.06, 0.25, 0.8, 0.18, 0.16 * v);
  },
  /** Tuba-ish low brass bass. */
  tuba(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.02, 0.08);
    const lp = V.filter('lowpass', Math.min(900, f * 4), 1);
    const g = V.gain(0);
    V.osc('sawtooth', f, t, end).connect(lp);
    V.osc('sine', f, t, end).connect(g);
    lp.connect(g).connect(out);
    adsr(g.gain, t, dur, 0.02, 0.12, 0.6, 0.08, 0.28 * v);
  },
  /** Clarinet / sax-like reed: square through lowpass with vibrato. */
  reed(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.03, 0.1);
    const o = V.osc('square', f, t, end);
    const o2 = V.osc('sawtooth', f, t, end);
    o2.detune.value = 6;
    const lp = V.filter('lowpass', Math.min(5000, f * (2 + 2 * v)), 2);
    const g = V.gain(0);
    const g2 = V.gain(0.4);
    o.connect(lp);
    o2.connect(g2).connect(lp);
    lp.connect(g).connect(out);
    vibrato(V, [o, o2], t, end, 5.2, 9, 0.25);
    adsr(g.gain, t, dur, 0.03, 0.15, 0.8, 0.1, 0.09 * v);
  },
  /** String section lead: detuned saws, slower attack, vibrato. */
  strlead(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.07, 0.25);
    const lp = V.filter('lowpass', Math.min(6000, f * 4), 0.8);
    const g = V.gain(0);
    const oscs = [-11, 0, 11].map((dt) => {
      const o = V.osc('sawtooth', f, t, end);
      o.detune.value = dt;
      o.connect(lp);
      return o;
    });
    vibrato(V, oscs, t, end, 5.5, 12, 0.3);
    lp.connect(g).connect(out);
    adsr(g.gain, t, dur, 0.07, 0.2, 0.85, 0.25, 0.08 * v);
  },
  /** Sustained string pad (chord member). */
  strings(V, out, t, m, dur, v) {
    const f = mtof(m);
    const a = Math.min(0.35, dur * 0.4);
    const end = relEnd(t, dur, a, 0.5);
    const lp = V.filter('lowpass', Math.min(3500, f * 3), 0.6);
    const g = V.gain(0);
    for (const dt of [-12, 0, 12]) {
      const o = V.osc('sawtooth', f, t, end);
      o.detune.value = dt;
      o.connect(lp);
    }
    lp.connect(g).connect(out);
    adsr(g.gain, t, dur, a, 0.3, 0.9, 0.5, 0.05 * v);
  },
  /** Choir-like pad: detuned saws through two formant band-passes ("ah"). */
  choir(V, out, t, m, dur, v) {
    const f = mtof(m);
    const a = Math.min(0.6, dur * 0.5);
    const end = relEnd(t, dur, a, 0.6);
    const sum = V.gain(1);
    const oscs = [-14, -4, 6, 15].map((dt) => {
      const o = V.osc('sawtooth', f, t, end);
      o.detune.value = dt;
      o.connect(sum);
      return o;
    });
    vibrato(V, oscs, t, end, 4.6, 8, 0.4);
    const g = V.gain(0);
    for (const [ff, q, lv] of [
      [700, 5, 1],
      [1150, 6, 0.7],
      [2600, 8, 0.25],
    ]) {
      const bp = V.filter('bandpass', ff, q);
      const bg = V.gain(lv);
      sum.connect(bp).connect(bg).connect(g);
    }
    g.connect(out);
    adsr(g.gain, t, dur, a, 0.3, 0.9, 0.6, 0.12 * v);
  },
  /** Plucked string (pizzicato) — used for ostinatos. */
  pizz(V, out, t, m, dur, v) {
    const f = mtof(m);
    const dec = clamp(dur * 1.5, 0.12, 0.35);
    const o = V.osc('sawtooth', f, t, t + dec + 0.02);
    const lp = V.filter('lowpass', f * 6, 1.5);
    sweep(lp.frequency, t, Math.min(9000, f * 8), f * 1.3, dec * 0.6);
    const g = V.gain(0);
    o.connect(lp).connect(g).connect(out);
    perc(g.gain, t, 0.16 * v, dec);
  },
  /** Soft piano-like pluck for comping. */
  pluck(V, out, t, m, dur, v) {
    const f = mtof(m);
    const dec = clamp(dur * 2, 0.25, 0.9);
    const o = V.osc('triangle', f, t, t + dec + 0.02);
    const o2 = V.osc('square', f * 2, t, t + dec + 0.02);
    const lp = V.filter('lowpass', f * 5, 0.7);
    sweep(lp.frequency, t, Math.min(8000, f * 6), f * 1.5, dec);
    const g2 = V.gain(0.12);
    o2.connect(g2).connect(lp);
    const g = V.gain(0);
    o.connect(lp).connect(g).connect(out);
    perc(g.gain, t, 0.15 * v, dec);
  },
  /** Koto-like pluck: bright attack, tiny upward bend into pitch, long ring. */
  koto(V, out, t, m, dur, v) {
    const f = mtof(m);
    const dec = clamp(dur * 3, 0.5, 1.4);
    const end = t + dec + 0.02;
    const o = V.osc('sawtooth', f, t, end);
    const o2 = V.osc('triangle', f * 2, t, end);
    for (const x of [o, o2]) {
      x.detune.setValueAtTime(-60, t);
      x.detune.linearRampToValueAtTime(0, t + 0.04);
    }
    const lp = V.filter('lowpass', f * 4, 3);
    sweep(lp.frequency, t, Math.min(9000, f * 10), f * 1.5, dec * 0.5);
    const g = V.gain(0);
    const g2 = V.gain(0.3);
    o.connect(lp);
    o2.connect(g2).connect(lp);
    lp.connect(g).connect(out);
    perc(g.gain, t, 0.13 * v, dec);
  },
  /** Flute / shakuhachi-like lead: sine + soft 2nd harmonic, breath, vibrato. */
  flute(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.06, 0.12);
    const o = V.osc('sine', f, t, end);
    const o2 = V.osc('triangle', f * 2, t, end);
    o.detune.setValueAtTime(-30, t);
    o.detune.linearRampToValueAtTime(0, t + 0.08);
    const g = V.gain(0);
    const g2 = V.gain(0.12);
    o.connect(g);
    o2.connect(g2).connect(g);
    vibrato(V, [o, o2], t, end, 5.5, 14, 0.3);
    const n = V.noise(t, t + 0.25);
    const bp = V.filter('bandpass', f * 2, 1.2);
    const ng = V.gain(0);
    n.connect(bp).connect(ng).connect(out);
    perc(ng.gain, t, 0.05 * v, 0.2);
    g.connect(out);
    adsr(g.gain, t, dur, 0.06, 0.2, 0.85, 0.12, 0.16 * v);
  },
  /** Glockenspiel / bell: inharmonic sine partials. */
  bell(V, out, t, m, dur, v) {
    const f = mtof(m);
    const parts = [
      [1, 1, 1.4],
      [2.76, 0.4, 0.6],
      [5.4, 0.18, 0.3],
    ];
    for (const [r, a, dec] of parts) {
      const o = V.osc('sine', f * r, t, t + dec + 0.02);
      const g = V.gain(0);
      o.connect(g).connect(out);
      perc(g.gain, t, 0.09 * v * a, dec);
    }
  },
  /** Bass: triangle + filtered saw. */
  bass(V, out, t, m, dur, v) {
    const f = mtof(m);
    const end = relEnd(t, dur, 0.008, 0.07);
    const o = V.osc('triangle', f, t, end);
    const o2 = V.osc('sawtooth', f, t, end);
    const lp = V.filter('lowpass', 600, 1.2);
    sweep(lp.frequency, t, Math.min(2000, f * 10), Math.max(200, f * 3), 0.25);
    const g = V.gain(0);
    const g2 = V.gain(0.5);
    o2.connect(g2).connect(lp);
    o.connect(lp).connect(g).connect(out);
    adsr(g.gain, t, dur, 0.008, 0.25, 0.55, 0.07, 0.32 * v);
  },
  // ── Percussion ───────────────────────────────────────────────────────────
  kick(V, out, t, m, dur, v) {
    const o = V.osc('sine', 150, t, t + 0.4);
    sweep(o.frequency, t, 150, 42, 0.13);
    const g = V.gain(0);
    o.connect(g).connect(out);
    perc(g.gain, t, 0.7 * v, 0.38);
    const n = V.noise(t, t + 0.03);
    const hp = V.filter('highpass', 2500);
    const ng = V.gain(0);
    n.connect(hp).connect(ng).connect(out);
    perc(ng.gain, t, 0.1 * v, 0.02);
  },
  snare(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 0.2);
    const bp = V.filter('bandpass', 2200, 0.6);
    const hp = V.filter('highpass', 900);
    const g = V.gain(0);
    n.connect(bp).connect(hp).connect(g).connect(out);
    perc(g.gain, t, 0.45 * v, 0.17);
    const o = V.osc('triangle', 200, t, t + 0.1);
    sweep(o.frequency, t, 210, 160, 0.06);
    const og = V.gain(0);
    o.connect(og).connect(out);
    perc(og.gain, t, 0.3 * v, 0.08);
  },
  /** Brush swish (soft snare). */
  brush(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 0.25);
    const bp = V.filter('bandpass', 3500, 0.8);
    const g = V.gain(0);
    n.connect(bp).connect(g).connect(out);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.18 * v, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
  },
  hat(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 0.07);
    const hp = V.filter('highpass', 7500);
    const g = V.gain(0);
    n.connect(hp).connect(g).connect(out);
    perc(g.gain, t, 0.22 * v, 0.045);
  },
  ohat(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 0.35);
    const hp = V.filter('highpass', 6500);
    const g = V.gain(0);
    n.connect(hp).connect(g).connect(out);
    perc(g.gain, t, 0.18 * v, 0.3);
  },
  /** Jazz ride: noise band + two metallic squares. */
  ride(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 0.5);
    const bp = V.filter('bandpass', 8000, 1.2);
    const g = V.gain(0);
    n.connect(bp).connect(g).connect(out);
    perc(g.gain, t, 0.16 * v, 0.45);
    const hp = V.filter('highpass', 4000);
    const mg = V.gain(0);
    for (const fr of [3150, 4720]) V.osc('square', fr, t, t + 0.3).connect(hp);
    hp.connect(mg).connect(out);
    perc(mg.gain, t, 0.025 * v, 0.25);
  },
  crash(V, out, t, m, dur, v) {
    const n = V.noise(t, t + 1.8);
    const hp = V.filter('highpass', 3500);
    const lp = V.filter('lowpass', 12000);
    sweep(lp.frequency, t, 12000, 4000, 1.5);
    const g = V.gain(0);
    n.connect(hp).connect(lp).connect(g).connect(out);
    perc(g.gain, t, 0.3 * v, 1.7);
  },
  /** Tom (pitch from midi). */
  tom(V, out, t, m, dur, v) {
    const f = mtof(m || 50);
    const o = V.osc('sine', f * 1.4, t, t + 0.45);
    sweep(o.frequency, t, f * 1.4, f, 0.08);
    const g = V.gain(0);
    o.connect(g).connect(out);
    perc(g.gain, t, 0.5 * v, 0.4);
    const n = V.noise(t, t + 0.06);
    const lp = V.filter('lowpass', 1800);
    const ng = V.gain(0);
    n.connect(lp).connect(ng).connect(out);
    perc(ng.gain, t, 0.15 * v, 0.05);
  },
  /** Timpani: tuned sine with partial, mallet thump, long decay. */
  timpani(V, out, t, m, dur, v) {
    const f = mtof(m);
    const dec = 1.6;
    const o = V.osc('sine', f * 1.03, t, t + dec);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.15);
    const o2 = V.osc('sine', f * 1.505, t, t + dec * 0.6);
    const g = V.gain(0);
    const g2 = V.gain(0);
    o.connect(g).connect(out);
    o2.connect(g2).connect(out);
    perc(g.gain, t, 0.5 * v, dec);
    perc(g2.gain, t, 0.15 * v, dec * 0.55);
    const n = V.noise(t, t + 0.08);
    const lp = V.filter('lowpass', 500);
    const ng = V.gain(0);
    n.connect(lp).connect(ng).connect(out);
    perc(ng.gain, t, 0.35 * v, 0.07);
  },
  /** Big taiko: low thump with skin noise. */
  taiko(V, out, t, m, dur, v) {
    const o = V.osc('sine', 95, t, t + 0.8);
    sweep(o.frequency, t, 95, 52, 0.12);
    const g = V.gain(0);
    o.connect(g).connect(out);
    perc(g.gain, t, 0.85 * v, 0.75);
    const n = V.noise(t, t + 0.25);
    const lp = V.filter('lowpass', 380, 1.5);
    const ng = V.gain(0);
    n.connect(lp).connect(ng).connect(out);
    perc(ng.gain, t, 0.9 * v, 0.2);
  },
  /** Small high taiko (shime-daiko-like). */
  shime(V, out, t, m, dur, v) {
    const o = V.osc('sine', 330, t, t + 0.15);
    sweep(o.frequency, t, 360, 250, 0.05);
    const g = V.gain(0);
    o.connect(g).connect(out);
    perc(g.gain, t, 0.3 * v, 0.12);
    const n = V.noise(t, t + 0.05);
    const bp = V.filter('bandpass', 1600, 1.2);
    const ng = V.gain(0);
    n.connect(bp).connect(ng).connect(out);
    perc(ng.gain, t, 0.3 * v, 0.04);
  },
  woodblock(V, out, t, m, dur, v) {
    const f = mtof(m || 84);
    const o = V.osc('triangle', f, t, t + 0.09);
    const bp = V.filter('bandpass', f, 6);
    const g = V.gain(0);
    o.connect(bp).connect(g).connect(out);
    perc(g.gain, t, 0.9 * v, 0.07);
  },
};

/** Per-instrument channel settings: level, reverb send, delay send. */
const CHAN = {
  brass: { gain: 0.9, rev: 0.22, dly: 0.1 },
  stab: { gain: 0.7, rev: 0.2, dly: 0 },
  horn: { gain: 0.9, rev: 0.3, dly: 0.06 },
  tuba: { gain: 0.8, rev: 0.05, dly: 0 },
  reed: { gain: 0.9, rev: 0.25, dly: 0.14 },
  strlead: { gain: 1.0, rev: 0.35, dly: 0.1 },
  strings: { gain: 0.8, rev: 0.4, dly: 0 },
  choir: { gain: 0.75, rev: 0.5, dly: 0 },
  pizz: { gain: 0.75, rev: 0.2, dly: 0 },
  pluck: { gain: 0.7, rev: 0.2, dly: 0 },
  koto: { gain: 0.9, rev: 0.3, dly: 0.12 },
  flute: { gain: 0.85, rev: 0.35, dly: 0.18 },
  bell: { gain: 0.8, rev: 0.4, dly: 0.15 },
  bass: { gain: 0.85, rev: 0.03, dly: 0 },
  kick: { gain: 0.8, rev: 0.05, dly: 0 },
  snare: { gain: 0.55, rev: 0.18, dly: 0 },
  brush: { gain: 0.6, rev: 0.15, dly: 0 },
  hat: { gain: 0.45, rev: 0.05, dly: 0 },
  ohat: { gain: 0.4, rev: 0.1, dly: 0 },
  ride: { gain: 0.5, rev: 0.12, dly: 0 },
  crash: { gain: 0.45, rev: 0.25, dly: 0 },
  tom: { gain: 0.6, rev: 0.2, dly: 0 },
  timpani: { gain: 0.75, rev: 0.35, dly: 0 },
  taiko: { gain: 0.75, rev: 0.3, dly: 0 },
  shime: { gain: 0.55, rev: 0.15, dly: 0 },
  woodblock: { gain: 0.3, rev: 0.15, dly: 0 },
};

/** Octave offset (semitones) of each melodic lead relative to the key's lead base. */
const LEAD_OCT = { brass: 0, horn: 0, reed: 0, strlead: 0, flute: 12, koto: 0, bell: 12, pluck: 0 };

// ─────────────────────────────────────────────────────────────────────────────
// Harmony data
// ─────────────────────────────────────────────────────────────────────────────

const QUAL = {
  M: [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus4: [0, 5, 7],
  sus2: [0, 2, 7],
  5: [0, 7, 12],
  7: [0, 4, 7, 10],
  m7: [0, 3, 7, 10],
  maj7: [0, 4, 7, 11],
  6: [0, 4, 7, 9],
};

/** Parse "0:M 9:m 5:M 7:M" into chord objects {root, q, tones}. */
function P(str) {
  return str.split(' ').map((tok) => {
    const [r, q] = tok.split(':');
    return { root: Number(r), q, tones: QUAL[q] };
  });
}
const CH = (r, q) => ({ root: r, q, tones: QUAL[q] });

const MAJOR_PROGS = [
  P('0:M 9:m 5:M 7:M'),
  P('0:M 5:M 7:M 0:M'),
  P('0:M 5:M 2:m 7:M'),
  P('0:M 4:m 5:M 7:M'),
  P('0:M 7:M 9:m 5:M'),
  P('0:M 2:m 5:M 7:M'),
  P('0:M 9:m 2:m 7:M'),
  P('0:M 5:M 0:M 7:M'),
];
const MAJOR_BRIDGE = [P('5:M 0:M 5:M 7:M'), P('9:m 5:M 2:m 7:M'), P('5:M 4:m 2:m 7:M'), P('4:m 9:m 5:M 7:M')];
const MINOR_PROGS = [
  P('0:m 8:M 3:M 10:M'),
  P('0:m 5:m 7:M 0:m'),
  P('0:m 8:M 5:m 7:M'),
  P('0:m 10:M 8:M 7:M'),
  P('0:m 5:m 10:M 3:M'),
  P('0:m 3:M 8:M 7:M'),
  P('0:m 0:m 8:M 7:M'),
];
const MINOR_BRIDGE = [P('8:M 3:M 5:m 7:M'), P('5:m 0:m 8:M 7:M'), P('3:M 10:M 8:M 7:M'), P('8:M 5:m 2:dim 7:M')];
const BOSS_PROGS = [
  P('0:m 1:M 0:m 7:M'),
  P('0:m 8:M 6:dim 7:M'),
  P('0:m 0:m 8:M 7:M'),
  P('0:m 3:M 1:M 7:M'),
  P('0:m 5:m 1:M 7:M'),
  P('0:m 8:M 1:M 7:M'),
];
const BOSS_BRIDGE = [P('8:M 1:M 6:dim 7:M'), P('5:m 8:M 1:M 7:aug'), P('1:M 0:m 1:M 7:M')];

/**
 * Modes: melody scale (semitones from key root), chord progressions for the
 * A/B sections and bridge, the dominant used for cadences and the tonic chord.
 */
const MODES = {
  major: { scale: [0, 2, 4, 5, 7, 9, 11], progs: MAJOR_PROGS, bridge: MAJOR_BRIDGE, dom: CH(7, 'M'), tonic: CH(0, 'M') },
  minor: { scale: [0, 2, 3, 5, 7, 8, 10], progs: MINOR_PROGS, bridge: MINOR_BRIDGE, dom: CH(7, 'M'), tonic: CH(0, 'm') },
  harmonic: { scale: [0, 2, 3, 5, 7, 8, 11], progs: MINOR_PROGS, bridge: MINOR_BRIDGE, dom: CH(7, 'M'), tonic: CH(0, 'm') },
  dorian: {
    scale: [0, 2, 3, 5, 7, 9, 10],
    progs: [P('0:m 5:M 0:m 5:M'), P('0:m 2:m 3:M 5:M'), P('0:m 10:M 5:M 0:m'), P('0:m 3:M 10:M 5:M')],
    bridge: [P('3:M 5:M 10:M 7:M'), P('10:M 5:M 3:M 7:M')],
    dom: CH(7, 'M'),
    tonic: CH(0, 'm'),
  },
  mixolydian: {
    scale: [0, 2, 4, 5, 7, 9, 10],
    progs: [P('0:M 10:M 5:M 0:M'), P('0:M 5:M 10:M 5:M'), P('0:M 7:m 10:M 5:M'), P('0:M 10:M 0:M 5:M')],
    bridge: [P('5:M 10:M 5:M 7:M'), P('9:m 10:M 5:M 7:M')],
    dom: CH(10, 'M'),
    tonic: CH(0, 'M'),
  },
  boss: { scale: [0, 2, 3, 5, 7, 8, 11], progs: BOSS_PROGS, bridge: BOSS_BRIDGE, dom: CH(7, 'M'), tonic: CH(0, 'm') },
  // Japanese-flavoured pentatonic modes; chords chosen so their tones lie in the scale.
  hirajoshi: {
    scale: [0, 2, 3, 7, 8],
    progs: [P('0:m 8:M 7:5 0:m'), P('0:m 8:M 0:m 7:5'), P('0:m 0:m 8:M 7:5')],
    bridge: [P('8:M 7:5 8:M 7:5'), P('8:M 0:m 8:M 7:5')],
    dom: CH(7, '5'),
    tonic: CH(0, 'm'),
  },
  in: {
    scale: [0, 1, 5, 7, 8],
    progs: [P('0:sus4 1:M 5:m 0:sus4'), P('0:sus4 5:m 1:M 0:sus4'), P('0:sus4 1:M 0:sus4 5:m')],
    bridge: [P('5:m 1:M 5:m 1:M'), P('1:M 5:m 1:M 0:sus4')],
    dom: CH(1, 'M'),
    tonic: CH(0, 'sus4'),
  },
  yo: {
    scale: [0, 2, 5, 7, 9],
    progs: [P('0:sus2 5:M 2:m 7:sus4'), P('0:sus2 2:m 5:M 0:sus2'), P('0:sus2 7:sus4 5:M 0:sus2')],
    bridge: [P('5:M 2:m 5:M 7:sus4'), P('2:m 5:M 2:m 7:sus4')],
    dom: CH(7, 'sus4'),
    tonic: CH(0, 'sus2'),
  },
  minpent: {
    scale: [0, 3, 5, 7, 10],
    progs: [P('0:m 3:M 10:sus2 0:m'), P('0:m 5:sus4 3:M 10:sus2'), P('0:m 10:sus2 3:M 5:sus4')],
    bridge: [P('3:M 10:sus2 5:sus4 10:sus2'), P('5:sus4 3:M 5:sus4 10:sus2')],
    dom: CH(10, 'sus2'),
    tonic: CH(0, 'm'),
  },
  ryukyu: {
    scale: [0, 4, 5, 7, 11],
    progs: [P('0:M 4:m 5:sus2 0:M'), P('0:M 5:sus2 4:m 0:M'), P('0:M 0:M 4:m 5:sus2')],
    bridge: [P('5:sus2 4:m 5:sus2 4:m'), P('4:m 5:sus2 4:m 0:M')],
    dom: CH(4, 'm'),
    tonic: CH(0, 'M'),
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Rhythm banks: arrays of [startStep, durationSteps] filling one bar
// ─────────────────────────────────────────────────────────────────────────────

const RH = {
  march: [
    [[0, 4], [4, 4], [8, 4], [12, 4]],
    [[0, 6], [6, 2], [8, 4], [12, 4]],
    [[0, 4], [4, 2], [6, 2], [8, 8]],
    [[0, 2], [2, 2], [4, 4], [8, 6], [14, 2]],
    [[0, 8], [8, 4], [12, 4]],
    [[0, 3], [3, 1], [4, 4], [8, 3], [11, 1], [12, 4]],
    [[0, 4], [6, 2], [8, 4], [12, 2], [14, 2]],
    [[0, 6], [6, 2], [8, 6], [14, 2]],
  ],
  swing: [
    [[0, 2], [2, 2], [4, 4], [10, 2], [12, 4]],
    [[0, 6], [6, 2], [8, 2], [10, 6]],
    [[2, 2], [4, 2], [6, 4], [10, 2], [12, 4]],
    [[0, 4], [4, 2], [6, 6], [12, 4]],
    [[0, 2], [2, 2], [4, 2], [6, 2], [8, 8]],
    [[0, 3], [6, 2], [8, 2], [10, 2], [12, 4]],
    [[0, 4], [6, 4], [10, 2], [12, 4]],
  ],
  jp: [
    [[0, 8], [8, 4], [12, 4]],
    [[0, 4], [4, 4], [8, 8]],
    [[0, 6], [6, 2], [8, 8]],
    [[0, 2], [2, 2], [4, 4], [8, 8]],
    [[0, 12], [12, 2], [14, 2]],
    [[0, 4], [4, 2], [6, 2], [8, 4], [12, 4]],
  ],
  boss: [
    [[0, 2], [2, 2], [4, 2], [6, 2], [8, 4], [12, 4]],
    [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]],
    [[0, 4], [4, 2], [6, 2], [8, 2], [10, 2], [12, 4]],
    [[0, 6], [6, 2], [8, 2], [10, 2], [12, 2], [14, 2]],
    [[0, 3], [3, 3], [6, 4], [10, 2], [12, 4]],
  ],
  calm: [
    [[0, 8], [8, 8]],
    [[0, 6], [6, 2], [8, 8]],
    [[0, 4], [4, 4], [8, 8]],
    [[0, 12], [12, 4]],
  ],
};

const CADENCE_RH = [
  [[0, 4], [4, 4], [8, 8]],
  [[0, 8], [8, 8]],
  [[0, 2], [2, 2], [4, 12]],
  [[0, 6], [6, 2], [8, 8]],
];

// ─────────────────────────────────────────────────────────────────────────────
// Styles (driven by the player's faction)
// ─────────────────────────────────────────────────────────────────────────────

const STYLES = {
  us: {
    swing: 0.6,
    modes: [
      ['major', 0.7],
      ['mixolydian', 0.15],
      ['dorian', 0.15],
    ],
    bpm: [116, 156],
    rhythms: RH.swing,
    lead: 'brass',
    leadB: 'reed',
    resp: 'reed',
    bridgeLead: 'reed',
    bass: 'walk',
    comp: 'stab',
    drums: 'swing',
  },
  de: {
    swing: 0,
    modes: [
      ['minor', 0.6],
      ['harmonic', 0.25],
      ['dorian', 0.15],
    ],
    bpm: [104, 140],
    rhythms: RH.march,
    lead: 'horn',
    leadB: 'strlead',
    resp: 'brass',
    bridgeLead: 'strlead',
    bass: 'march',
    comp: 'ostinato',
    drums: 'march',
  },
  jp: {
    swing: 0,
    modes: [
      ['hirajoshi', 0.3],
      ['in', 0.25],
      ['yo', 0.25],
      ['minpent', 0.1],
      ['ryukyu', 0.1],
    ],
    bpm: [100, 144],
    rhythms: RH.jp,
    lead: 'flute',
    leadB: 'koto',
    resp: 'koto',
    bridgeLead: 'koto',
    bass: 'jp',
    comp: 'koto',
    drums: 'taiko',
  },
  neutral: {
    swing: 0,
    modes: [
      ['major', 0.8],
      ['minor', 0.2],
    ],
    bpm: [108, 140],
    rhythms: RH.march,
    lead: 'brass',
    leadB: 'strlead',
    resp: 'horn',
    bridgeLead: 'bell',
    bass: 'heroic',
    comp: 'orch',
    drums: 'orch',
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Melody generation
// ─────────────────────────────────────────────────────────────────────────────

/** Key context helpers: scale index <-> semitone, pitch class. */
function makeKey(keyPc, scale) {
  const n = scale.length;
  return {
    pc: keyPc,
    scale,
    n,
    // Lead base: key root placed between F#3 and F#4.
    leadBase: keyPc <= 6 ? 60 + keyPc : 48 + keyPc,
    semis: (idx) => Math.floor(idx / n) * 12 + scale[mod(idx, n)],
    pcOf: (idx) => scale[mod(idx, n)],
    lo: 1,
    hi: n + Math.ceil(n * 0.85),
    center: n,
  };
}

const chordPcs = (ch) => ch.tones.map((t) => (ch.root + t) % 12);

/** Nearest scale index to idx whose pitch class is in pcs (within range). */
function snap(ks, idx, pcs, maxDist = 3) {
  for (let d = 0; d <= maxDist; d++) {
    for (const c of d === 0 ? [idx] : [idx - d, idx + d]) {
      if (c < ks.lo || c > ks.hi) continue;
      if (pcs.includes(ks.pcOf(c))) return c;
    }
  }
  return idx;
}

/** Keep idx inside the lead range by reflecting at the edges. */
function reflect(ks, idx) {
  if (idx > ks.hi) return ks.hi - (idx - ks.hi);
  if (idx < ks.lo) return ks.lo + (ks.lo - idx);
  return idx;
}

/** A motif: one bar rhythm + a contour of scale steps between its notes. */
function genMotif(rng, rhythms) {
  const rhythm = rng.pick(rhythms);
  const shape = [];
  let dir = rng.chance(0.5) ? 1 : -1;
  let leap = 0;
  for (let k = 1; k < rhythm.length; k++) {
    if (leap) {
      shape.push(-Math.sign(leap)); // gap-fill: step back after a leap
      leap = 0;
      continue;
    }
    const r = rng.next();
    if (r < 0.16) {
      leap = rng.pick([2, 2, 3, 4]) * (rng.chance(0.5) ? 1 : -1);
      shape.push(leap);
    } else if (r < 0.26) {
      shape.push(0);
    } else {
      if (rng.chance(0.3)) dir = -dir;
      shape.push(dir * (rng.chance(0.85) ? 1 : 2));
    }
  }
  return { rhythm, shape, start: rng.int(5) - 2 };
}

/** Variation of a motif: same rhythm, tail of the contour inverted. */
function varyMotif(m) {
  const shape = m.shape.slice();
  for (let k = Math.max(0, shape.length - 2); k < shape.length; k++) shape[k] = -shape[k];
  return { rhythm: m.rhythm, shape, start: -m.start };
}

/** 8-bar phrase plans. Entries: motif index, 'v<i>' (variant), 'half', 'cad'. */
const PLANS = {
  // AABA in 2-bar units; the B unit (bars 4-5) is the "response".
  AABA: { bars: [0, 1, 0, 'v1', 2, 3, 0, 'cad'], resp: [4, 5] },
  // ABAC; the B unit (bars 2-3) is the "response".
  ABAC: { bars: [0, 1, 2, 'half', 0, 1, 3, 'cad'], resp: [2, 3] },
};

/**
 * Generate a phrase over the given chords.
 * @returns {{bars: Array<Array<{s:number,d:number,idx:number,v:number}>>, idx:number}}
 */
function genPhrase(rng, ks, chords, plan, motifs, startIdx) {
  let idx = startIdx;
  const out = [];
  for (let b = 0; b < plan.length; b++) {
    const entry = plan[b];
    const ch = chords[b];
    const pcs = chordPcs(ch);
    const notes = [];
    if (entry === 'cad' || entry === 'half') {
      const rh = rng.pick(CADENCE_RH);
      const targetPcs = entry === 'cad' ? [ch.root % 12] : pcs.filter((p) => p !== ch.root % 12);
      let target = snap(ks, idx, targetPcs.length ? targetPcs : pcs, 4);
      if (target === idx && !targetPcs.includes(ks.pcOf(idx))) target = snap(ks, idx, pcs, 4);
      for (let k = 0; k < rh.length; k++) {
        const remain = rh.length - 1 - k;
        if (remain === 0) idx = target;
        else if (Math.abs(target - idx) > remain) idx += Math.sign(target - idx);
        else if (k === 0) idx = snap(ks, idx, pcs, 2);
        else idx += target === idx ? (rng.chance(0.5) ? 1 : -1) : Math.sign(target - idx);
        idx = reflect(ks, idx);
        notes.push({ s: rh[k][0], d: rh[k][1], idx, v: 0.8 });
      }
    } else {
      const variant = typeof entry === 'string' && entry[0] === 'v';
      const base = motifs[variant ? Number(entry.slice(1)) : entry];
      const m = variant ? varyMotif(base) : base;
      for (let k = 0; k < m.rhythm.length; k++) {
        const [s, d] = m.rhythm[k];
        // Bar start: motif offset plus a gentle pull back toward the centre of the range.
        if (k === 0) idx = snap(ks, reflect(ks, idx + m.start + Math.round((ks.center - idx) * 0.4)), pcs, 3);
        else {
          idx = reflect(ks, idx + m.shape[k - 1]);
          if (s % 8 === 0 || (d >= 4 && s % 4 === 0)) idx = snap(ks, idx, pcs, 2);
        }
        const acc = s % 8 === 0 ? 0.16 : s % 4 === 0 ? 0.08 : 0;
        notes.push({ s, d, idx, v: 0.7 + acc + rng.range(-0.04, 0.04) });
      }
    }
    out.push(notes);
  }
  return { bars: out, idx };
}

/** A' variation: ornament long notes with neighbour tones. */
function varyPhrase(rng, ks, bars) {
  return bars.map((notes, b) => {
    const copy = notes.map((n) => ({ ...n }));
    if (b === bars.length - 1 || !rng.chance(0.4)) return copy;
    const cand = copy.filter((n, k) => n.d >= 4 && k < copy.length - 1);
    if (!cand.length) return copy;
    const n = rng.pick(cand);
    const half = n.d / 2;
    n.d = half;
    copy.push({ s: n.s + half, d: half, idx: reflect(ks, n.idx + (rng.chance(0.5) ? 1 : -1)), v: n.v * 0.85 });
    copy.sort((a, c) => a.s - c.s);
    return copy;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Arrangement: turns per-bar harmony + melody into note events
// ─────────────────────────────────────────────────────────────────────────────

/** Place chord tones in [lo, lo+12). */
function voicing(keyPc, ch, lo) {
  return chordPcs(ch)
    .map((pc) => lo + mod(keyPc + pc - lo, 12))
    .sort((a, b) => a - b);
}
/** Bass note for a chord root (or chord pc offset), in octave 33..44. */
const bassNote = (keyPc, pc) => 33 + mod(keyPc + pc - 33, 12);

function ev(bar, s, i, n, d, v) {
  bar.ev.push({ s, i, n, d, v: clamp(v, 0, 1.2) });
}

function arrangeBass(A, bar) {
  const { chord: ch, next, I } = bar;
  const k = A.ks.pc;
  const r = bassNote(k, ch.root);
  const fifth = bassNote(k, ch.root + 7);
  const third = bassNote(k, ch.root + ch.tones[1]);
  const nr = bassNote(k, next.root);
  const style = A.bassStyle;
  if (style === 'walk') {
    if (I < 0.4) {
      ev(bar, 0, 'bass', r, 7, 0.85);
      ev(bar, 8, 'bass', fifth, 7, 0.75);
      return;
    }
    const approach = A.rng.chance(0.6) ? nr + (A.rng.chance(0.5) ? 1 : -1) : bassNote(k, next.root + 7);
    const notes = [r, A.rng.chance(0.5) ? third : r + 12 > 47 ? third : r + 12, fifth, approach];
    notes.forEach((n, j) => ev(bar, j * 4, 'bass', n, 3.4, j === 0 ? 0.9 : 0.75));
  } else if (style === 'march') {
    const low = fifth > r ? fifth - 12 : fifth;
    ev(bar, 0, 'tuba', r, 2.5, 0.9);
    ev(bar, 4, 'tuba', low < 28 ? low + 12 : low, 2.5, 0.7);
    ev(bar, 8, 'tuba', r, 2.5, 0.85);
    ev(bar, 12, 'tuba', low < 28 ? low + 12 : low, 2.5, 0.7);
    if (I > 0.55) ev(bar, 0, 'bass', r, 3, 0.5);
    if (I > 0.7 && bar.pos === bar.len - 1) {
      ev(bar, 14, 'tuba', nr - 2 < r ? r + 2 : nr - 2, 1.5, 0.7);
    }
  } else if (style === 'jp') {
    ev(bar, 0, 'bass', r, 6, 0.9);
    ev(bar, 8, 'bass', fifth, 3, 0.7);
    ev(bar, 12, 'bass', r, 3.5, 0.75);
    if (I > 0.65) for (const s of [2, 6, 10, 14]) ev(bar, s, 'bass', r + 12, 1, 0.45);
  } else if (style === 'ostinato') {
    for (let s = 0; s < 16; s += 2) {
      const oct = A.ostOct.includes(s) ? 12 : 0;
      ev(bar, s, 'bass', r + oct, 1.6, s % 4 === 0 ? 0.9 : 0.7);
    }
    if (A.gallop) for (const s of [3, 7, 11, 15]) ev(bar, s, 'bass', r, 0.9, 0.6);
  } else if (style === 'calm') {
    ev(bar, 0, 'bass', r, 7.5, 0.6);
    ev(bar, 8, 'bass', bar.pos % 2 ? third : fifth, 7.5, 0.5);
  } else {
    // heroic
    ev(bar, 0, 'bass', r, 5.5, 0.9);
    ev(bar, 6, 'bass', fifth, 1.8, 0.65);
    ev(bar, 8, 'bass', r, 3.5, 0.8);
    ev(bar, 12, 'bass', I > 0.6 ? third : fifth, 3.5, 0.7);
  }
}

function arrangeComp(A, bar) {
  const { chord: ch, I } = bar;
  const k = A.ks.pc;
  const style = A.compStyle;
  const mid = voicing(k, ch, 55);
  if (style === 'stab') {
    if (I < 0.4 || bar.type === 'bridge') {
      for (const s of [0, 4, 8, 12]) ev(bar, s, 'pluck', mid, 2, s % 8 ? 0.45 : 0.55);
    } else {
      for (const s of A.stabPat) ev(bar, s, 'stab', mid, 1.5, 0.7);
    }
    if (I > 0.6 && (bar.type === 'A2' || bar.type === 'B')) ev(bar, 0, 'strings', voicing(k, ch, 60), 16, 0.5);
  } else if (style === 'ostinato') {
    const lo = 45 + mod(k + ch.root - 45, 12);
    const tones = [lo, lo + ch.tones[2], lo + 12, lo + ch.tones[1] + 12];
    const pat = A.ostPat;
    const stride = I < 0.35 ? 4 : A.ost16 && I > 0.6 ? 1 : 2;
    for (let s = 0, j = 0; s < 16; s += stride, j++) {
      ev(bar, s, 'pizz', tones[pat[j % pat.length]], stride * 0.8, s % 4 === 0 ? 0.85 : 0.65);
    }
    if (I > 0.4) ev(bar, 0, A.boss ? 'strings' : 'horn', voicing(k, ch, 50), 15.5, 0.45);
    if (A.boss && I > 0.7) {
      ev(bar, 0, 'stab', voicing(k, ch, 60), 2, 0.7);
      ev(bar, 6, 'stab', voicing(k, ch, 60), 2, 0.6);
    }
  } else if (style === 'koto') {
    const tones = voicing(k, ch, 55);
    const pool = [...tones, ...tones.map((x) => x + 12)];
    const pat = A.kotoPat;
    pat.forEach((s, j) => {
      const n = A.kotoUp ? pool[j % pool.length] : pool[pool.length - 1 - (j % pool.length)];
      ev(bar, s, 'koto', n, 3, j === 0 ? 0.8 : 0.6);
    });
    if (I > 0.3) ev(bar, 0, 'strings', voicing(k, ch, 52), 16, 0.35);
  } else if (style === 'calm') {
    ev(bar, 0, 'strings', voicing(k, ch, 52), 16, 0.45);
    if (bar.pos % 2 === 0) for (const s of [0, 6, 12]) ev(bar, s, 'pluck', voicing(k, ch, 60), 3, 0.35);
  } else {
    // orch: string pad + pizz/brass support
    ev(bar, 0, 'strings', voicing(k, ch, 55), 16, 0.55);
    if (I > 0.5) {
      const lo = 45 + mod(k + ch.root - 45, 12);
      for (let s = 0; s < 16; s += 2) ev(bar, s, 'pizz', s % 4 ? lo + 7 : lo, 1.6, s % 4 ? 0.55 : 0.7);
    }
    if (I > 0.75) {
      ev(bar, 0, 'horn', voicing(k, ch, 50), 6, 0.55);
      ev(bar, 8, 'horn', voicing(k, ch, 50), 6, 0.5);
    }
  }
  if (A.choir && bar.type !== 'intro') ev(bar, 0, 'choir', voicing(k, ch, 57), 16, 0.6);
}

function arrangeDrums(A, bar) {
  const { I, pos, len, type } = bar;
  const first = pos === 0;
  const last = pos === len - 1;
  const rng = A.rng;
  const k = A.ks.pc;
  const style = A.drumStyle;
  const fill = last && I > 0.3 && A.loopable;
  if (first && I > 0.45 && type !== 'intro' && style !== 'calm') ev(bar, 0, 'crash', 0, 8, 0.6 + 0.3 * I);
  if (style === 'swing') {
    for (const s of [0, 4, 6, 8, 12, 14]) ev(bar, s, 'ride', 0, 2, s % 4 === 0 ? 0.55 : 0.38);
    ev(bar, 4, 'hat', 0, 1, 0.35);
    ev(bar, 12, 'hat', 0, 1, 0.35);
    if (I > 0.3) for (const s of [0, 4, 8, 12]) ev(bar, s, 'kick', 0, 1, s % 8 ? 0.25 : 0.55);
    const backbeat = I > 0.5 || A.theatre === 'europe';
    if (!fill) {
      if (backbeat) for (const s of [4, 12]) ev(bar, s, 'snare', 0, 1, A.theatre === 'europe' ? 0.55 : 0.45);
      for (const s of [2, 6, 10, 14]) if (rng.chance(0.3)) ev(bar, s, 'snare', 0, 1, 0.14);
    } else {
      for (const s of [8, 10, 12, 14]) ev(bar, s, 'snare', 0, 1, 0.35 + (s - 8) * 0.06);
      ev(bar, 14, 'tom', 45, 1, 0.6);
    }
    if (A.theatre === 'pacific' && I > 0.35) {
      ev(bar, 6, 'tom', 62, 1, 0.3);
      ev(bar, 7, 'tom', 62, 1, 0.22);
      ev(bar, 10, 'woodblock', 81, 1, 0.5);
      if (pos % 2) ev(bar, 14, 'tom', 57, 1, 0.3);
    }
  } else if (style === 'march') {
    if (!fill) {
      for (const [s, v] of A.marchPat) ev(bar, s, 'snare', 0, 1, v * (0.55 + 0.4 * I));
    } else {
      for (const [s, v] of A.marchPat) if (s < 8) ev(bar, s, 'snare', 0, 1, v * (0.55 + 0.4 * I));
      for (let s = 8; s < 15.9; s += 0.5) ev(bar, s, 'snare', 0, 0.5, 0.2 + ((s - 8) / 8) * 0.6);
    }
    ev(bar, 0, 'kick', 0, 1, 0.85);
    ev(bar, 8, 'kick', 0, 1, 0.75);
    if (I > 0.6) ev(bar, 12, 'kick', 0, 1, 0.5);
    if (I > 0.5 && pos % 2 === 1) ev(bar, 0, 'crash', 0, 4, 0.3);
    if (I > 0.7) for (let s = 0; s < 16; s += 2) ev(bar, s, 'hat', 0, 1, s % 4 ? 0.2 : 0.3);
    if (A.theatre === 'pacific' && I > 0.5) ev(bar, 10, 'tom', 45, 1, 0.4);
  } else if (style === 'taiko') {
    for (const [s, v] of A.taikoPat) ev(bar, s, 'taiko', 0, 2, v * (0.6 + 0.4 * I));
    if (I > 0.5) for (let s = 0; s < 16; s += 2) ev(bar, s, 'shime', 0, 1, s % 4 ? 0.3 : 0.45);
    else for (const s of [4, 12]) ev(bar, s, 'shime', 0, 1, 0.45);
    if (I > 0.3) for (const s of A.blockPat) ev(bar, s, 'woodblock', 86, 1, 0.5);
    if (I > 0.75) for (let s = 1; s < 16; s += 2) ev(bar, s, 'hat', 0, 1, 0.15);
    if (fill) for (const s of [12, 13, 14, 15]) ev(bar, s, 'taiko', 0, 1, 0.5 + (s - 12) * 0.12);
  } else if (style === 'orch') {
    ev(bar, 0, 'kick', 0, 1, 0.7);
    ev(bar, 8, 'kick', 0, 1, 0.55);
    if (I > 0.4 && !fill) for (const s of [4, 12]) ev(bar, s, 'snare', 0, 1, 0.5);
    if (I > 0.6) for (let s = 0; s < 16; s += 2) ev(bar, s, 'hat', 0, 1, s % 4 ? 0.18 : 0.28);
    if (first) ev(bar, 0, 'timpani', bassNote(k, bar.chord.root) + 12, 4, 0.7);
    if (fill) {
      for (let s = 8; s < 16; s++) ev(bar, s, 'snare', 0, 1, 0.25 + (s - 8) * 0.06);
      for (const s of [12, 13, 14, 15]) ev(bar, s, 'timpani', bassNote(k, A.mode.dom.root) + 12, 1, 0.4 + (s - 12) * 0.1);
    }
  } else if (style === 'boss') {
    for (const s of A.kickPat) ev(bar, s, 'kick', 0, 1, s % 4 === 0 ? 0.9 : 0.7);
    if (!fill) for (const s of [4, 12]) ev(bar, s, 'snare', 0, 1, 0.8);
    for (let s = 0; s < 16; s++) ev(bar, s, 'hat', 0, 1, s % 2 ? 0.14 : 0.24);
    if (pos % 2 === 0 && !first) ev(bar, 0, 'crash', 0, 4, 0.5);
    if (fill) {
      [70, 66, 62, 58, 55, 52, 48, 45].forEach((m, j) => ev(bar, 8 + j, 'tom', m, 1, 0.6 + j * 0.04));
    }
    if (A.taikoBoss) {
      ev(bar, 0, 'taiko', 0, 2, 0.9);
      ev(bar, 8, 'taiko', 0, 2, 0.75);
      for (const s of [6, 14]) ev(bar, s, 'shime', 0, 1, 0.5);
    }
    if (A.timpani) {
      const tr = bassNote(k, bar.chord.root) + 12;
      ev(bar, 0, 'timpani', tr, 4, 0.9);
      ev(bar, 6, 'timpani', tr - 5, 2, 0.6);
      ev(bar, 10, 'timpani', tr, 2, 0.6);
    }
  } else if (style === 'calm') {
    for (let s = 0; s < 16; s += 2) ev(bar, s, 'hat', 0, 1, s % 4 ? 0.12 : 0.18);
    for (const s of [4, 12]) ev(bar, s, 'brush', 0, 1, 0.5);
    if (pos % 2 === 0) ev(bar, 0, 'kick', 0, 1, 0.3);
    if (A.faction === 'jp') for (const s of [0, 10]) ev(bar, s, 'woodblock', 88, 1, 0.35);
  }
}

function arrangeLead(A, bar) {
  if (!bar.mel || !bar.lead) return;
  const ks = A.ks;
  const inst = bar.lead;
  const oct = LEAD_OCT[inst] || 0;
  const legato = inst === 'koto' || inst === 'bell' ? 1 : 0.92;
  for (const n of bar.mel) {
    const m = ks.leadBase + ks.semis(n.idx) + oct;
    ev(bar, n.s, inst, m, n.d * legato, n.v * bar.leadV);
    if (bar.double) {
      const dm = m + (m < 72 ? 24 : 12) - oct;
      ev(bar, n.s, 'bell', dm, n.d, n.v * 0.45);
    }
    if (bar.octDouble) ev(bar, n.s, 'strlead', m - 12 - oct, n.d * legato, n.v * 0.5);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Song builder
// ─────────────────────────────────────────────────────────────────────────────

/** Normalize a user-supplied music spec (never throws). */
function normalizeSpec(spec) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const kinds = ['title', 'select', 'level', 'boss', 'megaboss', 'debrief', 'victory', 'gameover', 'ending'];
  const kind = kinds.includes(s.kind) ? s.kind : 'level';
  const faction = ['us', 'de', 'jp'].includes(s.faction) ? s.faction : null;
  let theatre = ['pacific', 'europe'].includes(s.theatre) ? s.theatre : null;
  if (!theatre) theatre = faction === 'jp' ? 'pacific' : 'europe';
  const level = clamp(Math.round(num(s.level, 1)), 1, 40);
  const seed = Math.round(num(s.seed, 0)) | 0;
  return { kind, faction, theatre, level, seed };
}

const specKey = (s) => `${s.kind}|${s.faction || '-'}|${s.theatre}|${s.level}|${s.seed}`;

/**
 * Compose a song from a normalized spec.
 * @returns {{bpm:number, stepDur:number, swing:number, bars:Array, loop:boolean, loopBar:number, tail:number, dotted8:number}}
 */
function composeSong(spec) {
  const rng = new Rng(hashStr('music:' + specKey(spec)));
  if (spec.kind === 'victory') return composeVictory(rng, spec);
  if (spec.kind === 'gameover') return composeGameOver(rng, spec);

  const kind = spec.kind;
  const styleName = spec.faction || 'neutral';
  const style = STYLES[styleName];
  const prog = (spec.level - 1) / 39; // 0..1 level progress
  const boss = kind === 'boss' || kind === 'megaboss';
  const calm = kind === 'select' || kind === 'debrief';

  // ── Mode, key, tempo, intensity ─────────────────────────────────────────
  let modeName = rng.weighted(style.modes);
  if (boss) modeName = styleName === 'jp' ? rng.pick(['hirajoshi', 'in', 'minpent']) : 'boss';
  if (kind === 'title' || kind === 'ending' || kind === 'debrief') {
    if (styleName === 'jp') modeName = rng.pick(['yo', 'ryukyu', 'hirajoshi']);
    else if (styleName === 'de' && kind === 'title') modeName = 'harmonic';
    else modeName = 'major';
  }
  const mode = MODES[modeName];
  const keyPc = rng.int(12);
  const ks = makeKey(keyPc, mode.scale);

  let bpm;
  let I;
  let sections;
  let loopFrom = 1;
  switch (kind) {
    case 'boss':
      bpm = 138 + prog * 18 + rng.range(-4, 4);
      I = 0.9;
      sections = [['intro', 2], ['A', 8], ['B', 8], ['A2', 8], ['bridge', 4]];
      break;
    case 'megaboss':
      bpm = 124 + rng.range(-4, 8);
      I = 1;
      sections = [['intro', 4], ['A', 8], ['B', 8], ['bridge', 4], ['A2', 8]];
      break;
    case 'title':
      bpm = 112 + rng.range(-4, 6);
      I = 0.75;
      sections = [['intro', 2], ['A', 8], ['B', 8], ['A2', 8]];
      break;
    case 'ending':
      bpm = 108 + rng.range(-4, 6);
      I = 0.85;
      sections = [['intro', 2], ['A', 8], ['B', 8], ['A2', 8], ['bridge', 8], ['B', 8], ['A2', 8]];
      break;
    case 'select':
      bpm = 84 + rng.range(0, 10);
      I = 0.2;
      sections = [['A', 8], ['B', 8]];
      loopFrom = 0;
      break;
    case 'debrief':
      bpm = 80 + rng.range(0, 8);
      I = 0.25;
      sections = [['A', 8]];
      loopFrom = 0;
      break;
    default:
      // 'level'
      bpm = style.bpm[0] + (style.bpm[1] - style.bpm[0]) * (0.75 * prog + 0.25 * rng.next());
      I = clamp(0.35 + 0.6 * prog + rng.range(-0.05, 0.05), 0.3, 1);
      sections = [['intro', rng.pick([2, 4])], ['A', 8], ['B', 8], ['A2', 8], ['bridge', rng.pick([4, 8])]];
  }
  bpm = clamp(bpm, 76, 160);

  // ── Arrangement context ─────────────────────────────────────────────────
  const A = {
    rng,
    ks,
    mode,
    faction: styleName,
    theatre: spec.theatre,
    boss,
    loopable: true,
    choir: kind === 'megaboss' || (kind === 'ending' && rng.chance(0.5)),
    timpani: kind === 'megaboss',
    taikoBoss: boss && (styleName === 'jp' || spec.theatre === 'pacific'),
    bassStyle: boss ? 'ostinato' : calm ? 'calm' : kind === 'title' || kind === 'ending' ? (styleName === 'us' ? 'walk' : style.bass === 'jp' ? 'jp' : 'heroic') : style.bass,
    compStyle: boss ? (styleName === 'jp' ? 'koto' : 'ostinato') : calm ? 'calm' : style.comp,
    drumStyle: boss ? 'boss' : calm ? 'calm' : style.drums,
    stabPat: rng.pick([[0, 6], [6, 14], [2, 8, 14], [0, 10], [6, 10]]),
    ostPat: rng.pick([[0, 1, 2, 1], [0, 1, 2, 3], [0, 0, 1, 2], [0, 2, 1, 2]]),
    ost16: rng.chance(0.5),
    ostOct: rng.pick([[6, 14], [4, 12], [2, 10], [6, 10]]),
    gallop: boss && rng.chance(0.5),
    marchPat: rng.pick([
      [[0, 1], [3, 0.35], [4, 0.6], [6, 0.5], [8, 0.9], [11, 0.35], [12, 0.6], [14, 0.5]],
      [[0, 1], [2, 0.4], [4, 0.7], [8, 0.9], [10, 0.4], [12, 0.7], [13, 0.35], [14, 0.5], [15, 0.35]],
      [[0, 1], [4, 0.6], [6, 0.4], [7, 0.4], [8, 0.9], [12, 0.6], [14, 0.4], [15, 0.4]],
    ]),
    taikoPat: rng.pick([
      [[0, 1], [10, 0.7], [12, 0.8]],
      [[0, 1], [6, 0.6], [8, 0.9], [14, 0.6]],
      [[0, 1], [3, 0.5], [8, 0.9], [11, 0.5]],
    ]),
    blockPat: rng.pick([[2, 10], [6, 14], [3, 11, 14]]),
    kotoPat: rng.pick([[0, 3, 6, 8, 11, 14], [0, 2, 4, 8, 10, 12], [0, 4, 6, 10, 12]]),
    kotoUp: rng.chance(0.6),
    kickPat: rng.pick([[0, 3, 6, 8, 10], [0, 2, 8, 10, 11], [0, 6, 8, 11, 14], [0, 3, 8, 11]]),
  };
  if (kind === 'title' && !spec.faction) A.drumStyle = 'orch';

  // ── Harmony ─────────────────────────────────────────────────────────────
  let colorize = (c) => c;
  if (styleName === 'us' && !boss) {
    const majCol = rng.pick(['6', 'maj7', 'M']);
    colorize = (c) => {
      if (c.q === 'M') return CH(c.root, c.root === 7 ? '7' : majCol);
      if (c.q === 'm') return CH(c.root, 'm7');
      return c;
    };
  }
  const progA = rng.pick(mode.progs);
  let progB = rng.pick(mode.progs);
  if (progB === progA && mode.progs.length > 1) progB = mode.progs[(mode.progs.indexOf(progA) + 1) % mode.progs.length];
  const progBr = rng.pick(mode.bridge);
  const tonic = progA[0];
  const dom = mode.dom;
  const harm = {
    intro: (n) => (n === 2 ? [tonic, dom] : [tonic, tonic, progA[2], dom]),
    A: () => [...progA, progA[0], progA[1], dom, tonic],
    B: () => [...progB, progB[0], progB[1], progB[2], dom],
    bridge: (n) => (n === 4 ? [...progBr.slice(0, 3), dom] : [...progBr, ...progBr.slice(0, 3), dom]),
  };
  harm.A2 = harm.A;

  // ── Melody ──────────────────────────────────────────────────────────────
  const rhythms = boss ? RH.boss : calm ? RH.calm : style.rhythms;
  const motifsA = [0, 1, 2, 3].map(() => genMotif(rng, rhythms));
  const motifsB = [0, 1, 2, 3].map(() => genMotif(rng, rhythms));
  const planA = rng.pick([PLANS.AABA, PLANS.ABAC]);
  const planB = rng.pick([PLANS.AABA, PLANS.ABAC]);
  const chA = harm.A().map(colorize);
  const chB = harm.B().map(colorize);
  let idx = Math.round(ks.n * 0.7);
  const melA = genPhrase(rng, ks, chA, planA.bars, motifsA, idx);
  idx = melA.idx + 2;
  const melB = genPhrase(rng, ks, chB, planB.bars, motifsB, idx);
  const melA2 = varyPhrase(rng, ks, melA.bars);

  // ── Lay out sections ────────────────────────────────────────────────────
  let leadA = style.lead;
  let leadB = style.leadB;
  let resp = style.resp;
  let bridgeLead = style.bridgeLead;
  if (kind === 'select') {
    leadA = styleName === 'jp' ? 'flute' : 'bell';
    leadB = styleName === 'jp' ? 'koto' : styleName === 'us' ? 'reed' : 'strlead';
    resp = leadA;
  } else if (kind === 'debrief') {
    leadA = styleName === 'jp' ? 'koto' : styleName === 'us' ? 'reed' : 'strlead';
  } else if (kind === 'title' || kind === 'ending') {
    leadA = styleName === 'jp' ? 'flute' : 'brass';
  }
  const slots = [];
  const secI = { intro: 0.7, A: 1, B: 0.95, A2: 1.15, bridge: 0.6 };
  for (const [type, nBars] of sections) {
    let chords;
    let mel = null;
    let lead = null;
    let respBars = [];
    if (type === 'intro') chords = harm.intro(nBars);
    else if (type === 'bridge') {
      chords = harm.bridge(nBars).map(colorize);
      const plan = nBars === 4 ? [0, 1, 0, 'half'] : planA.bars;
      mel = genPhrase(rng, ks, chords, plan, motifsA, Math.round(ks.n * 0.5)).bars;
      lead = bridgeLead;
    } else if (type === 'A' || type === 'A2') {
      chords = chA;
      mel = type === 'A' ? melA.bars : melA2;
      lead = leadA;
      if (rng.chance(0.5) || kind === 'level') respBars = planA.resp;
    } else {
      chords = chB;
      mel = melB.bars;
      lead = leadB;
    }
    for (let i = 0; i < nBars; i++) {
      const sI = clamp(I * secI[type], 0.1, 1);
      slots.push({
        type,
        pos: i,
        len: nBars,
        chord: chords[i % chords.length],
        mel: mel ? mel[i % mel.length] : null,
        lead: respBars.includes(i) && type !== 'A2' ? resp : lead,
        leadV: type === 'bridge' ? 0.7 : 1,
        double: type === 'A2' && sI > 0.55,
        octDouble: type === 'A2' && sI > 0.85 && styleName !== 'jp' && !calm,
        I: sI,
      });
    }
  }
  const loopBar = sections.slice(0, loopFrom).reduce((a, s) => a + s[1], 0);
  const bars = slots.map((sl, j) => {
    const nxt = slots[j + 1] || slots[loopBar];
    const bar = { ...sl, next: nxt.chord, ev: [] };
    arrangeBass(A, bar);
    arrangeComp(A, bar);
    arrangeDrums(A, bar);
    arrangeLead(A, bar);
    return finalizeBar(bar);
  });
  const swing = boss || calm ? 0 : style.swing;
  return makeSong(bpm, swing, bars, true, loopBar, 0);
}

/** Victory fanfare (~5 s): brass call over a snare roll, then a big final chord. */
function composeVictory(rng, spec) {
  const fac = spec.faction || 'neutral';
  const keyPc = rng.int(12);
  const base = keyPc <= 6 ? 60 + keyPc : 48 + keyPc;
  const lead = fac === 'jp' ? 'flute' : 'brass';
  const figs = [
    [[0, 2, -5], [2, 2, 0], [4, 2, 4], [6, 2, 7], [8, 4, 12], [12, 2, 7], [14, 2, 12]],
    [[0, 3, 0], [3, 1, 0], [4, 4, 7], [8, 3, 4], [11, 1, 7], [12, 4, 9]],
    [[0, 4, 7], [4, 2, 4], [6, 2, 7], [8, 2, 9], [10, 2, 11], [12, 4, 14]],
  ];
  const fig = rng.pick(figs);
  const b1 = { ev: [] };
  const b2 = { ev: [] };
  for (const [s, d, n] of fig) ev(b1, s, lead, base + n + (lead === 'flute' ? 12 : 0), d * 0.9, 0.9);
  ev(b1, 0, 'strings', [base - 12, base - 5, base + 4], 16, 0.5);
  ev(b1, 0, 'bass', bassNote(keyPc, 0), 7, 0.8);
  ev(b1, 8, 'bass', bassNote(keyPc, 5), 7, 0.8);
  for (let s = 8; s < 15.9; s += 0.5) ev(b1, s, 'snare', 0, 0.5, 0.2 + ((s - 8) / 8) * 0.6);
  ev(b1, 0, 'timpani', bassNote(keyPc, 0) + 12, 4, 0.7);
  const fin = [base, base + 4, base + 7, base + 12];
  ev(b2, 0, lead, base + 12 + (lead === 'flute' ? 12 : 0), 14, 1);
  ev(b2, 0, 'brass', fin.slice(0, 3), 14, 0.8);
  ev(b2, 0, 'strings', fin.map((m) => m - 12), 16, 0.7);
  ev(b2, 0, 'bass', bassNote(keyPc, 0), 14, 1);
  ev(b2, 0, 'crash', 0, 8, 1);
  ev(b2, 0, 'kick', 0, 1, 1);
  ev(b2, 0, fac === 'jp' ? 'taiko' : 'timpani', bassNote(keyPc, 0) + 12, 8, 1);
  ev(b2, 0, 'bell', base + 24, 8, 0.6);
  ev(b2, 2, 'bell', base + 28, 8, 0.5);
  ev(b2, 4, 'bell', base + 31, 8, 0.5);
  return makeSong(100, 0, [finalizeBar(b1), finalizeBar(b2)], false, 0, 2.5);
}

/** Game-over phrase (~6 s): slow descending minor line, then silence. */
function composeGameOver(rng, spec) {
  const keyPc = rng.int(12);
  const base = keyPc <= 6 ? 60 + keyPc : 48 + keyPc;
  const lead = spec.faction === 'jp' ? 'flute' : spec.faction === 'us' ? 'reed' : 'strlead';
  const lines = [
    [7, 5, 3, 2],
    [8, 7, 3, 2],
    [3, 2, -1, -2],
  ];
  const line = rng.pick(lines);
  const b1 = { ev: [] };
  const b2 = { ev: [] };
  line.forEach((n, j) => ev(b1, j * 4, lead, base + n + (lead === 'flute' ? 12 : 0), 3.8, 0.8 - j * 0.05));
  ev(b1, 0, 'strings', [base - 12, base - 9, base - 5], 8, 0.55);
  ev(b1, 8, 'strings', [base - 7, base - 4, base], 8, 0.5);
  ev(b1, 0, 'bass', bassNote(keyPc, 0), 8, 0.7);
  ev(b1, 8, 'bass', bassNote(keyPc, 5), 8, 0.6);
  ev(b1, 0, 'timpani', bassNote(keyPc, 0) + 12, 4, 0.5);
  ev(b2, 0, lead, base + (lead === 'flute' ? 12 : 0), 12, 0.7);
  ev(b2, 0, 'strings', [base - 12, base - 9, base - 5, base], 14, 0.5);
  ev(b2, 0, 'bass', bassNote(keyPc, 0), 14, 0.6);
  ev(b2, 0, 'timpani', bassNote(keyPc, 0) + 12, 4, 0.4);
  return makeSong(76, 0, [finalizeBar(b1), finalizeBar(b2)], false, 0, 2.5);
}

/** Bucket a bar's events by integer step for fast lookup by the scheduler. */
function finalizeBar(bar) {
  const steps = new Array(STEPS);
  bar.ev.sort((a, b) => a.s - b.s);
  for (const e of bar.ev) {
    const k = clamp(Math.floor(e.s), 0, STEPS - 1);
    (steps[k] || (steps[k] = [])).push(e);
  }
  return { steps, type: bar.type || 'jingle' };
}

function makeSong(bpm, swing, bars, loop, loopBar, tail) {
  const beat = 60 / bpm;
  return { bpm, stepDur: beat / 4, swing, bars, loop, loopBar, tail, dotted8: beat * 0.75 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Track titles (original, procedural)
// ─────────────────────────────────────────────────────────────────────────────

const PLACES = {
  pacific: [
    'the Coral Sea', 'Midway', 'the Solomons', 'Guadalcanal', 'Leyte Gulf', 'the Marianas', 'Okinawa', 'Rabaul',
    'Iwo Jima', 'Truk Lagoon', 'the Philippine Sea', 'the Bismarck Sea', 'Wake Island', 'Tarawa', 'Saipan',
    'the Slot', 'Bougainville', 'the Java Sea', 'Santa Cruz', 'the Aleutians', 'New Guinea', 'Formosa',
  ],
  europe: [
    'the Rhine', 'the Channel', 'Normandy', 'the Ardennes', 'the Ruhr', 'Kent', 'Dover', 'Malta', 'Sicily',
    'Arnhem', 'Bastogne', 'the North Sea', 'the Baltic', 'the Danube', 'the Alps', 'Calais', 'the Low Countries',
    'Monte Cassino', 'the Elbe', 'Anzio', 'the Moselle', 'Hamburg',
  ],
};
const T_TIME = ['Dawn', 'Dusk', 'First Light', 'Midnight', 'Noon', 'Sunset', 'Twilight', 'Daybreak', 'Nightfall'];
const T_ADJ = [
  'Iron', 'Silver', 'Burning', 'Silent', 'Crimson', 'Distant', 'Restless', 'Thundering', 'Broken', 'Golden',
  'Steel', 'Scarlet', 'Lonely', 'Shattered', 'Endless', 'Rising', 'Storm-Grey', 'Copper',
];
const T_NOUN = [
  'Patrol', 'Intercept', 'Sortie', 'Run', 'Strike', 'Raid', 'Skies', 'Thunder', 'Vigil', 'Escort',
  'Squadron', 'Crossing', 'Pursuit', 'Gauntlet', 'Convoy', 'Overture', 'Watch', 'Rendezvous',
];
const T_TPL = {
  level: [
    '{P} {N}', 'Over {Pt} at {T}', '{A} Skies over {Pt}', 'Wings over {Pt}', '{T} over {Pt}', 'Sortie to {Pt}',
    '{A} {N}', 'The {P} {N}', '{N} at {T}', 'Contrails over {Pt}', 'High Above {Pt}', '{A} Wings over {Pt}',
  ],
  boss: ['{A} Fortress', 'Duel above {Pt}', 'The {A} Giant', 'Showdown over {Pt}', 'Storm over {Pt}', '{A} Colossus', 'The Iron Wall of {Pt}'],
  megaboss: ['Leviathan of {Pt}', 'Titan over {Pt}', 'Wrath of the {A} Titan', 'Last Stand over {Pt}', 'Fall of the {A} Citadel'],
  title: ['Wings of Valor', '{A} Squadron', 'Above the Clouds', 'Contrails', 'Sky over {Pt}', 'The {A} Sky', 'Valor at {T}'],
  select: ['Briefing Room', 'Ready Room', 'Radio Silence', 'Flight Plan', 'Chart Table', 'Hangar Talk', 'Orders at {T}'],
  debrief: ['After the Sortie', 'Safe Landing', 'Mess Hall at {T}', 'Counting the Holes', 'Home Field', 'Quiet Hangar'],
  victory: ['Mission Accomplished', 'Wheels Down', 'Victory Roll', 'Colours Raised'],
  gameover: ['Lost over {Pt}', 'Empty Sky', 'Last Transmission', 'The {A} Silence'],
  ending: ['Homeward Bound', 'The Long Flight Home', 'Peace over {Pt}', '{T} of a New Day', 'Wings Folded'],
};

/** Deterministic Fisher-Yates shuffle (returns a copy). */
function shuffled(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Generate an original, deterministic track title for a normalized spec.
 * For 'level' tracks the place and template are taken from permutations shared
 * by the whole campaign (faction + theatre + seed), indexed by level, so the
 * 40 levels of one campaign get (almost always) distinct titles.
 */
function makeTitle(spec) {
  const rng = new Rng(hashStr('title:' + specKey(spec)));
  const places = PLACES[spec.theatre] || PLACES.europe;
  const tpls = T_TPL[spec.kind] || T_TPL.level;
  let tpl;
  let place;
  if (spec.kind === 'level') {
    const camp = new Rng(hashStr(`titles:${spec.faction || '-'}|${spec.theatre}|${spec.seed}`));
    const pp = shuffled(camp, places);
    const tp = shuffled(camp, tpls);
    place = pp[(spec.level - 1) % pp.length];
    tpl = tp[(spec.level - 1) % tp.length];
  } else {
    tpl = rng.pick(tpls);
    place = rng.pick(places);
  }
  const bare = place.replace(/^the /, '');
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  return tpl
    .replace('{Pt}', place)
    .replace('{P}', bare)
    .replace('{T}', rng.pick(T_TIME))
    .replace('{A}', rng.pick(T_ADJ))
    .replace('{N}', rng.pick(T_NOUN))
    .split(' ')
    .map((w, i) => (i === 0 ? cap(w) : w))
    .join(' ');
}

// ─────────────────────────────────────────────────────────────────────────────
// Sound effects: name -> { limit: [maxVoices, minInterval], gain, rev, play }
// play(V, out, t, pitch) builds the sound into `out` (already panned).
// ─────────────────────────────────────────────────────────────────────────────

/** Short arpeggio helper for chimes / jingles. */
function arp(V, out, t, notes, stepT, type, peak, dec) {
  notes.forEach((m, j) => {
    const tt = t + j * stepT;
    const o = V.osc(type, mtof(m), tt, tt + dec + 0.02);
    const g = V.gain(0);
    o.connect(g).connect(out);
    perc(g.gain, tt, peak, dec);
  });
}

/** Noise burst through a filter with a percussive envelope. */
function noiseHit(V, out, t, type, f, q, peak, dec, fTo) {
  const n = V.noise(t, t + dec + 0.02);
  const fl = V.filter(type, f, q);
  if (fTo) sweep(fl.frequency, t, f, fTo, dec);
  const g = V.gain(0);
  n.connect(fl).connect(g).connect(out);
  perc(g.gain, t, peak, dec);
  return fl;
}

/** Pitch-dropping sine thump. */
function thump(V, out, t, f0, f1, peak, dec) {
  const o = V.osc('sine', f0, t, t + dec + 0.02);
  sweep(o.frequency, t, f0, f1, dec * 0.8);
  const g = V.gain(0);
  o.connect(g).connect(out);
  perc(g.gain, t, peak, dec);
}

let crunchCurve = null;
function getCrunch() {
  if (crunchCurve) return crunchCurve;
  const n = 1024;
  crunchCurve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    crunchCurve[i] = Math.tanh(x * 6) * 0.8 + Math.sign(x) * 0.2 * Math.round(Math.abs(x) * 4) / 4;
  }
  return crunchCurve;
}

const SFX = {
  shoot: {
    limit: [5, 0.03],
    gain: 0.45,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'bandpass', 2600 * p * (0.9 + Math.random() * 0.2), 0.9, 0.5, 0.05);
      const s = V.osc('square', 230 * p, t, t + 0.05);
      sweep(s.frequency, t, 230 * p, 70 * p, 0.04);
      const g = V.gain(0);
      s.connect(g).connect(out);
      perc(g.gain, t, 0.16, 0.035);
    },
  },
  shootHeavy: {
    limit: [3, 0.06],
    gain: 0.55,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'lowpass', 2200 * p, 1, 0.6, 0.16, 300 * p);
      thump(V, out, t, 130 * p, 45 * p, 0.55, 0.14);
    },
  },
  enemyShoot: {
    limit: [4, 0.04],
    gain: 0.3,
    play(V, out, t, p) {
      const o = V.osc('triangle', 1100 * p, t, t + 0.1);
      sweep(o.frequency, t, 1100 * p, 520 * p, 0.08);
      const g = V.gain(0);
      o.connect(g).connect(out);
      perc(g.gain, t, 0.35, 0.09);
      noiseHit(V, out, t, 'bandpass', 4200 * p, 1.5, 0.12, 0.03);
    },
  },
  rocket: {
    limit: [3, 0.08],
    gain: 0.75,
    rev: 0.15,
    play(V, out, t, p) {
      const n = V.noise(t, t + 0.75);
      const bp = V.filter('bandpass', 300 * p, 2);
      sweep(bp.frequency, t, 300 * p, 2600 * p, 0.45);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.55, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
      n.connect(bp).connect(g).connect(out);
      const o = V.osc('sawtooth', 90 * p, t, t + 0.55);
      sweep(o.frequency, t, 90 * p, 170 * p, 0.4);
      const lp = V.filter('lowpass', 600);
      const og = V.gain(0);
      o.connect(lp).connect(og).connect(out);
      perc(og.gain, t, 0.15, 0.5);
    },
  },
  hit: {
    limit: [5, 0.025],
    gain: 0.35,
    play(V, out, t, p) {
      for (const [f, a] of [
        [1500, 0.12],
        [2230, 0.08],
      ]) {
        const o = V.osc('square', f * p * (0.95 + Math.random() * 0.1), t, t + 0.06);
        const g = V.gain(0);
        o.connect(g).connect(out);
        perc(g.gain, t, a, 0.05);
      }
      noiseHit(V, out, t, 'highpass', 3000, 0.7, 0.3, 0.03);
    },
  },
  hitPlayer: {
    limit: [2, 0.08],
    gain: 0.6,
    play(V, out, t, p) {
      const sh = V.add(V.ctx.createWaveShaper());
      sh.curve = getCrunch();
      const g = V.gain(0);
      sh.connect(g).connect(out);
      perc(g.gain, t, 0.35, 0.28);
      const n = V.noise(t, t + 0.3);
      const lp = V.filter('lowpass', 2500 * p);
      n.connect(lp).connect(sh);
      const o = V.osc('square', 120 * p, t, t + 0.25);
      sweep(o.frequency, t, 120 * p, 45 * p, 0.2);
      const og = V.gain(0.6);
      o.connect(og).connect(sh);
    },
  },
  shieldHit: {
    limit: [3, 0.05],
    gain: 0.35,
    rev: 0.2,
    play(V, out, t, p) {
      for (const [f, a] of [
        [700, 0.25],
        [1050, 0.15],
      ]) {
        const o = V.osc('sine', f * p, t, t + 0.32);
        sweep(o.frequency, t, f * p, f * 2 * p, 0.15);
        const g = V.gain(0);
        o.connect(g).connect(out);
        perc(g.gain, t, a, 0.3);
      }
      noiseHit(V, out, t, 'bandpass', 5000, 2, 0.12, 0.08);
    },
  },
  explodeSmall: {
    limit: [4, 0.04],
    gain: 0.6,
    rev: 0.3,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'lowpass', 3000 * p, 0.8, 0.7, 0.55, 200 * p);
      thump(V, out, t, 95 * p, 35 * p, 0.5, 0.3);
    },
  },
  explodeBig: {
    limit: [3, 0.08],
    gain: 0.7,
    rev: 0.45,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'lowpass', 1800 * p, 0.9, 0.9, 1.4, 120 * p);
      thump(V, out, t, 75 * p, 28 * p, 0.7, 0.9);
      noiseHit(V, out, t + 0.12, 'bandpass', 900 * p, 1, 0.4, 0.4, 400 * p);
      noiseHit(V, out, t + 0.3, 'bandpass', 1300 * p, 1.2, 0.2, 0.3);
    },
  },
  explodeHuge: {
    limit: [1, 0.5],
    gain: 0.8,
    rev: 0.6,
    play(V, out, t, p) {
      const n = V.noise(t, t + 3.3);
      const lp = V.filter('lowpass', 1400 * p, 0.8);
      sweep(lp.frequency, t, 1400 * p, 60 * p, 3.1);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(1, t + 0.02);
      g.gain.setTargetAtTime(0, t + 0.3, 0.8);
      n.connect(lp).connect(g).connect(out);
      thump(V, out, t, 60 * p, 22 * p, 0.8, 3);
      const offs = [0.15, 0.45, 0.8, 1.2, 1.7];
      for (const o of offs) noiseHit(V, out, t + o, 'bandpass', (600 + Math.random() * 900) * p, 1, 0.45 - o * 0.15, 0.35, 200 * p);
      thump(V, out, t + 0.5, 50 * p, 25 * p, 0.5, 1.5);
    },
  },
  bombDrop: {
    limit: [3, 0.1],
    gain: 0.4,
    play(V, out, t, p) {
      const o = V.osc('sine', 1800 * p, t, t + 0.68);
      o.frequency.setValueAtTime(1800 * p, t);
      o.frequency.linearRampToValueAtTime(450 * p, t + 0.62);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.05);
      g.gain.linearRampToValueAtTime(0.3, t + 0.55);
      g.gain.linearRampToValueAtTime(0, t + 0.65);
      o.connect(g).connect(out);
    },
  },
  bombHit: {
    limit: [3, 0.06],
    gain: 0.7,
    rev: 0.35,
    play(V, out, t, p) {
      thump(V, out, t, 85 * p, 30 * p, 0.9, 0.6);
      noiseHit(V, out, t, 'lowpass', 800 * p, 1, 0.8, 0.7, 150 * p);
    },
  },
  splash: {
    limit: [3, 0.06],
    gain: 0.5,
    rev: 0.25,
    play(V, out, t, p) {
      const n = V.noise(t, t + 0.7);
      const bp = V.filter('bandpass', 1200 * p, 0.8);
      sweep(bp.frequency, t, 1200 * p, 350 * p, 0.6);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.7, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
      n.connect(bp).connect(g).connect(out);
      noiseHit(V, out, t + 0.04, 'highpass', 4000 * p, 0.7, 0.25, 0.4);
      thump(V, out, t, 110 * p, 50 * p, 0.3, 0.2);
    },
  },
  flak: {
    limit: [4, 0.05],
    gain: 0.5,
    rev: 0.4,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'bandpass', 1100 * p, 1.2, 0.8, 0.2);
      thump(V, out, t, 170 * p, 60 * p, 0.5, 0.12);
    },
  },
  powerup: {
    limit: [2, 0.1],
    gain: 0.55,
    rev: 0.2,
    play(V, out, t, p) {
      const base = 72 + 12 * Math.log2(p);
      arp(V, out, t, [0, 4, 7, 12, 16].map((x) => base + x), 0.05, 'square', 0.12, 0.12);
      arp(V, out, t, [0, 4, 7, 12, 16].map((x) => base + x + 12), 0.05, 'triangle', 0.15, 0.2);
    },
  },
  medal: {
    limit: [3, 0.06],
    gain: 0.6,
    rev: 0.35,
    play(V, out, t, p) {
      const b = 88 + 12 * Math.log2(p);
      INSTR.bell(V, out, t, b, 0.5, 1);
      INSTR.bell(V, out, t + 0.08, b + 7, 0.6, 1);
    },
  },
  extraLife: {
    limit: [1, 0.4],
    gain: 0.45,
    rev: 0.3,
    play(V, out, t, p) {
      const b = 72 + 12 * Math.log2(p);
      const seq = [0, 4, 7, 12, 7, 12, 16, 19].map((x) => b + x);
      arp(V, out, t, seq, 0.07, 'triangle', 0.25, 0.18);
      arp(V, out, t, seq.map((m) => m + 12), 0.07, 'square', 0.05, 0.1);
      INSTR.bell(V, out, t + 0.56, b + 24, 0.5, 1);
    },
  },
  repair: {
    limit: [1, 0.3],
    gain: 0.3,
    play(V, out, t, p) {
      const o = V.osc('sine', 400 * p, t, t + 0.6);
      sweep(o.frequency, t, 400 * p, 900 * p, 0.5);
      const trem = V.osc('square', 14, t, t + 0.6);
      const tg = V.gain(0.5);
      const g = V.gain(0);
      trem.connect(tg).connect(g.gain);
      o.connect(g).connect(out);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.25, t + 0.05);
      g.gain.linearRampToValueAtTime(0, t + 0.58);
      arp(V, out, t + 0.1, [67, 72, 76].map((m) => m + 12 * Math.log2(p)), 0.12, 'triangle', 0.2, 0.15);
    },
  },
  roll: {
    limit: [1, 0.2],
    gain: 0.5,
    play(V, out, t, p) {
      const n = V.noise(t, t + 0.6);
      const bp = V.filter('bandpass', 400 * p, 1.5);
      bp.frequency.setValueAtTime(400 * p, t);
      bp.frequency.exponentialRampToValueAtTime(1800 * p, t + 0.25);
      bp.frequency.exponentialRampToValueAtTime(500 * p, t + 0.55);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.5, t + 0.2);
      g.gain.linearRampToValueAtTime(0, t + 0.58);
      n.connect(bp).connect(g).connect(out);
    },
  },
  dive: {
    limit: [1, 0.3],
    gain: 0.8,
    play(V, out, t, p) {
      const n = V.noise(t, t + 1);
      const bp = V.filter('bandpass', 600 * p, 1.2);
      sweep(bp.frequency, t, 600 * p, 2200 * p, 0.9);
      const g = V.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.4, t + 0.6);
      g.gain.linearRampToValueAtTime(0, t + 0.95);
      n.connect(bp).connect(g).connect(out);
      const o = V.osc('sawtooth', 300 * p, t, t + 1);
      sweep(o.frequency, t, 300 * p, 620 * p, 0.9);
      const lp = V.filter('lowpass', 1500);
      const og = V.gain(0);
      og.gain.setValueAtTime(0, t);
      og.gain.linearRampToValueAtTime(0.07, t + 0.6);
      og.gain.linearRampToValueAtTime(0, t + 0.95);
      o.connect(lp).connect(og).connect(out);
    },
  },
  alarm: {
    limit: [1, 1.5],
    gain: 0.4,
    rev: 0.2,
    play(V, out, t, p) {
      const end = t + 2.05;
      const lp = V.filter('lowpass', 2200, 1);
      const g = V.gain(0);
      for (const dt of [0, 9]) {
        const o = V.osc('sawtooth', 600 * p, t, end);
        o.detune.value = dt;
        for (let k = 0; k < 2; k++) {
          const t0 = t + k * 1;
          o.frequency.setValueAtTime(600 * p, t0);
          o.frequency.linearRampToValueAtTime(900 * p, t0 + 0.5);
          o.frequency.linearRampToValueAtTime(600 * p, t0 + 1);
        }
        o.connect(lp);
      }
      lp.connect(g).connect(out);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.2, t + 0.08);
      g.gain.setValueAtTime(0.2, t + 1.85);
      g.gain.linearRampToValueAtTime(0, t + 2);
    },
  },
  lowHealth: {
    limit: [1, 0.25],
    gain: 0.6,
    play(V, out, t, p) {
      for (const dt of [0, 0.12]) {
        const o = V.osc('square', 880 * p, t + dt, t + dt + 0.08);
        const g = V.gain(0);
        o.connect(g).connect(out);
        g.gain.setValueAtTime(0, t + dt);
        g.gain.linearRampToValueAtTime(0.15, t + dt + 0.005);
        g.gain.setValueAtTime(0.15, t + dt + 0.065);
        g.gain.linearRampToValueAtTime(0, t + dt + 0.075);
      }
    },
  },
  levelClear: {
    limit: [1, 1],
    gain: 0.8,
    rev: 0.35,
    play(V, out, t, p) {
      const b = 67 + Math.round(12 * Math.log2(p));
      const notes = [
        [0, 0.11, 0],
        [0.11, 0.11, 4],
        [0.22, 0.11, 7],
        [0.36, 0.2, 12],
        [0.6, 0.12, 9],
        [0.74, 1.1, 12],
      ];
      for (const [dt, d, n] of notes) INSTR.brass(V, out, t + dt, b + n, d, 0.9);
      for (const n of [0, 4, 7]) INSTR.brass(V, out, t + 0.74, b - 12 + n, 1.1, 0.7);
      for (const n of [-12, -5, 4]) INSTR.strings(V, out, t + 0.74, b + n, 1.2, 0.9);
      for (let k = 0; k < 10; k++) INSTR.snare(V, out, t + k * 0.036, 0, 0, 0.15 + k * 0.05);
      INSTR.crash(V, out, t + 0.74, 0, 0, 0.8);
      INSTR.timpani(V, out, t + 0.74, b - 24, 0, 0.9);
    },
  },
  levelUp: {
    limit: [2, 0.15],
    gain: 0.5,
    rev: 0.3,
    play(V, out, t, p) {
      const b = 84 + 12 * Math.log2(p);
      [0, 4, 7, 12, 16].forEach((x, j) => INSTR.bell(V, out, t + j * 0.045, b + x, 0.3, 0.9));
      noiseHit(V, out, t, 'highpass', 8000, 0.7, 0.08, 0.4);
    },
  },
  coin: {
    limit: [2, 0.1],
    gain: 0.35,
    play(V, out, t, p) {
      const b = 79 + 12 * Math.log2(p);
      arp(V, out, t, [b, b + 7, b + 12], 0.06, 'triangle', 0.3, 0.2);
      arp(V, out, t, [b, b + 7, b + 12], 0.06, 'square', 0.06, 0.12);
    },
  },
  gameOverSting: {
    limit: [1, 1],
    gain: 0.75,
    rev: 0.45,
    play(V, out, t, p) {
      const b = 67 + Math.round(12 * Math.log2(p));
      [
        [0, 0.3, 0],
        [0.32, 0.3, -4],
        [0.64, 0.3, -5],
        [0.96, 1.1, -7],
      ].forEach(([dt, d, n]) => INSTR.horn(V, out, t + dt, b + n, d, 0.9));
      for (const n of [-19, -16, -12]) INSTR.strings(V, out, t + 0.96, b + n, 1.2, 0.9);
      INSTR.timpani(V, out, t + 0.96, b - 31, 0, 0.7);
    },
  },
  menuMove: {
    limit: [3, 0.03],
    gain: 0.45,
    play(V, out, t, p) {
      const o = V.osc('square', 1320 * p, t, t + 0.04);
      const lp = V.filter('lowpass', 4000);
      const g = V.gain(0);
      o.connect(lp).connect(g).connect(out);
      perc(g.gain, t, 0.12, 0.03);
    },
  },
  menuSelect: {
    limit: [2, 0.06],
    gain: 0.3,
    play(V, out, t, p) {
      arp(V, out, t, [76, 83].map((m) => m + 12 * Math.log2(p)), 0.06, 'triangle', 0.3, 0.14);
      arp(V, out, t, [76, 83].map((m) => m + 12 * Math.log2(p)), 0.06, 'square', 0.05, 0.08);
    },
  },
  menuBack: {
    limit: [2, 0.06],
    gain: 0.3,
    play(V, out, t, p) {
      arp(V, out, t, [81, 74].map((m) => m + 12 * Math.log2(p)), 0.06, 'triangle', 0.3, 0.12);
    },
  },
  menuError: {
    limit: [1, 0.2],
    gain: 0.25,
    play(V, out, t, p) {
      const lp = V.filter('lowpass', 1200);
      const g = V.gain(0);
      lp.connect(g).connect(out);
      for (const dt of [0, 0.1]) V.osc('square', 150 * p, t + dt, t + dt + 0.08).connect(lp);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.25, t + 0.005);
      g.gain.setValueAtTime(0.25, t + 0.17);
      g.gain.linearRampToValueAtTime(0, t + 0.18);
    },
  },
  type: {
    limit: [4, 0.02],
    gain: 0.3,
    play(V, out, t, p) {
      noiseHit(V, out, t, 'highpass', 3500 * p, 0.7, 0.3, 0.018);
      const o = V.osc('square', 1800 * p, t, t + 0.015);
      const g = V.gain(0);
      o.connect(g).connect(out);
      perc(g.gain, t, 0.05, 0.012);
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// AudioEngine (public API)
// ─────────────────────────────────────────────────────────────────────────────

export class AudioEngine {
  constructor() {
    /** @type {AudioContext|null} */
    this._ctx = null;
    this._vol = { master: 0.8, music: 0.7, sfx: 0.9 };
    this._paused = false;
    this._pendingSpec = null; // last requested music spec (played on unlock)
    this._tracks = []; // playing music tracks (more than one while cross-fading)
    this._current = null;
    this._timer = null;
    this._mvoices = 0;
    this._sfxState = Object.create(null);
    this._sfxTotal = 0;
    this._activeSfx = new Set();
    this._eng = null; // engine drone nodes
    this._engOn = false;
    this._engI = 0;
    this._songCache = new Map();
  }

  /** @returns {boolean} true once an AudioContext exists and is running. */
  get ready() {
    return !!this._ctx && this._ctx.state === 'running';
  }

  /** Debug: master output node (post-limiter, post-volume). */
  get _master() {
    return this._out || null;
  }

  /** Debug: AnalyserNode tapped from the master output. */
  get _analyserNode() {
    return this._analyser || null;
  }

  /**
   * Create (first call) and resume the AudioContext. Call from a user gesture.
   * Safe to call many times; starts any music requested before unlocking.
   */
  unlock() {
    try {
      if (!this._ctx && !this._init()) return;
      const ctx = this._ctx;
      if (ctx.state !== 'running' && !this._paused && ctx.resume) {
        const p = ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
      if (this._pendingSpec && !this._current) this._startTrack(this._pendingSpec, 0.3);
      if (this._engOn && !this._eng) this.engine(true, this._engI);
    } catch (e) {
      /* audio must never break the game */
    }
  }

  /**
   * Set volumes (0..1). Any field may be omitted. Works before unlock().
   * @param {{master?:number, music?:number, sfx?:number}} v
   */
  setVolumes(v) {
    if (!v || typeof v !== 'object') return;
    for (const k of ['master', 'music', 'sfx']) {
      if (typeof v[k] === 'number' && Number.isFinite(v[k])) this._vol[k] = clamp(v[k], 0, 1);
    }
    this._applyVolumes();
  }

  /**
   * Play a sound effect. Unknown names are ignored.
   * @param {string} name
   * @param {{pan?:number, vol?:number, pitch?:number}} [opts]
   */
  sfx(name, opts) {
    const ctx = this._ctx;
    if (!ctx || this._paused || ctx.state !== 'running') return;
    const def = SFX[name];
    if (!def) return;
    try {
      const now = ctx.currentTime;
      const st = this._sfxState[name] || (this._sfxState[name] = { last: -1, n: 0 });
      if (now - st.last < def.limit[1] || st.n >= def.limit[0] || this._sfxTotal >= MAX_SFX_VOICES) return;
      const o = opts || {};
      const vol = clamp(num(o.vol, 1), 0, 2);
      if (vol <= 0.001) return;
      const pitch = clamp(num(o.pitch, 1), 0.25, 4);
      const pan = clamp(num(o.pan, 0), -1, 1);
      st.last = now;
      st.n++;
      this._sfxTotal++;
      const V = new Voice(ctx, this._noise);
      const out = V.gain(vol * def.gain);
      if (ctx.createStereoPanner) {
        const pn = V.add(ctx.createStereoPanner());
        pn.pan.value = pan;
        out.connect(pn).connect(this._sfxBus);
      } else out.connect(this._sfxBus);
      if (def.rev) out.connect(V.gain(def.rev)).connect(this._sfxWet);
      def.play(V, out, now + 0.005, pitch);
      this._activeSfx.add(V);
      V.done(() => {
        st.n--;
        this._sfxTotal--;
        this._activeSfx.delete(V);
      });
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * Start background music (cross-fading from the current track).
   * @param {{kind?:string, faction?:string, theatre?:string, level?:number, seed?:number}} spec
   * @returns {{title:string}}
   */
  playMusic(spec) {
    const norm = normalizeSpec(spec);
    const title = makeTitle(norm);
    norm.title = title;
    this._pendingSpec = norm;
    try {
      if (this._ctx) {
        const key = specKey(norm);
        if (!(this._current && this._current.key === key && !this._current.done)) this._startTrack(norm, XFADE);
      }
    } catch (e) {
      /* ignore */
    }
    return { title };
  }

  /**
   * Fade out and stop the music.
   * @param {number} [fadeSeconds=1]
   */
  stopMusic(fadeSeconds = 1) {
    this._pendingSpec = null;
    if (!this._ctx) return;
    try {
      const f = Math.max(0.02, num(fadeSeconds, 1));
      for (const tr of this._tracks) this._fadeOut(tr, f);
      this._current = null;
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * Player engine drone.
   * @param {boolean} on
   * @param {number} [intensity=0] 0..1
   */
  engine(on, intensity) {
    this._engOn = !!on;
    this._engI = clamp(num(intensity, this._engI), 0, 1);
    const ctx = this._ctx;
    if (!ctx) return;
    try {
      if (this._engOn) {
        if (!this._eng) this._engineStart();
        this._engineUpdate();
      } else if (this._eng) this._engineStop();
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * Pause/resume all audio. Paused: running sound effects are cut, the context
   * is suspended (music and engine freeze in place) and new sfx are ignored.
   * @param {boolean} paused
   */
  setPaused(paused) {
    this._paused = !!paused;
    const ctx = this._ctx;
    if (!ctx) return;
    try {
      if (this._paused) {
        const now = ctx.currentTime;
        for (const V of this._activeSfx) V.stop(now);
        const p = ctx.suspend && ctx.suspend();
        if (p && p.catch) p.catch(() => {});
      } else {
        const p = ctx.resume && ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (e) {
      /* ignore */
    }
  }

  // ── Internals ───────────────────────────────────────────────────────────

  /** Build the AudioContext and the static bus graph. */
  _init() {
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    const AC = g.AudioContext || g.webkitAudioContext;
    if (!AC) return false;
    let ctx;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch (e) {
      try {
        ctx = new AC();
      } catch (e2) {
        return false;
      }
    }
    this._ctx = ctx;
    const gain = (v) => {
      const n = ctx.createGain();
      n.gain.value = v;
      return n;
    };

    // Master chain: mix -> glue compressor -> limiter -> master volume -> out.
    this._mix = gain(1);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 10;
    comp.ratio.value = 3.5;
    comp.attack.value = 0.006;
    comp.release.value = 0.2;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -3;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.001;
    lim.release.value = 0.1;
    this._out = gain(this._vol.master);
    this._mix.connect(comp);
    comp.connect(lim);
    lim.connect(this._out);
    this._out.connect(ctx.destination);
    this._analyser = ctx.createAnalyser();
    this._analyser.fftSize = 2048;
    this._out.connect(this._analyser);

    // Buses.
    this._musicBus = gain(1);
    this._sfxBus = gain(1);
    this._musicWet = gain(1);
    this._sfxWet = gain(1);
    this._musicBus.connect(this._mix);
    this._sfxBus.connect(this._mix);

    // Shared white noise (2 s, mono).
    const len = Math.floor(ctx.sampleRate * 2);
    this._noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const nd = this._noise.getChannelData(0);
    for (let i = 0; i < len; i++) nd[i] = Math.random() * 2 - 1;

    // Reverb: generated stereo impulse (exponentially decaying noise).
    const conv = ctx.createConvolver();
    const irLen = Math.floor(ctx.sampleRate * 2.2);
    const ir = ctx.createBuffer(2, irLen, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < irLen; i++) {
        const x = i / irLen;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - x, 3.2) * (i < ctx.sampleRate * 0.01 ? i / (ctx.sampleRate * 0.01) : 1);
      }
    }
    conv.buffer = ir;
    const revOut = gain(0.55);
    this._musicWet.connect(conv);
    this._sfxWet.connect(conv);
    conv.connect(revOut);
    revOut.connect(this._mix);

    // Feedback delay for lead echoes (time set per song).
    this._delayIn = gain(1);
    this._delay = ctx.createDelay(2);
    this._delay.delayTime.value = 0.35;
    const fb = gain(0.28);
    const dlp = ctx.createBiquadFilter();
    dlp.type = 'lowpass';
    dlp.frequency.value = 2500;
    const dOut = gain(0.45);
    this._delayIn.connect(this._delay);
    this._delay.connect(dlp);
    dlp.connect(fb);
    fb.connect(this._delay);
    dlp.connect(dOut);
    dOut.connect(this._musicBus);

    this._applyVolumes();
    return true;
  }

  _applyVolumes() {
    const ctx = this._ctx;
    if (!ctx || !this._out) return;
    const t = ctx.currentTime;
    const set = (node, v) => node.gain.setTargetAtTime(v, t, 0.02);
    set(this._out, this._vol.master);
    set(this._musicBus, this._vol.music * MUSIC_LEVEL);
    set(this._musicWet, this._vol.music * MUSIC_LEVEL);
    set(this._sfxBus, this._vol.sfx);
    set(this._sfxWet, this._vol.sfx);
  }

  _getSong(spec) {
    const key = specKey(spec);
    let song = this._songCache.get(key);
    if (!song) {
      song = composeSong(spec);
      this._songCache.set(key, song);
      if (this._songCache.size > 12) this._songCache.delete(this._songCache.keys().next().value);
    }
    return song;
  }

  /** Create a new track for spec, fading it in and fading out the others. */
  _startTrack(spec, fade) {
    const ctx = this._ctx;
    const song = this._getSong(spec);
    const now = ctx.currentTime;
    const hadMusic = this._tracks.some((t) => t.stopAt === Infinity);
    for (const tr of this._tracks) this._fadeOut(tr, fade);
    // Rapid switching: keep at most two fading tracks alive.
    while (this._tracks.length > 2) this._killTrack(this._tracks[0]);
    const mk = () => ctx.createGain();
    const tr = {
      key: specKey(spec),
      title: spec.title,
      song,
      bus: mk(),
      wet: mk(),
      dly: mk(),
      chans: new Map(),
      bar: 0,
      step: 0,
      next: now + (hadMusic ? Math.min(0.4, fade * 0.4) : 0.06),
      stopAt: Infinity,
      done: false,
      endAt: Infinity,
    };
    tr.bus.connect(this._musicBus);
    tr.wet.connect(this._musicWet);
    tr.dly.connect(this._delayIn);
    for (const g of [tr.bus, tr.wet, tr.dly]) {
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(1, now + (hadMusic ? fade : 0.05));
    }
    this._delay.delayTime.setTargetAtTime(clamp(song.dotted8, 0.1, 1.5), now, 0.05);
    this._tracks.push(tr);
    this._current = tr;
    this._ensureTimer();
    this._tick();
  }

  _fadeOut(tr, fade) {
    if (tr.stopAt !== Infinity) return;
    const now = this._ctx.currentTime;
    for (const g of [tr.bus, tr.wet, tr.dly]) {
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(0, now + fade);
    }
    tr.stopAt = now + fade;
  }

  _killTrack(tr) {
    for (const g of [tr.bus, tr.wet, tr.dly]) {
      try {
        g.disconnect();
      } catch (e) {
        /* ignore */
      }
    }
    for (const nodes of tr.chans.values()) {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch (e) {
          /* ignore */
        }
      }
    }
    tr.chans.clear();
    this._tracks = this._tracks.filter((x) => x !== tr);
    if (this._current === tr) this._current = null;
  }

  _ensureTimer() {
    if (this._timer === null) this._timer = setInterval(() => this._tick(), TICK_MS);
  }

  /** Scheduler tick: schedule every step that starts within the lookahead window. */
  _tick() {
    const ctx = this._ctx;
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const horizon = now + LOOKAHEAD;
      for (const tr of this._tracks.slice()) {
        if (tr.next < now - 0.3) tr.next = now + 0.03; // recover after a stall (throttled tab)
        let guard = 0;
        while (!tr.done && tr.next < horizon && tr.next < tr.stopAt && guard++ < 64) this._step(tr);
        const deadAt = tr.stopAt !== Infinity ? tr.stopAt + 0.1 : tr.done ? tr.endAt : Infinity;
        if (now > deadAt) this._killTrack(tr);
      }
      if (!this._tracks.length && this._timer !== null) {
        clearInterval(this._timer);
        this._timer = null;
      }
    } catch (e) {
      /* ignore */
    }
  }

  /** Schedule one 16th step of a track and advance its position. */
  _step(tr) {
    const song = tr.song;
    const sd = song.stepDur;
    const t0 = tr.next;
    const evs = song.bars[tr.bar].steps[tr.step];
    if (evs) {
      for (const e of evs) {
        const frac = e.s - tr.step;
        let t = t0 + frac * sd;
        if (song.swing && frac === 0 && tr.step % 4 === 2) t += song.swing * sd;
        this._note(tr, e, t, sd);
      }
    }
    tr.next += sd;
    if (++tr.step >= STEPS) {
      tr.step = 0;
      if (++tr.bar >= song.bars.length) {
        if (song.loop) tr.bar = song.loopBar;
        else {
          tr.done = true;
          tr.endAt = tr.next + song.tail;
          tr.bar = 0;
        }
      }
    }
  }

  /** Output channel for an instrument within a track (created lazily). */
  _chan(tr, name) {
    let c = tr.chans.get(name);
    if (c) return c[0];
    const ctx = this._ctx;
    const cfg = CHAN[name] || { gain: 0.7, rev: 0.2, dly: 0 };
    const g = ctx.createGain();
    g.gain.value = cfg.gain;
    g.connect(tr.bus);
    c = [g];
    if (cfg.rev) {
      const s = ctx.createGain();
      s.gain.value = cfg.rev;
      g.connect(s);
      s.connect(tr.wet);
      c.push(s);
    }
    if (cfg.dly) {
      const d = ctx.createGain();
      d.gain.value = cfg.dly;
      g.connect(d);
      d.connect(tr.dly);
      c.push(d);
    }
    tr.chans.set(name, c);
    return g;
  }

  /** Play one music event (single note or chord). */
  _note(tr, e, t, sd) {
    const fn = INSTR[e.i];
    if (!fn) return;
    const out = this._chan(tr, e.i);
    const dur = e.d * sd;
    const notes = Array.isArray(e.n) ? e.n : [e.n];
    const v = notes.length > 1 ? e.v / Math.sqrt(notes.length) : e.v;
    for (const m of notes) {
      if (this._mvoices >= MAX_MUSIC_VOICES) return;
      const V = new Voice(this._ctx, this._noise);
      fn(V, out, t, m, dur, v);
      this._mvoices++;
      V.done(() => {
        this._mvoices--;
      });
    }
  }

  /** Engine drone: two detuned saws + sub, propeller amplitude wobble, wind noise. */
  _engineStart() {
    const ctx = this._ctx;
    const now = ctx.currentTime;
    const mk = (v) => {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    };
    const o1 = ctx.createOscillator();
    const o2 = ctx.createOscillator();
    const sub = ctx.createOscillator();
    o1.type = 'sawtooth';
    o2.type = 'sawtooth';
    sub.type = 'sine';
    o2.detune.value = 14;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    const am = mk(0.7);
    const lfo = ctx.createOscillator();
    lfo.type = 'triangle';
    const lfoG = mk(0.3);
    lfo.connect(lfoG).connect(am.gain);
    const subG = mk(0.6);
    o1.connect(lp);
    o2.connect(lp);
    sub.connect(subG).connect(lp);
    lp.connect(am);
    const wind = ctx.createBufferSource();
    wind.buffer = this._noise;
    wind.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.6;
    const windG = mk(0.04);
    wind.connect(bp).connect(windG);
    const out = mk(0);
    am.connect(out);
    windG.connect(out);
    out.connect(this._sfxBus);
    for (const s of [o1, o2, sub, lfo, wind]) s.start(now);
    out.gain.setTargetAtTime(1, now, 0.15);
    this._eng = { o1, o2, sub, lp, lfo, out, windG, bp, all: [o1, o2, sub, lfo, wind, lp, am, lfoG, subG, bp, windG, out] };
  }

  _engineUpdate() {
    const e = this._eng;
    if (!e) return;
    const t = this._ctx.currentTime;
    const i = this._engI;
    const f = 46 + 14 * i;
    e.o1.frequency.setTargetAtTime(f, t, 0.2);
    e.o2.frequency.setTargetAtTime(f, t, 0.2);
    e.sub.frequency.setTargetAtTime(f / 2, t, 0.2);
    e.lfo.frequency.setTargetAtTime(17 + 9 * i, t, 0.2);
    e.lp.frequency.setTargetAtTime(320 + 380 * i, t, 0.2);
    e.bp.frequency.setTargetAtTime(800 + 700 * i, t, 0.2);
    e.windG.gain.setTargetAtTime(0.03 + 0.05 * i, t, 0.2);
    e.out.gain.setTargetAtTime(0.03 + 0.02 * i, t, 0.15);
  }

  _engineStop() {
    const e = this._eng;
    this._eng = null;
    const t = this._ctx.currentTime;
    e.out.gain.cancelScheduledValues(t);
    e.out.gain.setTargetAtTime(0, t, 0.12);
    const srcs = [e.o1, e.o2, e.sub, e.lfo];
    for (const s of e.all) if (s.stop) s.stop(t + 0.8);
    srcs[0].onended = () => {
      for (const n of e.all) {
        try {
          n.disconnect();
        } catch (err) {
          /* ignore */
        }
      }
    };
  }
}

