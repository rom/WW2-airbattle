// WW2 Air Battle: the application shell. Owns the main loop and the
// screens (title with attract demo, side/theatre/difficulty select, pilot
// name, briefing, pause, debrief, continue, game over, victory, top 10,
// settings, how to play), the campaign run (saved in localStorage so it can
// be resumed), pilot progression (XP, stamina and strength grow with every
// level won), music and sound cues, and the arcade-launcher integration.

import { Game } from './game.js';
import { Renderer } from './render.js';
import { Input } from './input.js';
import * as Settings from './settings.js';
import { ACTIONS, THEMES, HUD_COLOURS, FILTERS, keyName } from './settings.js';
import { api } from './api.js';
import { AudioEngine } from './audio.js';
import { buildLevel, opName, LEVELS } from './levels.js';
import { DIFFICULTIES, DIFFICULTY_IDS, SIDES, THEATRES, PLANES, CAMPAIGNS, CAMPAIGN_IDS, RANKS, rankFor, POWERUPS } from './data.js';
import * as Sprites from './sprites.js';
import { el, $, $$, clamp, fmt, dec, relabel, store, rng } from './util.js';
import { t as tr, N_, lang, locale, onLang, pickLang, setLang } from './i18n.js';
import { mountFlags, showFlags } from './flags.js';

// ------------------------------------------------------------------ globals

const canvas = $('#game');
const screensEl = $('#screens');
const touchEl = $('#touch');
const framed = window.parent !== window;

let server = {
  title: 'WW2 Air Battle', version: 'dev', difficulties: DIFFICULTY_IDS, defaultDifficulty: 'normal', levels: LEVELS,
  scoresPerTable: 10, maxNameLength: 12, allowLevelSelect: false, continues: -1, lives: -1, campaigns: CAMPAIGN_IDS,
  autoFire: true, screenShake: true, touchControls: 'auto', theme: 'squadron', music: true, sound: true, offline: true,
};
let settings = Settings.load(server);
const input = new Input(settings);
const audio = new AudioEngine();
const renderer = new Renderer(canvas);

let game = null; // the running Game (or the attract demo)
let run = null; // the campaign run being played
let paused = false;
let screen = null;
let hiScores = {}; // difficulty -> best score
let fps = { n: 0, t: 0, v: 60 };
let lastT = performance.now();
let quality = 2;

const RUN_KEY = 'ww2ab.runs.v1';
const MAX_POWER_KEPT = 3; // weapon power carried from one mission to the next

// ------------------------------------------------------------------ settings & audio

function applySettings() {
  Settings.apply(settings, canvas);
  input.settings = settings;
  audio.setVolumes({ master: settings.master, music: settings.musicOn ? settings.music : 0, sfx: settings.soundOn ? settings.sfx : 0 });
  quality = { low: 1, medium: 1.5, high: 2 }[settings.particles] || 2;
  updateTouch();
}
function saveSettings() { Settings.save(settings); applySettings(); }

function sfx(name, o) { if (settings.soundOn) audio.sfx(name, o); }
function music(kind, extra = {}) {
  const side = run ? CAMPAIGNS[run.campaign].side : extra.faction;
  const r = audio.playMusic(Object.assign({ kind, faction: side, theatre: run ? CAMPAIGNS[run.campaign].theatre : undefined }, extra));
  return r && r.title;
}
const unlock = () => audio.unlock();
window.addEventListener('pointerdown', unlock, { capture: true });
window.addEventListener('keydown', unlock, { capture: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (game && !game.demo && !paused) pauseGame(); audio.setPaused(true); }
  else audio.setPaused(false);
});

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove('on'), ms);
}

// ------------------------------------------------------------------ launcher

/** Ask the arcade launcher (when we run inside it) to close the game. */
function exitToLauncher() {
  audio.stopMusic(0.3);
  audio.engine(false);
  try { window.parent.postMessage({ source: 'arcade-bridge', type: 'exit' }, '*'); } catch { /* ignore */ }
}

// ------------------------------------------------------------------ screens and menu navigation

/**
 * Show a screen. def: { el, cls, back(), tick(dt), leave(), focus, nav(dir) -> bool }
 */
function show(def) {
  if (screen) leave(screen);
  screen = def;
  const node = el('div.screen', null, def.el);
  if (def.cls) for (const c of def.cls.split(' ')) node.classList.add(c);
  def.root = node;
  screensEl.append(node);
  requestAnimationFrame(() => node.classList.add('on'));
  const first = def.focus || $('[data-nav]:not([disabled])', node);
  if (first) setFocus(first);
  updateTouch();
  return def;
}
function leave(s) {
  if (s.leave) s.leave();
  const n = s.root;
  n.classList.remove('on');
  n.style.pointerEvents = 'none';
  setTimeout(() => n.remove(), 260);
}
function closeScreen() { if (screen) { leave(screen); screen = null; } updateTouch(); }

function setFocus(n) {
  if (!n) return;
  if (screen) for (const x of $$('.focus', screen.root)) x.classList.remove('focus');
  n.classList.add('focus');
  n.focus({ preventScroll: true });
  n.scrollIntoView?.({ block: 'nearest' });
}

/** A menu button. label: an N_() text, or a function when it has parameters. o: { val, cls, disabled, desc } */
function item(label, fn, o = {}) {
  const b = el('button.item', { type: 'button', 'data-nav': '' }, el('span.lbl', { text: typeof label === 'function' ? label : () => tr(label) }), o.val != null ? el('span.val', { text: o.val }) : null);
  if (o.cls) for (const c of o.cls.split(' ')) b.classList.add(c);
  if (o.disabled) b.disabled = true;
  b.addEventListener('click', () => { if (b.disabled) return; sfx('menuSelect'); fn(b); });
  b.addEventListener('pointerenter', () => { if (!b.disabled && b !== document.activeElement) { setFocus(b); } });
  return b;
}

/** Navigate between [data-nav] elements by geometry. */
function moveFocus(dir) {
  if (!screen) return;
  const all = $$('[data-nav]', screen.root).filter((n) => !n.disabled && n.offsetParent !== null);
  if (!all.length) return;
  const cur = document.activeElement && all.includes(document.activeElement) ? document.activeElement : null;
  if (!cur) { setFocus(all[0]); return; }
  const a = cur.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bd = Infinity;
  for (const n of all) {
    if (n === cur) continue;
    const b = n.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const dx = bx - ax, dy = by - ay;
    let main, side;
    if (dir === 'up') { main = -dy; side = Math.abs(dx); } else if (dir === 'down') { main = dy; side = Math.abs(dx); }
    else if (dir === 'left') { main = -dx; side = Math.abs(dy); } else { main = dx; side = Math.abs(dy); }
    if (main <= 2) continue;
    const d = main + side * 2.5;
    if (d < bd) { bd = d; best = n; }
  }
  if (!best && (dir === 'up' || dir === 'down')) {
    // wrap around
    const i = all.indexOf(cur);
    best = all[(i + (dir === 'down' ? 1 : all.length - 1)) % all.length];
  }
  if (best) { setFocus(best); sfx('menuMove'); }
}

input.navCb = (nav, e) => {
  if (input.capture) return;
  if (!screen) return;
  if (document.activeElement && document.activeElement.tagName === 'INPUT' && document.activeElement.type === 'text') {
    if (nav === 'ok' && e && e.code === 'Enter') { e.preventDefault(); screen.submit && screen.submit(); }
    else if (nav === 'back' && e && e.code === 'Escape') { screen.back && (sfx('menuBack'), screen.back()); }
    else if (nav === 'up' || nav === 'down') { if (!e || e.code.startsWith('Arrow')) moveFocus(nav); }
    return;
  }
  if (screen.nav && screen.nav(nav, e)) return;
  if (nav === 'back') { if (screen.back) { sfx('menuBack'); screen.back(); } return; }
  if (nav === 'ok') {
    const f = document.activeElement;
    if (f && f.matches('[data-nav]') && screen.root.contains(f)) { if (e) e.preventDefault(); f.click(); }
    return;
  }
  const f = document.activeElement;
  if ((nav === 'left' || nav === 'right') && f && f.dataset.adjust !== undefined) { f.dispatchEvent(new CustomEvent('adjust', { detail: nav === 'left' ? -1 : 1 })); return; }
  moveFocus(nav);
};

function hint(...parts) { return el('div.hint', null, ...parts); }
function kbd(t) { return el('kbd', { text: t }); }
/** What a key in a hint does. */
function does(text) { return el('span', { text: () => ` ${tr(text)}  ` }); }
function navHint() {
  return hint(kbd('↑↓←→'), does(N_('move')), kbd('Enter'), does(N_('select')), kbd('Esc'), does(N_('back')), framed ? el('span', { text: () => '·  ' + tr('hold Esc to leave the arcade') }) : '');
}

// ------------------------------------------------------------------ plane portraits

/** A canvas showing an aircraft sprite. */
function planeCanvas(id, size = 160, variant = 'n') {
  const c = el('canvas.plane', { width: size * 2, height: size * 2 });
  c.style.width = size + 'px'; c.style.height = size + 'px';
  const x = c.getContext('2d');
  const d = Sprites.def(id);
  const span = d ? Math.max(d.w || 80, d.h || 80) : 80;
  const s = (size * 1.6) / span;
  // soft shadow then the plane
  x.save(); x.globalAlpha = 0.35; x.filter = 'blur(6px) brightness(0)';
  Sprites.draw(x, id, size + size * 0.12, size + size * 0.16, 0, s, variant);
  x.restore();
  Sprites.draw(x, id, size, size, 0, s, variant);
  return c;
}

function insigniaCanvas(type, size = 64) {
  const c = el('canvas.insignia', { width: size * 2, height: size * 2 });
  c.style.width = size + 'px'; c.style.height = size + 'px';
  Sprites.insignia(c.getContext('2d'), type, size, size, size * 0.9);
  return c;
}

// ------------------------------------------------------------------ attract demo backdrop

let demoIndex = 0;
function startDemo() {
  const ids = server.campaigns.length ? server.campaigns : CAMPAIGN_IDS;
  const id = ids[demoIndex++ % ids.length];
  const n = 1 + Math.floor(Math.random() * 30);
  const L = buildLevel(id, n);
  L.waves.forEach((w) => { w.at = Math.max(0, w.at - 300); });
  game = new Game({ level: L, difficulty: 'normal', run: null, W: renderer.W, H: renderer.H, audio: null, settings: { autoFire: true }, demo: true, quality, onEvent: () => {} });
  game.demoUntil = 40;
  game.phase = 'play';
  renderer.setupWeather(L);
  paused = false;
  audio.engine(false);
}

// ------------------------------------------------------------------ run persistence

function loadRuns() { return store.get(RUN_KEY, {}) || {}; }
function saveRun() {
  if (!run) return;
  const all = loadRuns();
  all[run.campaign + ':' + run.difficulty] = run;
  store.set(RUN_KEY, all);
}
function dropRun(r) {
  const all = loadRuns();
  delete all[r.campaign + ':' + r.difficulty];
  store.set(RUN_KEY, all);
}
function savedRuns() {
  return Object.values(loadRuns()).filter((r) => r && CAMPAIGNS[r.campaign] && DIFFICULTIES[r.difficulty] && server.campaigns.includes(r.campaign))
    .sort((a, b) => (b.saved || 0) - (a.saved || 0));
}

function livesFor(d) { return server.lives > 0 ? server.lives : DIFFICULTIES[d].lives; }
function continuesFor(d) { return server.continues >= 0 ? server.continues : DIFFICULTIES[d].continues; }

function newRun(campaign, difficulty, pilot, token) {
  return {
    campaign, difficulty, pilot, token, level: 1, score: 0, kills: 0, xp: 0, stamina: 0, strength: 1,
    lives: livesFor(difficulty), livesPerCredit: livesFor(difficulty), continuesUsed: 0,
    rockets: 2, power: 1, started: Date.now(), saved: Date.now(), medals: 0, history: [],
  };
}

// ------------------------------------------------------------------ title

function titleScreen() {
  if (!game || !game.demo) startDemo();
  run = null;
  music('title', { faction: null });
  const saved = savedRuns();
  const logo = el('div.logo', null,
    el('span.l0', { text: () => tr('Aces of the Second World War') }),
    el('span.l1', { text: 'WW2' }),
    el('span.l2', { text: 'Air Battle' }));
  const menu = el('div.menu', null,
    item(N_('Start campaign'), () => sideSelect()),
    saved.length ? item(N_('Continue campaign'), () => continueSelect(), { val: () => `${tr(CAMPAIGNS[saved[0].campaign].short)} · ${tr('Mission {n}', { n: saved[0].level })}` }) : null,
    item(N_('Top 10 aces'), () => scoresScreen()),
    item(N_('Settings'), () => settingsScreen(() => titleScreen())),
    item(N_('How to play'), () => howToScreen(() => titleScreen())),
    framed ? item(N_('Exit to arcade'), () => exitToLauncher(), { cls: 'exit' }) : null);
  show({
    cls: 'title',
    el: el('div.title-wrap', null, logo, menu,
      el('div.press', { text: () => (input.usedTouch ? tr('Tap to select') : tr('Press Enter or Start')) }),
      el('div.ver', { text: () => `v${server.version}${server.offline ? ' · ' + tr('offline') : ''}` })),
    back: framed ? () => exitToLauncher() : null,
    tick: (dt, s) => { s.idle = (s.idle || 0) + dt; },
  });
}

function continueSelect() {
  const saved = savedRuns();
  const list = el('div.menu.wide');
  for (const r of saved) {
    const C = CAMPAIGNS[r.campaign];
    list.append(item(() => `${tr(C.short)} · ${tr(DIFFICULTIES[r.difficulty].name)}`, () => resumeRun(r), { val: () => `${r.pilot} · ${tr('Mission {n}', { n: r.level })} · ${fmt(r.score)}` }));
  }
  show({
    cls: 'dim',
    el: el('div.panel', null, el('h2', { text: () => tr('Continue campaign') }),
      el('p.muted', { text: () => tr('Your campaign is saved after every mission. Pick one to fly on.') }), list,
      el('div.row', null, item(N_('Back'), () => titleScreen(), { cls: 'small' })), navHint()),
    back: () => titleScreen(),
  });
}

function resumeRun(r) {
  run = r;
  run.lives = run.livesPerCredit = livesFor(r.difficulty);
  briefingScreen();
}

// ------------------------------------------------------------------ side / theatre / difficulty / name

function sideSelect() {
  music('select', { faction: null });
  const cards = el('div.cards');
  for (const s of Object.values(SIDES)) {
    const camps = CAMPAIGN_IDS.filter((c) => CAMPAIGNS[c].side === s.id && server.campaigns.includes(c));
    const planes = camps.map((c) => PLANES[CAMPAIGNS[c].plane]);
    const card = el('button.card', { type: 'button', 'data-nav': '' },
      insigniaCanvas(s.insignia, 56),
      el('h3', { text: () => tr(s.name) }),
      el('div.motto', { text: () => tr(s.motto) }),
      el('div.planes', null, ...planes.map((p) => planeCanvas(p.sprite, 92))),
      el('div.sub', { text: planes.map((p) => p.name).join(' · ') }));
    card.style.setProperty('--side', s.color);
    if (!camps.length) card.disabled = true;
    card.addEventListener('click', () => {
      if (card.disabled) return;
      sfx('menuSelect');
      if (camps.length === 1) difficultySelect(camps[0]); else theatreSelect(s, camps);
    });
    card.addEventListener('pointerenter', () => setFocus(card));
    cards.append(card);
  }
  show({
    cls: 'dim',
    el: el('div.select', null, el('h2', { text: () => tr('Choose your side') }), cards,
      el('div.row', null, item(N_('Back'), () => titleScreen(), { cls: 'small' })), navHint()),
    back: () => titleScreen(),
  });
}

function theatreSelect(side, camps) {
  const cards = el('div.cards');
  for (const id of camps) {
    const C = CAMPAIGNS[id], P = PLANES[C.plane], T = THEATRES[C.theatre];
    const card = el('button.card.theatre', { type: 'button', 'data-nav': '' },
      el('div.th', { text: () => tr(T.name) }),
      planeCanvas(P.sprite, 150),
      el('h3', { text: P.name }),
      el('p', { text: () => tr(P.blurb) }),
      statBars(P),
      el('div.sub', { text: () => tr(C.name) }));
    card.dataset.theatre = C.theatre;
    card.addEventListener('click', () => { sfx('menuSelect'); difficultySelect(id); });
    card.addEventListener('pointerenter', () => setFocus(card));
    cards.append(card);
  }
  show({
    cls: 'dim',
    el: el('div.select', null, el('h2', { text: () => tr('{side}: choose a theatre', { side: tr(side.name) }) }), cards,
      el('div.row', null, item(N_('Back'), () => sideSelect(), { cls: 'small' })), navHint()),
    back: () => sideSelect(),
  });
}

function statBars(P) {
  const row = (label, v, max) => el('div.stat', null, el('span', { text: () => tr(label) }), el('i', null, el('b', { style: `width:${clamp(v / max, 0, 1) * 100}%` })));
  return el('div.stats', null,
    row(N_('Speed'), P.speed, 1.2), row(N_('Armour'), P.hp, 120), row(N_('Firepower'), P.damage * P.fireRate, 1.3),
    row(N_('Spread'), P.spread, 1.3), row(N_('Bombs'), P.bombPower, 1.2));
}

function difficultySelect(campaign) {
  const C = CAMPAIGNS[campaign];
  const list = el('div.menu.wide');
  for (const id of server.difficulties) {
    const D = DIFFICULTIES[id];
    if (!D) continue;
    const c = continuesFor(id);
    const b = item(D.name, () => { settings.difficulty = id; Settings.save(settings); nameScreen(campaign, id); },
      { val: () => { const p = { lives: livesFor(id), continues: c === Infinity ? '∞' : c, mult: dec(D.score) }; return p.lives === 1 ? tr('1 life · {continues} continues · score ×{mult}', p) : tr('{lives} lives · {continues} continues · score ×{mult}', p); } });
    b.style.setProperty('--dc', D.color);
    b.append(el('span.desc', { text: () => tr(D.blurb) }));
    b.classList.add('diff');
    list.append(b);
  }
  const def = $$('.item', list)[Math.max(0, server.difficulties.indexOf(settings.difficulty))];
  show({
    cls: 'dim',
    focus: def,
    el: el('div.panel', null, el('h2', { text: () => tr('Difficulty') }), el('p.muted', { text: () => `${tr(C.name)} — ${PLANES[C.plane].name}` }), list,
      el('div.row', null, item(N_('Back'), () => sideSelect(), { cls: 'small' })), navHint()),
    back: () => sideSelect(),
  });
}

function nameScreen(campaign, difficulty) {
  const max = server.maxNameLength || 12;
  const inp = el('input.name', { type: 'text', maxlength: max, value: settings.pilot || '', placeholder: () => tr('Pilot name'), autocomplete: 'off', spellcheck: 'false', 'data-nav': '' });
  const go = async () => {
    const name = inp.value.trim().replace(/\s+/g, ' ').slice(0, max) || 'Pilot';
    settings.pilot = name; Settings.save(settings);
    let token = null;
    try { token = (await api.run(difficulty, campaign, 1)).token; } catch (e) { if (!server.offline) toast(tr('Scores are off for this run: {error}', { error: tr(e.message) })); }
    const old = loadRuns()[campaign + ':' + difficulty];
    if (old) dropRun(old);
    run = newRun(campaign, difficulty, name, token);
    saveRun();
    briefingScreen();
  };
  const s = show({
    cls: 'dim',
    focus: inp,
    el: el('div.panel.narrow', null, el('h2', { text: () => tr('Pilot') }),
      el('p.muted', { text: () => tr('Your name goes on the top 10 list.') }), inp,
      el('div.row', null, item(N_('Back'), () => difficultySelect(campaign), { cls: 'small' }), item(N_('Report for duty'), go, { cls: 'primary' })),
      hint(kbd('Enter'), does(N_('confirm')), kbd('Esc'), does(N_('back')))),
    back: () => difficultySelect(campaign),
    submit: go,
  });
  setTimeout(() => { inp.focus(); inp.select(); }, 50);
  return s;
}

// ------------------------------------------------------------------ briefing

const WEATHER_TEXT = { clear: N_('Clear skies'), clouds: N_('Scattered cloud'), overcast: N_('Overcast'), rain: N_('Rain'), storm: N_('Thunderstorms'), snow: N_('Snow') };
const TIME_TEXT = { dawn: N_('Dawn'), day: N_('Day'), dusk: N_('Dusk'), night: N_('Night') };

function briefingScreen() {
  const C = CAMPAIGNS[run.campaign];
  const L = buildLevel(run.campaign, run.level);
  run.levelData = null;
  music('select');
  const ri = rankFor(run.xp);
  const pilot = el('div.pilot', null,
    planeCanvas(PLANES[C.plane].sprite, 110),
    el('div', null,
      el('div.big', { text: () => `${tr(RANKS[ri].name)} ${run.pilot}` }),
      el('div.muted', { text: () => `${PLANES[C.plane].name} · ${tr(DIFFICULTIES[run.difficulty].name)}` }),
      el('div.kv', null, el('span', { text: () => tr('Score') }), el('b', { text: fmt(run.score) })),
      el('div.kv', null, el('span', { text: 'XP' }), el('b', { text: fmt(run.xp) })),
      el('div.kv', null, el('span', { text: () => tr('Stamina') }), el('b', { text: () => tr('+{n} armour', { n: Math.round(run.stamina) }) })),
      el('div.kv', null, el('span', { text: () => tr('Strength') }), el('b', { text: () => tr('{n}% firepower', { n: Math.round(run.strength * 100) }) }))));
  const progress = el('div.progress', null, ...Array.from({ length: LEVELS }, (_, i) => {
    const n = i + 1;
    const d = el('i', { title: () => tr('Mission {n}', { n }) });
    if (n < run.level) d.classList.add('done');
    if (n === run.level) d.classList.add('cur');
    if (C.bosses[n]) d.classList.add('boss');
    return d;
  }));
  show({
    cls: 'dim briefing',
    el: el('div.panel.brief', null,
      el('div.act', { text: () => tr('Act {n} · {title}', { n: L.act, title: tr(L.actTitle) }) }),
      el('h2', { text: () => tr('Mission {n}', { n: L.n }) }),
      el('div.opname', { text: () => opName(L) }),
      progress,
      el('div.cols', null,
        el('div.orders', null,
          el('h3', { text: () => tr(L.missionName) }),
          el('p', { text: () => tr(L.briefing, { boss: L.boss && tr(L.bossName) }) }),
          el('div.kv', null, el('span', { text: () => tr('Conditions') }), el('b', { text: () => `${tr(TIME_TEXT[L.time] || L.time)} · ${tr(WEATHER_TEXT[L.weather] || L.weather)}` })),
          L.boss ? el('div.kv.warn', null, el('span', { text: () => (L.megaboss ? tr('Final target') : tr('Primary target')) }), el('b', { text: () => tr(L.bossName) })) : null),
        pilot),
      el('div.row', null,
        item(N_('Main menu'), () => { saveRun(); titleScreen(); }, { cls: 'small' }),
        item(N_('Settings'), () => settingsScreen(() => briefingScreen()), { cls: 'small' }),
        item(N_('Take off!'), () => startLevel(L), { cls: 'primary' })),
      navHint()),
    back: () => { saveRun(); titleScreen(); },
    focus: null,
  });
  $('.primary', screen.root).classList.add('focus');
  setFocus($('.primary', screen.root));
}

// ------------------------------------------------------------------ playing

function startLevel(L) {
  closeScreen();
  run.lives = Math.max(run.lives, 1);
  renderer.setupWeather(L);
  game = new Game({
    level: L, difficulty: run.difficulty, run, W: renderer.W, H: renderer.H, audio: { sfx: (n, o) => sfx(n, o) },
    settings, demo: false, quality, onEvent: onGameEvent,
  });
  paused = false;
  input.flush();
  run.levelStart = { score: run.score, kills: run.kills, lives: run.lives, power: run.power, rockets: run.rockets };
  run.trackTitle = music('level', { level: L.n, seed: L.seed });
  audio.engine(settings.soundOn, 0.4);
  updateTouch();
}

function onGameEvent(type, d) {
  switch (type) {
    case 'kill': run.kills++; break;
    case 'boss': music(d.mega ? 'megaboss' : 'boss', { level: game.n, seed: game.L.seed }); break;
    case 'bossdown': audio.stopMusic(2); break;
    case 'clear': levelWon(d); break;
    case 'gameover': outOfLives(d); break;
    case 'pickup': if (d.type === 'life') toast(tr('Extra life!'), 1500); break;
  }
}

function pauseGame() {
  if (!game || game.demo || paused || screen) return;
  paused = true;
  audio.setPaused(true);
  sfx('menuBack');
  const L = game.L;
  show({
    cls: 'dim',
    el: el('div.panel.narrow', null, el('h2', { text: () => tr('Paused') }),
      el('p.muted', { text: () => `${tr('Mission {n}', { n: L.n })} · ${opName(L)}` }),
      run.trackTitle ? el('p.muted.small', { text: `♪ ${run.trackTitle}` }) : null,
      el('div.menu', null,
        item(N_('Resume'), () => resume()),
        item(N_('Restart mission'), () => confirmBox(N_('Restart this mission? Score and kills from this attempt are lost.'), () => restartLevel(), () => { paused = false; pauseGame(); })),
        item(N_('Settings'), () => settingsScreen(() => { paused = false; pauseGame(); })),
        item(N_('How to play'), () => howToScreen(() => { paused = false; pauseGame(); })),
        item(N_('Quit to title (progress saved)'), () => { quitRun(); titleScreen(); }),
        framed ? item(N_('Exit to arcade'), () => { quitRun(); exitToLauncher(); }, { cls: 'exit' }) : null),
      navHint()),
    back: () => resume(),
    nav: (n) => false,
  });
}

function resume() {
  closeScreen();
  paused = false;
  audio.setPaused(false);
  input.flush();
}

function restartLevel() {
  Object.assign(run, run.levelStart);
  if (run.lives < 1) run.lives = run.livesPerCredit;
  startLevel(buildLevel(run.campaign, run.level));
}

/** Leave mid-mission: the run stays at the start of this mission. */
function quitRun() {
  if (run && run.levelStart) Object.assign(run, run.levelStart);
  if (run) saveRun();
  game = null; paused = false;
  audio.setPaused(false);
  audio.engine(false);
}

function confirmBox(text, yes, no) {
  show({
    cls: 'dim',
    el: el('div.panel.narrow', null, el('h2', { text: () => tr('Are you sure?') }), el('p', { text: () => tr(text) }),
      el('div.row', null, item(N_('No'), () => no()), item(N_('Yes'), () => yes(), { cls: 'primary' }))),
    back: () => no(),
  });
}

// ------------------------------------------------------------------ debrief and progression

function levelWon(st) {
  audio.engine(false);
  const C = CAMPAIGNS[run.campaign];
  const n = st.level;
  const boss = !!st.boss;
  // mission bonuses (added to the score)
  const bonus = [];
  const D = DIFFICULTIES[run.difficulty];
  bonus.push([() => tr('Mission complete'), Math.round(1000 * n * D.score)]);
  if (st.accuracy >= 0.5) bonus.push([() => tr('Marksman ({n}% hits)', { n: Math.round(st.accuracy * 100) }), Math.round(st.accuracy * 3000 * D.score)]);
  if (st.damage < 1) bonus.push([() => tr('Untouched'), Math.round(5000 * D.score)]);
  else if (st.hpLeft > 0.75) bonus.push([() => tr('Light damage'), Math.round(1500 * D.score)]);
  if (st.deaths === 0) bonus.push([() => tr('No losses'), Math.round(2000 * D.score)]);
  if (st.combo >= 10) bonus.push([() => tr('Chain of {n}', { n: st.combo }), Math.round(st.combo * 150 * D.score)]);
  if (boss) bonus.push([() => tr('Boss destroyed'), Math.round((n === LEVELS ? 100000 : 20000 * (n / 10)) * D.score)]);
  const total = bonus.reduce((a, b) => a + b[1], 0);
  run.score += total;
  // progression: every mission won makes the pilot better
  const xpGain = Math.round(120 + n * 15 + st.kills * 4 + (st.medals || 0) * 25 + (boss ? 600 + n * 20 : 0) + (st.damage < 1 ? 150 : 0));
  const staminaGain = 2 + (boss ? 5 : 0) + (st.damage < 1 ? 1 : 0);
  const strengthGain = 0.015 + (boss ? 0.05 : 0);
  const oldRank = rankFor(run.xp);
  run.xp += xpGain;
  run.stamina += staminaGain;
  run.strength = Math.round((run.strength + strengthGain) * 1000) / 1000;
  // weapon upgrades beyond MAX_POWER_KEPT must be won again in the next mission
  const gunsHad = run.power;
  const gunsKept = run.power = Math.min(run.power, MAX_POWER_KEPT);
  const newRank = rankFor(run.xp);
  run.history.push({ n, score: st.score + total, kills: st.kills, time: Math.round(st.time) });
  run.lives = Math.max(run.lives, game.lives);
  const final = n >= LEVELS;
  const level = game.L;
  if (!final) { run.level = n + 1; run.saved = Date.now(); saveRun(); }
  sfx('levelClear');
  music('debrief');

  const rows = el('div.tally');
  const addRow = (k, v, cls) => rows.append(el('div.kv' + (cls ? '.' + cls : ''), null, el('span', { text: () => tr(k) }), el('b', { text: v })));
  addRow(N_('Air kills'), fmt(st.air)); addRow(N_('Ground kills'), fmt(st.ground)); addRow(N_('Naval kills'), fmt(st.naval));
  addRow(N_('Accuracy'), () => tr('{n}%', { n: Math.round(st.accuracy * 100) })); addRow(N_('Medals'), fmt(st.medals || 0)); addRow(N_('Flight time'), `${Math.floor(st.time / 60)}:${String(Math.floor(st.time % 60)).padStart(2, '0')}`);
  const bon = el('div.tally.bonus');
  for (const [k, v] of bonus) bon.append(el('div.kv', null, el('span', { text: k }), el('b', { text: '+' + fmt(v) })));
  const prog = el('div.levelup', null,
    el('h3', { text: () => tr('Pilot progress') }),
    el('div.kv.up', null, el('span', { text: () => tr('Experience') }), el('b', { text: `+${fmt(xpGain)} XP` })),
    el('div.kv.up', null, el('span', { text: () => tr('Stamina') }), el('b', { text: () => tr('+{n} armour ({total} total)', { n: staminaGain, total: Math.round(PLANES[C.plane].hp + run.stamina) }) })),
    el('div.kv.up', null, el('span', { text: () => tr('Strength') }), el('b', { text: () => tr('+{n}% firepower ({total}%)', { n: dec(+(strengthGain * 100).toFixed(1)), total: Math.round(run.strength * 100) }) })),
    gunsKept < gunsHad ? el('div.kv', null, el('span', { text: () => tr('Weapon upgrades kept') }), el('b', { text: () => tr('{n} of {max}', { n: gunsKept, max: gunsHad }) })) : null,
    newRank > oldRank ? el('div.promo', { text: () => tr('Promoted to {rank}!', { rank: tr(RANKS[newRank].name) }) }) : null);
  if (newRank > oldRank) setTimeout(() => sfx('levelUp'), 700);
  show({
    cls: 'dim',
    el: el('div.panel.debrief', null,
      el('h2', { text: () => (boss ? tr('Target destroyed') : tr('Mission complete')) }),
      el('div.opname', { text: () => `${tr('Mission {n}', { n })} · ${opName(level)}` }),
      el('div.cols', null, el('div', null, rows, bon, el('div.kv.total', null, el('span', { text: () => tr('Score') }), el('b', { text: fmt(run.score) }))), prog),
      el('div.row', null,
        final ? null : item(N_('Main menu'), () => { game = null; titleScreen(); }, { cls: 'small' }),
        item(final ? N_('Onwards') : N_('Next mission'), () => { game = null; if (final) victory(); else briefingScreen(); }, { cls: 'primary' })),
      navHint()),
    back: null,
  });
  setFocus($('.primary', screen.root));
}

function outOfLives(st) {
  audio.engine(false);
  const max = continuesFor(run.difficulty);
  const left = max === Infinity ? Infinity : max - run.continuesUsed;
  if (left > 0) continueScreen(left);
  else gameOver(false);
}

function continueScreen(left) {
  let t = 10;
  const count = el('div.count', { text: '10' });
  music('gameover');
  const s = show({
    cls: 'dim',
    el: el('div.panel.narrow.cont', null, el('h2', { text: () => tr('Shot down!') }),
      el('p', { text: () => tr('Your aircraft is lost. Fly a new one?') }), count,
      el('p.muted', { text: () => (left === Infinity ? tr('Unlimited continues') : left === 1 ? tr('1 continue left') : tr('{n} continues left', { n: left })) }),
      el('p.muted.small', { text: () => tr('Continuing keeps your mission progress, but not your score multiplier.') }),
      el('div.row', null, item(N_('Give up'), () => gameOver(false)), item(N_('Continue'), () => {
        closeScreen(); sfx('coin');
        game.continueRun();
        music('level', { level: game.n, seed: game.L.seed });
        audio.engine(settings.soundOn, 0.4);
        input.flush();
      }, { cls: 'primary' }))),
    back: () => gameOver(false),
    tick: (dt) => {
      const prev = Math.ceil(t);
      t -= dt;
      if (Math.ceil(t) !== prev) { count.textContent = String(Math.max(0, Math.ceil(t))); sfx('menuMove'); }
      if (t <= 0 && screen === s) gameOver(false);
    },
  });
  setFocus($('.primary', s.root));
}

async function submitScore(cleared) {
  if (!run.token) return null;
  const entry = {
    token: run.token, name: run.pilot, score: Math.round(run.score), level: run.level, campaign: run.campaign,
    kills: run.kills, rank: rankFor(run.xp), cleared, difficulty: run.difficulty,
  };
  try {
    return await api.submit(entry);
  } catch (e) {
    toast(tr('Score not saved: {error}', { error: tr(e.message) }), 4000);
    return null;
  }
}

async function gameOver(cleared) {
  const r = run;
  dropRun(r);
  startDemo();
  music(cleared ? 'ending' : 'gameover');
  if (!cleared) sfx('gameOverSting');
  const box = el('div.result', null, el('p.muted', { text: () => tr('Sending your score to headquarters…') }));
  show({
    cls: 'dim',
    el: el('div.panel.gameover', null,
      el('h2', { text: () => (cleared ? tr('Victory!') : tr('Game over')) }),
      el('div.kv.total', null, el('span', { text: () => `${r.pilot} · ${tr(RANKS[rankFor(r.xp)].name)}` }), el('b', { text: fmt(r.score) })),
      el('p.muted', { text: () => tr('{campaign} · reached mission {n} · {kills} kills · {difficulty}', { campaign: tr(CAMPAIGNS[r.campaign].name), n: r.level, kills: fmt(r.kills), difficulty: tr(DIFFICULTIES[r.difficulty].name) }) }),
      box,
      el('div.row', null, item(N_('Main menu'), () => titleScreen(), { cls: 'primary' }), item(N_('Top 10'), () => scoresScreen(r.difficulty)), framed ? item(N_('Exit to arcade'), () => exitToLauncher(), { cls: 'exit' }) : null)),
    back: () => titleScreen(),
  });
  const res = await submitScore(cleared);
  box.textContent = '';
  if (res) {
    hiScores[r.difficulty] = Math.max(hiScores[r.difficulty] || 0, r.score);
    box.append(res.qualified ? el('p.promo', { text: () => tr('You made the top 10 — position {n}!', { n: res.rank }) }) : el('p.muted', { text: () => tr('Not quite enough for the top 10 this time.') }),
      scoreTable(res.entries, res.qualified ? res.rank : 0));
    if (res.qualified) sfx('medal');
  } else if (!r.token) {
    box.append(el('p.muted', { text: () => tr('Offline run: the score was not recorded.') }));
  }
}

function victory() {
  const C = CAMPAIGNS[run.campaign];
  music('ending');
  sfx('levelUp');
  const side = SIDES[C.side];
  show({
    cls: 'dim victory',
    el: el('div.panel', null,
      el('h2', { text: () => tr('Campaign complete') }),
      planeCanvas(PLANES[C.plane].sprite, 160),
      el('p', { text: () => tr('All {n} missions flown. The {campaign} campaign is won, and {pilot} returns home a {rank} of the {force}.', { n: LEVELS, campaign: tr(C.name), pilot: run.pilot, rank: tr(RANKS[rankFor(run.xp)].name), force: tr(side.motto) }) }),
      el('div.kv.total', null, el('span', { text: () => tr('Final score') }), el('b', { text: fmt(run.score) })),
      el('div.row', null, item(N_('Continue'), () => gameOver(true), { cls: 'primary' }))),
    back: null,
  });
}

// ------------------------------------------------------------------ top 10

function scoreTable(entries, highlight = 0) {
  const t = el('table.scores', null,
    el('thead', null, el('tr', null, ...['#', N_('Pilot'), N_('Score'), N_('Mission'), N_('Aircraft'), N_('Rank'), N_('Kills'), N_('Date')].map((h) => el(h === 'Score' ? 'th.s' : 'th', { text: () => tr(h) })))));
  const body = el('tbody');
  if (!entries || !entries.length) body.append(el('tr', null, el('td', { colspan: 8, text: () => tr('No scores yet. Be the first ace!') })));
  (entries || []).forEach((e, i) => {
    const row = el('tr', null,
      el('td', { text: String(i + 1) }),
      el('td.n', { text: e.name }),
      el('td.s', { text: fmt(e.score) }),
      el('td', { text: e.cleared ? '★ 40' : String(e.level) }),
      el('td', { text: e.plane || '' }),
      el('td', { text: () => tr(typeof e.rank === 'string' ? e.rank : RANKS[e.rank] ? RANKS[e.rank].name : '') }),
      el('td', { text: fmt(e.kills || 0) }),
      el('td', { text: () => (e.date ? new Date(e.date).toLocaleDateString(locale()) : '') }));
    if (i + 1 === highlight) row.classList.add('me');
    body.append(row);
  });
  t.append(body);
  return t;
}

function scoresScreen(diff) {
  const ids = server.difficulties;
  let i = Math.max(0, ids.indexOf(diff || settings.difficulty));
  const tabs = el('div.tabs');
  const box = el('div.tablebox');
  const load = async () => {
    for (const [k, b] of $$('button', tabs).entries()) b.classList.toggle('sel', k === i);
    box.textContent = '';
    box.append(el('p.muted', { text: () => tr('Loading…') }));
    try {
      const r = await api.scores(ids[i]);
      box.textContent = '';
      box.append(scoreTable(r.entries));
      if (r.entries && r.entries[0]) hiScores[ids[i]] = r.entries[0].score;
    } catch (e) {
      box.textContent = '';
      box.append(el('p.muted', { text: () => tr('The score server is not reachable.') }));
    }
  };
  ids.forEach((id, k) => {
    const b = el('button.tab', { type: 'button', text: () => tr(DIFFICULTIES[id].name), 'data-nav': '' });
    b.style.setProperty('--dc', DIFFICULTIES[id].color);
    b.addEventListener('click', () => { i = k; sfx('menuMove'); load(); });
    tabs.append(b);
  });
  show({
    cls: 'dim',
    el: el('div.panel.wide', null, el('h2', { text: () => tr('Top 10 aces') }), tabs, box,
      el('div.row', null, item(N_('Back'), () => titleScreen(), { cls: 'small' })),
      hint(kbd('←→'), does(N_('difficulty')), kbd('Esc'), does(N_('back')))),
    back: () => titleScreen(),
    nav: (n) => {
      if (n === 'left' || n === 'right') { i = (i + (n === 'left' ? ids.length - 1 : 1)) % ids.length; sfx('menuMove'); load(); setFocus($$('button', tabs)[i]); return true; }
      return false;
    },
    focus: null,
  });
  setFocus($$('button', tabs)[i]);
  load();
}

// ------------------------------------------------------------------ settings

function settingsScreen(back) {
  let tab = 0;
  const tabsEl = el('div.tabs');
  const body = el('div.setbody');
  const TABS = [N_('Controls'), N_('Display'), N_('Audio'), N_('Game')];
  const render = () => {
    for (const [k, b] of $$('button', tabsEl).entries()) b.classList.toggle('sel', k === tab);
    body.textContent = '';
    [controlsTab, displayTab, audioTab, gameTab][tab](body);
  };
  TABS.forEach((t, k) => {
    const b = el('button.tab', { type: 'button', text: () => tr(t), 'data-nav': '' });
    b.addEventListener('click', () => { tab = k; sfx('menuMove'); render(); });
    tabsEl.append(b);
  });
  show({
    cls: 'dim',
    el: el('div.panel.wide.settings', null, el('h2', { text: () => tr('Settings') }), tabsEl, body,
      el('div.row', null,
        item(N_('Reset to defaults'), () => confirmBox(N_('Reset all settings to their defaults?'), () => {
          const { pilot, lang: code } = settings;
          settings = Settings.defaults(server); settings.pilot = pilot; settings.lang = code; saveSettings(); settingsScreen(back);
        }, () => settingsScreen(back)), { cls: 'small' }),
        item(N_('Done'), () => back(), { cls: 'primary' })),
      hint(kbd('↑↓'), does(N_('move')), kbd('←→'), does(N_('change')), kbd('Enter'), does(N_('select')), kbd('Esc'), does(N_('back')))),
    back: () => back(),
    focus: null,
  });
  render();
  setFocus($$('button', tabsEl)[0]);
}

/** A setting row cycling through options. */
function choice(label, opts, get, set) {
  const idx = () => Math.max(0, opts.findIndex((o) => o.id === get()));
  const val = el('span.val', { text: () => tr(opts[idx()].name) });
  const b = el('button.item.opt', { type: 'button', 'data-nav': '', 'data-adjust': '' }, el('span.lbl', { text: () => tr(label) }), el('span.arrows', null, '‹ ', val, ' ›'));
  const step = (d) => { set(opts[(idx() + d + opts.length) % opts.length].id); relabel(val); sfx('menuMove'); saveSettings(); };
  b.addEventListener('click', (e) => {
    const r = b.getBoundingClientRect();
    step(e.clientX && e.clientX < r.left + r.width * 0.4 && e.detail ? -1 : 1);
  });
  b.addEventListener('adjust', (e) => step(e.detail));
  b.addEventListener('pointerenter', () => setFocus(b));
  return b;
}
const onOff = [{ id: true, name: N_('On') }, { id: false, name: N_('Off') }];

function slider(label, get, set) {
  const bar = el('i.bar', null, el('b'));
  const val = el('span.num');
  const b = el('button.item.opt', { type: 'button', 'data-nav': '', 'data-adjust': '' }, el('span.lbl', { text: () => tr(label) }), el('span.slider', null, bar, val));
  const upd = () => { bar.firstChild.style.width = Math.round(get() * 100) + '%'; val.textContent = Math.round(get() * 100); };
  const setv = (v) => { set(clamp(Math.round(v * 20) / 20, 0, 1)); upd(); saveSettings(); sfx('menuMove'); };
  b.addEventListener('adjust', (e) => setv(get() + e.detail * 0.05));
  b.addEventListener('click', (e) => {
    const r = bar.getBoundingClientRect();
    if (e.detail && e.clientX >= r.left - 10 && e.clientX <= r.right + 10) setv((e.clientX - r.left) / r.width);
    else setv(get() >= 1 ? 0 : get() + 0.1);
  });
  b.addEventListener('pointerenter', () => setFocus(b));
  upd();
  return b;
}

function controlsTab(body) {
  const grid = el('div.binds');
  for (const a of ACTIONS) {
    const keys = settings.keys[a.id] || [];
    const row = el('div.bind', null, el('span.lbl', { text: () => tr(a.name) }));
    for (let k = 0; k < 2; k++) {
      let wait = false;
      const b = el('button.key', { type: 'button', 'data-nav': '', text: () => (wait ? tr('Press a key…') : keyName(keys[k])) });
      b.addEventListener('click', () => {
        wait = true; relabel(b); b.classList.add('wait');
        input.capture = (code) => {
          if (code === 'Escape') { wait = false; relabel(b); b.classList.remove('wait'); return; }
          if (code === 'Backspace' || code === 'Delete') { settings.keys[a.id] = keys.filter((_, j) => j !== k); saveSettings(); body.textContent = ''; controlsTab(body); return; }
          // a key can only do one thing
          for (const o in settings.keys) settings.keys[o] = settings.keys[o].filter((c) => c !== code);
          const list = settings.keys[a.id] = (settings.keys[a.id] || []).slice(0, 2);
          list[k] = code;
          settings.keys[a.id] = list.filter(Boolean);
          saveSettings();
          sfx('menuSelect');
          body.textContent = ''; controlsTab(body);
          setFocus($$('.key', body)[ACTIONS.indexOf(a) * 2 + k]);
        };
      });
      b.addEventListener('pointerenter', () => setFocus(b));
      row.append(b);
    }
    grid.append(row);
  }
  body.append(
    el('p.muted.small', { text: () => tr('Select a key slot and press the new key. Backspace clears a slot, Esc cancels. Esc always pauses.') }),
    grid,
    choice(N_('Auto-fire'), onOff, () => settings.autoFire, (v) => { settings.autoFire = v; }),
    choice(N_('Touch controls'), [{ id: 'auto', name: N_('Automatic') }, { id: 'on', name: N_('Always') }, { id: 'off', name: N_('Never') }], () => settings.touch, (v) => { settings.touch = v; }),
    choice(N_('Touch sensitivity'), [0.75, 1, 1.25, 1.5, 2].map((v) => ({ id: v, name: dec(v) + '×' })), () => settings.touchSens, (v) => { settings.touchSens = v; }),
    choice(N_('Gamepad dead zone'), [0.15, 0.2, 0.3, 0.4].map((v) => ({ id: v, name: Math.round(v * 100) + '%' })), () => settings.deadzone, (v) => { settings.deadzone = v; }),
    el('p.muted.small', { text: () => tr('Gamepad: stick or D-pad to fly, A fire, B bombs, X roll, Y rockets, Start pause.') }));
}

function displayTab(body) {
  body.append(
    choice(N_('Theme'), THEMES, () => settings.theme, (v) => { settings.theme = v; }),
    choice(N_('HUD colour'), HUD_COLOURS, () => settings.hudColor, (v) => { settings.hudColor = v; }),
    choice(N_('Colour filter'), FILTERS, () => settings.filter, (v) => { settings.filter = v; }),
    choice(N_('CRT scanlines'), onOff, () => settings.crt, (v) => { settings.crt = v; }),
    choice(N_('Screen shake'), onOff, () => settings.screenShake, (v) => { settings.screenShake = v; }),
    choice(N_('Effects quality'), [{ id: 'high', name: N_('High') }, { id: 'medium', name: N_('Medium') }, { id: 'low', name: N_('Low') }], () => settings.particles, (v) => { settings.particles = v; }),
    choice(N_('Show FPS'), onOff, () => settings.showFps, (v) => { settings.showFps = v; }));
}

function audioTab(body) {
  body.append(
    slider(N_('Master volume'), () => settings.master, (v) => { settings.master = v; }),
    slider(N_('Music volume'), () => settings.music, (v) => { settings.music = v; }),
    slider(N_('Effects volume'), () => settings.sfx, (v) => { settings.sfx = v; }),
    choice(N_('Music'), onOff, () => settings.musicOn, (v) => { settings.musicOn = v; }),
    choice(N_('Sound effects'), onOff, () => settings.soundOn, (v) => { settings.soundOn = v; }));
}

function gameTab(body) {
  body.append(
    choice(N_('Default difficulty'), server.difficulties.map((d) => ({ id: d, name: DIFFICULTIES[d].name })), () => settings.difficulty, (v) => { settings.difficulty = v; }),
    el('p.muted.small', { text: () => tr('Server: {version} · {missions} missions per campaign · top {top} per difficulty.', { version: `v${server.version}${server.offline ? ` (${tr('offline')})` : ''}`, missions: server.levels, top: server.scoresPerTable }) }));
}

// ------------------------------------------------------------------ how to play

function howToScreen(back) {
  const K = (a) => (settings.keys[a] || []).map(keyName).join(' / ') || '—';
  const DESC = { pow: N_('More guns, up to five levels.'), repair: N_('Restores almost half of your armour.'), rocket: N_('One more homing rocket salvo.'), wing: N_('Two wingmen fly with you for a while.'), shield: N_('Armour plates take most of the damage for 12 s.'), life: N_('One more plane.'), medal: N_('Bonus points, worth more each time.') };
  const pu = el('div.powerups', null, ...Object.entries(POWERUPS).map(([id, p]) => el('div.pu', null, el('i', { style: `--c:${p.color}`, text: p.label }), el('span', null, el('b', { text: () => tr(p.name) }), ' ', el('span', { text: () => tr(DESC[id] || '') })))));
  show({
    cls: 'dim',
    el: el('div.panel.wide.howto', null, el('h2', { text: () => tr('How to play') }),
      el('div.cols', null,
        el('div', null,
          el('h3', { text: () => tr('Controls') }),
          el('div.kv', null, el('span', { text: () => tr('Fly') }), el('b', { text: () => `${K('up')} ${K('left')} ${K('down')} ${K('right')}` })),
          el('div.kv', null, el('span', { text: () => tr('Fire') }), el('b', { text: () => (settings.autoFire ? tr('Automatic (or {keys})', { keys: K('fire') }) : K('fire')) })),
          el('div.kv', null, el('span', { text: () => tr('Bombs (ground & ships)') }), el('b', { text: K('bomb') })),
          el('div.kv', null, el('span', { text: () => tr('Evasive roll (dodges bullets)') }), el('b', { text: K('roll') })),
          el('div.kv', null, el('span', { text: () => tr('Rocket salvo (clears bullets)') }), el('b', { text: K('special') })),
          el('div.kv', null, el('span', { text: () => tr('Pause') }), el('b', { text: K('pause') + ' / Esc' })),
          el('p.small', { text: () => tr('Touch: drag anywhere to fly (guns fire while you touch), use the buttons for bombs, roll and rockets.') }),
          el('h3', { text: () => tr('The campaign') }),
          el('p.small', { text: () => tr('Each campaign has {n} missions in four acts. A boss waits at the end of missions 10, 20 and 30, and a megaboss at mission {n}. Every mission you win gives your pilot experience (rank), stamina (more armour) and strength (more firepower). Your campaign is saved after each mission.', { n: LEVELS }) }),
          el('p.small', { text: () => tr('Guns hit aircraft. Bombs hit tanks, guns, trucks, trains and ships — watch the target reticle. Destroying a red squadron or a supply target leaves a power-up. Chain kills quickly for a score multiplier.') })),
        el('div', null, el('h3', { text: () => tr('Power-ups') }), pu)),
      el('div.row', null, item(N_('Back'), () => back(), { cls: 'primary' }))),
    back: () => back(),
  });
}

// ------------------------------------------------------------------ touch controls

function touchWanted() {
  if (settings.touch === 'on') return true;
  if (settings.touch === 'off') return false;
  return input.usedTouch || (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);
}
function updateTouch() {
  const on = touchWanted() && game && !game.demo && !screen;
  touchEl.hidden = !on;
  showFlags(!!screen);
}
input.attachTouch(canvas, $$('#touch [data-act]'), renderer);
canvas.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') updateTouch(); });
$('#touch-pause').addEventListener('pointerdown', (e) => { e.preventDefault(); pauseGame(); });

// ------------------------------------------------------------------ main loop

function resize() {
  const H = renderer.resize();
  if (game) { game.H = H; game.resize(renderer.W, H); }
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - lastT) / 1000;
  lastT = now;
  if (dt > 0.25) dt = 0.25;
  fps.n++; fps.t += dt;
  if (fps.t >= 0.5) { fps.v = Math.round(fps.n / fps.t); fps.n = 0; fps.t = 0; }

  if (screen && screen.tick) screen.tick(dt, screen);

  if (game) {
    if (game.demo) {
      const inp = game.demoInput(dt);
      // two half steps keep fast movement smooth
      game.update(dt, inp);
      game.demoUntil -= dt;
      if (game.demoUntil <= 0 || game.phase === 'clear' || game.phase === 'dead') startDemo();
    } else if (!paused && !screen) {
      const inp = input.poll(dt);
      if (inp.pause) pauseGame();
      else {
        let rest = dt;
        while (rest > 0) { const s = Math.min(rest, 1 / 60); game.update(s, inp); inp.dx = inp.dy = 0; inp.bomb = inp.roll = inp.special = false; rest -= s; }
        const P = game.player;
        audio.engine(settings.soundOn && P.alive, clamp(0.35 + Math.hypot(P.vx, P.vy) / 700, 0, 1));
      }
    } else if (screen && !game.demo && (game.phase === 'clear' || game.phase === 'dead')) {
      // keep the world alive behind the debrief / continue screens
      game.update(dt, { x: 0, y: -0.2, fire: false });
    } else {
      input.poll(dt);
    }
  } else {
    input.poll(dt);
  }
  renderer.draw(game, { settings, hiScore: run ? hiScores[run.difficulty] || 0 : 0, hud: !!game && !game.demo, paused, menu: !!screen });
  if (settings.showFps) {
    const ctx = renderer.ctx;
    ctx.setTransform(renderer.px, 0, 0, renderer.px, 0, 0);
    ctx.font = '12px monospace'; ctx.fillStyle = '#0f0'; ctx.textAlign = 'left';
    ctx.fillText(`${fps.v} fps · q${renderer.q.toFixed(2)}`, 6, renderer.cssH - 8);
  }
}

// ------------------------------------------------------------------ boot

async function boot() {
  try {
    const c = await api.config();
    server = Object.assign({}, server, c, { offline: false });
  } catch {
    server.offline = true;
  }
  if (!server.campaigns || !server.campaigns.length) server.campaigns = CAMPAIGN_IDS;
  server.difficulties = server.difficulties.filter((d) => DIFFICULTIES[d]);
  document.title = server.title || 'WW2 Air Battle';
  const stored = store.get('ww2ab.settings.v1', null);
  settings = Settings.load(server);
  if (!stored) settings.theme = server.theme || settings.theme;
  input.settings = settings;
  setLang(pickLang(settings.lang));
  mountFlags((code) => { settings.lang = code; Settings.save(settings); });
  onLang(() => {
    if (!screen) return;
    relabel(screen.root);
    if (document.activeElement?.closest('#lang-flags')) setFocus($('.focus', screen.root));
  });
  applySettings();
  try { await document.fonts.load('40px "Black Ops One"'); await document.fonts.load('20px Oswald'); } catch { /* ignore */ }
  resize();
  if (!server.offline) {
    api.scores('all').then((r) => { for (const e of r.entries || []) hiScores[e.difficulty] = Math.max(hiScores[e.difficulty] || 0, e.score); }).catch(() => {});
  }
  $('#boot')?.remove();
  titleScreen();
  requestAnimationFrame((t) => { lastT = t; frame(t); });
}

boot();

// for debugging and end-to-end tests
window.__ww2 = { get game() { return game; }, get run() { return run; }, get screen() { return screen; }, settings: () => settings, startLevel: (c, n, d = 'normal') => {
  run = newRun(c, d, 'Test', null); run.level = n; startLevel(buildLevel(c, n));
} };
