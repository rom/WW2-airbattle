// Player settings kept in localStorage: key bindings, gamepad, touch,
// look (theme, HUD colour, colour filter, CRT), audio and gameplay
// preferences. Server defaults (from /api/config) seed a fresh profile.

import { store } from './util.js';
import { t, N_ } from './i18n.js';

const KEY = 'ww2ab.settings.v1';

/** Actions that can be bound to keys, in menu order. */
export const ACTIONS = [
  { id: 'up', name: N_('Fly up') },
  { id: 'down', name: N_('Fly down') },
  { id: 'left', name: N_('Fly left') },
  { id: 'right', name: N_('Fly right') },
  { id: 'fire', name: N_('Fire guns') },
  { id: 'bomb', name: N_('Drop bombs') },
  { id: 'roll', name: N_('Evasive roll') },
  { id: 'special', name: N_('Rocket salvo') },
  { id: 'pause', name: N_('Pause') },
];

export const DEFAULT_KEYS = {
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  fire: ['Space', 'KeyZ', 'KeyJ'],
  bomb: ['KeyX', 'KeyK'],
  roll: ['KeyC', 'KeyL'],
  special: ['KeyV', 'KeyI'],
  pause: ['Enter', 'KeyP'],
};

/** Standard-mapping gamepad buttons per action. */
export const DEFAULT_PAD = { fire: 0, bomb: 1, roll: 2, special: 3, pause: 9 };

/** UI colour themes (css/style.css has the matching html[data-theme] rules). */
export const THEMES = [
  { id: 'squadron', name: N_('Squadron'), desc: 'Olive drab, khaki and brass' },
  { id: 'pacific', name: N_('Pacific'), desc: 'Navy blue, teal and sand' },
  { id: 'luftwaffe', name: N_('Grey Wolf'), desc: 'Steel grey and yellow' },
  { id: 'risingsun', name: N_('Red Sun'), desc: 'Rice paper and crimson' },
  { id: 'nightraid', name: N_('Night Raid'), desc: 'Midnight blue and amber' },
  { id: 'arcade', name: N_('Arcade'), desc: 'Neon magenta and cyan' },
  { id: 'mono', name: N_('Newsreel'), desc: 'Black and white' },
];

export const HUD_COLOURS = [
  { id: '#ffd23f', name: N_('Amber') }, { id: '#7dff9a', name: N_('Radar green') }, { id: '#ffffff', name: N_('White') },
  { id: '#59c7ff', name: N_('Cyan') }, { id: '#ff6a5a', name: N_('Red') }, { id: '#ff7ae0', name: N_('Pink') },
];

/** Colour filters applied to the game canvas (CSS filter). */
export const FILTERS = [
  { id: 'none', name: N_('Natural'), css: 'none' },
  { id: 'vivid', name: N_('Vivid'), css: 'saturate(1.35) contrast(1.05)' },
  { id: 'technicolor', name: N_('Technicolor'), css: 'saturate(1.6) contrast(1.12) hue-rotate(-6deg)' },
  { id: 'vintage', name: N_('Vintage film'), css: 'sepia(0.45) saturate(0.9) contrast(1.08) brightness(0.98)' },
  { id: 'newsreel', name: N_('Newsreel'), css: 'grayscale(1) contrast(1.25) brightness(1.02)' },
  { id: 'warm', name: N_('Warm'), css: 'sepia(0.2) saturate(1.15)' },
  { id: 'cool', name: N_('Cool'), css: 'hue-rotate(12deg) saturate(1.1)' },
];

export function defaults(server = {}) {
  return {
    keys: JSON.parse(JSON.stringify(DEFAULT_KEYS)),
    pad: Object.assign({}, DEFAULT_PAD),
    deadzone: 0.3,
    autoFire: server.autoFire ?? true,
    touch: server.touchControls || 'auto',
    touchSens: 1.25,
    theme: server.theme || 'squadron',
    hudColor: '#ffd23f',
    filter: 'none',
    crt: false,
    screenShake: server.screenShake ?? true,
    particles: 'high',
    showFps: false,
    master: 0.8,
    music: 0.55,
    sfx: 0.8,
    musicOn: server.music ?? true,
    soundOn: server.sound ?? true,
    difficulty: server.defaultDifficulty || 'normal',
    pilot: '',
    lang: '', // en | sv, '' follows the browser
  };
}

export function load(server) {
  const d = defaults(server);
  const s = store.get(KEY, null);
  if (!s || typeof s !== 'object') return d;
  const out = Object.assign(d, s);
  out.keys = Object.assign(JSON.parse(JSON.stringify(DEFAULT_KEYS)), s.keys || {});
  out.pad = Object.assign({}, DEFAULT_PAD, s.pad || {});
  return out;
}

export function save(s) { store.set(KEY, s); }

/** Apply the look settings to the page. */
export function apply(s, canvas) {
  document.documentElement.dataset.theme = s.theme;
  document.documentElement.classList.toggle('crt', !!s.crt);
  const f = FILTERS.find((x) => x.id === s.filter) || FILTERS[0];
  if (canvas) canvas.style.filter = f.css;
}

/** Human-readable name of a KeyboardEvent.code. */
export function keyName(code) {
  if (!code) return '—';
  const m = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: t('Space'), Enter: 'Enter', Escape: 'Esc',
    ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'L-Alt', AltRight: 'R-Alt', Backspace: 'Bksp', Tab: 'Tab' };
  if (m[code]) return m[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  return code;
}
