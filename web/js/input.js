// Input: keyboard (rebindable), gamepads (standard mapping, stick and
// D-pad) and touch (drag anywhere to fly, on-screen buttons). Produces a
// per-frame state for the game and edge events for menu navigation.

import { clamp } from './util.js';

const NAV_KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right',
  Enter: 'ok', Space: 'ok', NumpadEnter: 'ok', Escape: 'back', Backspace: 'back',
};

export class Input {
  constructor(settings) {
    this.settings = settings;
    this.down = new Set();
    this.pressed = new Set(); // actions pressed since the last poll
    this.navCb = null;
    this.capture = null; // key rebinding: fn(code)
    this.padPrev = {};
    this.padNavT = 0;
    this.touch = { id: null, x: 0, y: 0, dx: 0, dy: 0, active: false };
    this.touchButtons = new Set();
    this.usedTouch = false;
    this.lastDevice = 'keyboard';
    this.toWorldScale = 1;
    this.enabled = true;

    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => { this.down.clear(); this.touchButtons.clear(); });
  }

  /** Map a key code to the bound action, if any. */
  actionOf(code) {
    const K = this.settings.keys;
    for (const a in K) if (K[a].includes(code)) return a;
    return null;
  }

  onKey(e, isDown) {
    if (e.target && /input|textarea|select/i.test(e.target.tagName) && e.code !== 'Escape' && e.code !== 'Enter') return;
    if (this.capture && isDown) {
      e.preventDefault();
      const cb = this.capture; this.capture = null;
      cb(e.code);
      return;
    }
    this.lastDevice = 'keyboard';
    const a = this.actionOf(e.code);
    if (a || NAV_KEYS[e.code]) e.preventDefault();
    if (isDown) {
      if (!e.repeat) {
        if (a) this.pressed.add(a);
        if (e.code === 'Escape') this.pressed.add('pause');
      }
      this.down.add(e.code);
      const nav = NAV_KEYS[e.code] || (a === 'fire' ? 'ok' : a === 'up' || a === 'down' || a === 'left' || a === 'right' ? a : null);
      if (nav && this.navCb && !(e.repeat && (nav === 'ok' || nav === 'back'))) this.navCb(nav, e);
    } else {
      this.down.delete(e.code);
    }
  }

  isDown(action) {
    for (const c of this.settings.keys[action] || []) if (this.down.has(c)) return true;
    return false;
  }

  /** Attach touch handling to the game canvas and the on-screen buttons. */
  attachTouch(canvas, buttons, renderer) {
    this.renderer = renderer;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      this.usedTouch = true; this.lastDevice = 'touch';
      if (this.touch.id !== null) return;
      this.touch.id = e.pointerId; this.touch.x = e.clientX; this.touch.y = e.clientY; this.touch.active = true;
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.touch.id) return;
      const k = this.settings.touchSens / (renderer.scale || 1);
      this.touch.dx += (e.clientX - this.touch.x) * k;
      this.touch.dy += (e.clientY - this.touch.y) * k;
      this.touch.x = e.clientX; this.touch.y = e.clientY;
    });
    const end = (e) => { if (e.pointerId === this.touch.id) { this.touch.id = null; this.touch.active = false; } };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    for (const b of buttons) {
      const act = b.dataset.act;
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); this.usedTouch = true; this.touchButtons.add(act); this.pressed.add(act); b.classList.add('on'); });
      const up = (e) => { e.preventDefault(); this.touchButtons.delete(act); b.classList.remove('on'); };
      b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
    }
  }

  /** Poll gamepads; returns the merged analog state of all pads. */
  pollPads(dt) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const st = { x: 0, y: 0, btn: {} };
    const P = this.settings.pad, dz = this.settings.deadzone;
    for (const gp of pads) {
      if (!gp || !gp.connected) continue;
      const b = (i) => !!(gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5));
      let x = gp.axes[0] || 0, y = gp.axes[1] || 0;
      if (Math.hypot(x, y) < dz) { x = 0; y = 0; }
      if (b(14)) x = -1; if (b(15)) x = 1; if (b(12)) y = -1; if (b(13)) y = 1;
      if (Math.abs(x) > Math.abs(st.x)) st.x = x;
      if (Math.abs(y) > Math.abs(st.y)) st.y = y;
      for (const a in P) if (b(P[a])) st.btn[a] = true;
      if (b(8) || b(1)) st.btn.back = true;
      if (b(0)) st.btn.ok = true;
      if (x || y || Object.keys(st.btn).length) this.lastDevice = 'gamepad';
    }
    // edges
    for (const a of ['fire', 'bomb', 'roll', 'special', 'pause']) {
      if (st.btn[a] && !this.padPrev[a]) this.pressed.add(a);
    }
    // menu navigation with repeat
    if (this.navCb) {
      for (const [k, nav] of [['ok', 'ok'], ['back', 'back'], ['pause', 'ok']]) if (st.btn[k] && !this.padPrev[k]) this.navCb(nav, null);
      const dir = st.y < -0.6 ? 'up' : st.y > 0.6 ? 'down' : st.x < -0.6 ? 'left' : st.x > 0.6 ? 'right' : null;
      if (dir) {
        this.padNavT -= dt;
        if (dir !== this.padPrev.dir || this.padNavT <= 0) { this.navCb(dir, null); this.padNavT = dir !== this.padPrev.dir ? 0.4 : 0.14; }
      }
      this.padPrev.dir = dir;
    }
    for (const a of ['fire', 'bomb', 'roll', 'special', 'pause', 'ok', 'back']) this.padPrev[a] = !!st.btn[a];
    return st;
  }

  /** The state for one game frame. */
  poll(dt) {
    const pad = this.pollPads(dt);
    let x = (this.isDown('right') ? 1 : 0) - (this.isDown('left') ? 1 : 0);
    let y = (this.isDown('down') ? 1 : 0) - (this.isDown('up') ? 1 : 0);
    if (pad.x || pad.y) { x = pad.x; y = pad.y; }
    const out = {
      x: clamp(x, -1, 1), y: clamp(y, -1, 1),
      dx: this.touch.dx, dy: this.touch.dy,
      fire: this.isDown('fire') || !!pad.btn.fire || this.touch.active || this.touchButtons.has('fire'),
      bomb: this.pressed.has('bomb') || this.touchButtons.has('bomb') && this.pressed.has('bomb'),
      roll: this.pressed.has('roll'),
      special: this.pressed.has('special'),
      pause: this.pressed.has('pause'),
    };
    this.touch.dx = 0; this.touch.dy = 0;
    this.pressed.clear();
    return out;
  }

  /** Discard pending presses (after closing a menu). */
  flush() { this.pressed.clear(); this.touch.dx = this.touch.dy = 0; }
}
