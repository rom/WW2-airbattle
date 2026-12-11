// Boss definitions. A boss is a large hull (sprite) with destructible parts:
// gun turrets, engines and a core. The core is armoured until most of the
// other parts are destroyed; destroying the core destroys the boss. Weapons
// are named patterns implemented in game.js (bossWeapon).
//
// Part fields: x, y (offset from the boss centre, sprite coordinates),
// r (hit radius), hp (relative), w (weapon), t (turret sprite size class:
// l/m/s/aa, drawn rotating towards the player), core, engine.

import { def } from './sprites.js';

/** Weapon timing (seconds between salvos at normal difficulty). */
export const BOSS_WEAPONS = {
  shell3: 2.6, aimed2: 1.5, mg: 2.0, spread: 2.4, ring: 3.4, spiral: 0.09, flak: 2.6, launch: 6.5, bigshot: 6.0, rockets: 5.0, wave: 4.2,
};

function fromShip(sprite, navy) {
  const d = def(sprite);
  const parts = d.mounts.map((m) => ({
    x: m.x, y: m.y, r: m.t === 'l' ? 13 : m.t === 'm' ? 10 : 7, hp: m.t === 'l' ? 34 : m.t === 'm' ? 22 : 11,
    w: m.t === 'l' ? 'shell3' : m.t === 'm' ? 'aimed2' : 'mg', t: m.t, navy,
  }));
  const b = d.blocks[0];
  parts.push({ x: b.x, y: b.y, r: Math.max(b.w, b.h) * 0.45, hp: 140, w: 'ring', core: true });
  return parts;
}

function fromPlane(sprite, guns, coreW = 'spread') {
  const d = def(sprite);
  const parts = d.engines.map((e) => ({ x: e, y: d.wingY + Math.abs(e) / (d.span / 2) * d.sweep * 0.6, r: (d.nacW || d.chord * 0.5) * 0.75, hp: 26, w: null, engine: true }));
  for (const [x, y, w] of guns) parts.push({ x, y, r: 9, hp: 18, w, t: 'aa', navy: d.ins === 'jp' ? 'jp' : d.ins === 'de' ? 'de' : 'us' });
  parts.push({ x: 0, y: d.canopy[0] || -d.len * 0.25, r: d.fw * 0.6, hp: 150, w: coreW, core: true });
  return parts;
}

/**
 * kind: naval | air | ground. tier scales hit points. stopScroll freezes the
 * ground while the boss lives (fortifications). launch: the boss launches
 * fighters. mega: three phases.
 */
export function bossDef(id) {
  switch (id) {
    case 'cruiser': return { id, kind: 'naval', sprite: 'boss_cruiser_jp', parts: fromShip('boss_cruiser_jp', 'jp') };
    case 'cruiser_us': return { id, kind: 'naval', sprite: 'boss_cruiser_us', parts: fromShip('boss_cruiser_us', 'us') };
    case 'carrier': return { id, kind: 'naval', sprite: 'boss_carrier_jp', parts: fromShip('boss_carrier_jp', 'jp').concat([{ x: -10, y: -150, r: 18, hp: 40, w: 'launch' }, { x: -10, y: 110, r: 18, hp: 40, w: 'launch' }]), launch: true };
    case 'carrier_us': return { id, kind: 'naval', sprite: 'boss_carrier_us', parts: fromShip('boss_carrier_us', 'us').concat([{ x: -10, y: -150, r: 18, hp: 40, w: 'launch' }, { x: -10, y: 110, r: 18, hp: 40, w: 'launch' }]), launch: true };
    case 'carrier_al': return { id, kind: 'naval', sprite: 'boss_carrier_al', parts: fromShip('boss_carrier_al', 'us').concat([{ x: -10, y: -150, r: 18, hp: 40, w: 'launch' }, { x: -10, y: 110, r: 18, hp: 40, w: 'launch' }]), launch: true };
    case 'battleship_al': return { id, kind: 'naval', sprite: 'boss_battleship_al', parts: fromShip('boss_battleship_al', 'us') };
    case 'superbattleship': return { id, kind: 'naval', sprite: 'boss_superbattleship', parts: fromShip('boss_superbattleship', 'jp').map((p) => (p.core ? Object.assign(p, { hp: 260, w: 'spiral' }) : p)), mega: true };
    case 'superbattleship_us': return { id, kind: 'naval', sprite: 'boss_superbattleship_us', parts: fromShip('boss_superbattleship_us', 'us').map((p) => (p.core ? Object.assign(p, { hp: 260, w: 'spiral' }) : p)), mega: true };
    case 'flyingboat': return { id, kind: 'air', sprite: 'boss_flyingboat', parts: fromPlane('boss_flyingboat', [[0, -110, 'mg'], [0, 60, 'aimed2'], [-150, -20, 'mg'], [150, -20, 'mg'], [0, 120, 'spread']]) };
    case 'amerikabomber': return { id, kind: 'air', sprite: 'boss_amerika', parts: fromPlane('boss_amerika', [[0, -100, 'mg'], [0, 40, 'aimed2'], [-80, 10, 'rockets'], [80, 10, 'rockets'], [0, 110, 'spread']], 'ring') };
    case 'fortress': return { id, kind: 'air', sprite: 'boss_fortress', parts: fromPlane('boss_fortress', [[0, -110, 'mg'], [0, -40, 'aimed2'], [-14, 30, 'mg'], [14, 30, 'mg'], [0, 120, 'spread']]) };
    case 'superfortress': return { id, kind: 'air', sprite: 'boss_superfortress', parts: fromPlane('boss_superfortress', [[0, -90, 'mg'], [0, -20, 'aimed2'], [0, 50, 'mg'], [-100, 0, 'rockets'], [100, 0, 'rockets'], [0, 130, 'spread']], 'ring') };
    case 'skycolossus': return { id, kind: 'air', sprite: 'boss_colossus', parts: fromPlane('boss_colossus', [[0, -130, 'mg'], [0, -60, 'aimed2'], [-60, 20, 'mg'], [60, 20, 'mg'], [-200, 10, 'rockets'], [200, 10, 'rockets'], [0, 150, 'spread']], 'spiral'), mega: true };
    case 'railgun': return {
      id, kind: 'ground', sprite: 'boss_railgun', stopScroll: true, parts: [
        { x: 0, y: -150, r: 14, hp: 70, w: 'bigshot' },
        { x: -30, y: -40, r: 9, hp: 20, w: 'mg', t: 'aa', navy: 'de' }, { x: 30, y: -40, r: 9, hp: 20, w: 'mg', t: 'aa', navy: 'de' },
        { x: -30, y: 100, r: 10, hp: 22, w: 'flak', t: 'm', navy: 'de' }, { x: 30, y: 100, r: 10, hp: 22, w: 'flak', t: 'm', navy: 'de' },
        { x: 0, y: 40, r: 24, hp: 150, w: 'spread', core: true },
      ] };
    case 'flaktower': return {
      id, kind: 'ground', sprite: 'boss_flaktower', stopScroll: true, parts: [
        { x: -96, y: -96, r: 20, hp: 34, w: 'flak', t: 'l', navy: 'de' }, { x: 96, y: -96, r: 20, hp: 34, w: 'flak', t: 'l', navy: 'de' },
        { x: -96, y: 96, r: 20, hp: 34, w: 'shell3', t: 'l', navy: 'de' }, { x: 96, y: 96, r: 20, hp: 34, w: 'shell3', t: 'l', navy: 'de' },
        { x: -50, y: 0, r: 8, hp: 14, w: 'mg', t: 'aa', navy: 'de' }, { x: 50, y: 0, r: 8, hp: 14, w: 'mg', t: 'aa', navy: 'de' },
        { x: 0, y: 0, r: 24, hp: 170, w: 'spiral', core: true },
      ] };
    case 'landcruiser': return {
      id, kind: 'ground', sprite: 'boss_landcruiser', mega: true, parts: [
        { x: 0, y: -120, r: 16, hp: 46, w: 'shell3', t: 'l', navy: 'de' }, { x: 0, y: -40, r: 16, hp: 46, w: 'shell3', t: 'l', navy: 'de' },
        { x: -55, y: 30, r: 11, hp: 26, w: 'aimed2', t: 'm', navy: 'de' }, { x: 55, y: 30, r: 11, hp: 26, w: 'aimed2', t: 'm', navy: 'de' },
        { x: -60, y: -150, r: 8, hp: 14, w: 'mg', t: 'aa', navy: 'de' }, { x: 60, y: -150, r: 8, hp: 14, w: 'mg', t: 'aa', navy: 'de' },
        { x: -60, y: 70, r: 8, hp: 14, w: 'flak', t: 'aa', navy: 'de' }, { x: 60, y: 70, r: 8, hp: 14, w: 'flak', t: 'aa', navy: 'de' },
        { x: 0, y: 120, r: 30, hp: 280, w: 'spiral', core: true },
      ] };
    default: return bossDef('cruiser');
  }
}
