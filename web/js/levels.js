// Campaign levels. Each campaign has 40 levels in four acts of ten; level
// 10, 20 and 30 end with a boss and level 40 with the megaboss. A level is
// generated deterministically from (campaign, level): its name, biomes,
// time of day, weather, mission type and the schedule of enemy waves. The
// game spawns the waves (game.js) and may substitute a wave when the ground
// under it does not suit it (no water for ships, for example).

import { CAMPAIGNS, LEVELS } from './data.js';
import { rng, hash } from './util.js';
import { N_, t as tr } from './i18n.js';

export { LEVELS };

/** Scroll speed of the ground in world units per second. */
export const SCROLL_SPEED = 62;

/** Story acts per campaign: title, biome pool and the biome under the boss. */
const ACTS = {
  'us-pacific': [
    { title: N_('The Solomons'), biomes: ['ocean', 'islands', 'jungle', 'coast'], bossBiome: 'deepsea' },
    { title: N_('Island Hopping'), biomes: ['atoll', 'islands', 'ocean', 'harbor'], bossBiome: 'deepsea' },
    { title: N_('The Philippine Sea'), biomes: ['jungle', 'coast', 'harbor', 'islands', 'ocean'], bossBiome: 'islands' },
    { title: N_('Home Waters'), biomes: ['ocean', 'harbor', 'coast', 'islands'], bossBiome: 'deepsea' },
  ],
  'us-europe': [
    { title: N_('North Africa'), biomes: ['desert', 'coast', 'ocean', 'desert'], bossBiome: 'desert' },
    { title: N_('The Channel Coast'), biomes: ['coast', 'fields', 'town', 'ocean'], bossBiome: 'town' },
    { title: N_('The Winter Forest'), biomes: ['forest', 'snow', 'battlefield', 'town'], bossBiome: 'snow' },
    { title: N_('Into the Reich'), biomes: ['town', 'fields', 'mountains', 'battlefield'], bossBiome: 'battlefield' },
  ],
  'de-europe': [
    { title: N_('The Channel'), biomes: ['coast', 'ocean', 'fields'], bossBiome: 'fields' },
    { title: N_('The Desert War'), biomes: ['desert', 'coast', 'ocean'], bossBiome: 'deepsea' },
    { title: N_('The Northern Seas'), biomes: ['snow', 'forest', 'coast', 'ocean'], bossBiome: 'deepsea' },
    { title: N_('Defence of the Reich'), biomes: ['fields', 'town', 'battlefield', 'mountains'], bossBiome: 'town' },
  ],
  'jp-pacific': [
    { title: N_('Southern Advance'), biomes: ['ocean', 'harbor', 'islands'], bossBiome: 'deepsea' },
    { title: N_('The Coral Atolls'), biomes: ['atoll', 'ocean', 'islands'], bossBiome: 'deepsea' },
    { title: N_('The Jungle Islands'), biomes: ['jungle', 'coast', 'islands'], bossBiome: 'islands' },
    { title: N_('The Last Fleet'), biomes: ['ocean', 'harbor', 'coast'], bossBiome: 'deepsea' },
  ],
};

const OP_A = [N_('Iron'), N_('Silver'), N_('Thunder'), N_('Crimson'), N_('Steel'), N_('Midnight'), N_('Copper'), N_('Storm'), N_('Falcon'), N_('Granite'), N_('Ember'), N_('Cobalt'),
  N_('Lantern'), N_('Hammer'), N_('Arrow'), N_('Raven'), N_('Tempest'), N_('Harvest'), N_('Bastion'), N_('Comet'), N_('Anvil'), N_('Sabre'), N_('Orchid'), N_('Talon'), N_('Glacier'), N_('Monsoon')];
const OP_B = [N_('Gate'), N_('Tide'), N_('Spear'), N_('Wing'), N_('Crown'), N_('Reef'), N_('Bridge'), N_('Shield'), N_('Lance'), N_('Wake'), N_('Ridge'), N_('Horizon'), N_('Fury'),
  N_('Sentinel'), N_('Cascade'), N_('Vanguard'), N_('Echo'), N_('Strike'), N_('Compass'), N_('Mantle'), N_('Beacon'), N_('Rampart'), N_('Sky'), N_('Torch')];
const BOSS_NAMES = {
  cruiser: N_('Heavy cruiser "Kurogumo"'), carrier: N_('Fleet carrier "Hiryūkaku"'), flyingboat: N_('Giant flying boat "Umitaka"'), superbattleship: N_('Super-battleship "Tenshō"'),
  railgun: N_('Railway gun "Donnerkeil"'), flaktower: N_('Flak fortress "Bollwerk"'), amerikabomber: N_('Six-engine bomber "Fernadler"'), landcruiser: N_('Land cruiser "Koloss"'),
  fortress: N_('Lead bomber "Iron Duchess"'), battleship_al: N_('Battleship "Resolute"'), carrier_al: N_('Escort carrier "Vigilant"'), skycolossus: N_('Eight-engine "Sky Colossus"'),
  cruiser_us: N_('Heavy cruiser "Cheyenne"'), carrier_us: N_('Fleet carrier "Lexford"'), superfortress: N_('Superfortress "Big Sally"'), superbattleship_us: N_('Battleship "Thunderer"'),
};

const MISSIONS = {
  intercept: { name: N_('Intercept'), air: 1, ground: 0.12, naval: 0.12, brief: N_('Enemy formations inbound. Break them up before they reach the target.') },
  strike: { name: N_('Ground strike'), air: 0.55, ground: 1, naval: 0.25, brief: N_('Hit the armour, guns and supply lines. Watch the flak.') },
  naval: { name: N_('Naval strike'), air: 0.55, ground: 0.25, naval: 1, brief: N_('Enemy shipping sighted. Bomb the convoy and its escorts.') },
  sweep: { name: N_('Fighter sweep'), air: 1, ground: 0.4, naval: 0.4, brief: N_('Clear the sky and strafe anything that moves.') },
};

const TIMES = ['dawn', 'day', 'day', 'day', 'dusk', 'night'];

/**
 * Wave types: kind (air/ground/naval), the first level they appear on and a
 * weight. game.js implements each type.
 */
export const WAVES = {
  fighters_v: { kind: 'air', from: 1, w: 10 },
  fighters_snake: { kind: 'air', from: 1, w: 10 },
  fighters_side: { kind: 'air', from: 2, w: 8 },
  fighters_behind: { kind: 'air', from: 4, w: 5 },
  fighters_loop: { kind: 'air', from: 6, w: 5 },
  divebombers: { kind: 'air', from: 3, w: 6 },
  torpedo: { kind: 'air', from: 5, w: 4 },
  aces: { kind: 'air', from: 7, w: 4 },
  bombers: { kind: 'air', from: 5, w: 5 },
  heavy: { kind: 'air', from: 12, w: 3 },
  jets: { kind: 'air', from: 24, w: 4 },
  transport: { kind: 'air', from: 2, w: 2 },
  tanks: { kind: 'ground', from: 1, w: 8 },
  convoy: { kind: 'ground', from: 1, w: 7 },
  aa: { kind: 'ground', from: 3, w: 6 },
  bunkers: { kind: 'ground', from: 5, w: 5 },
  depot: { kind: 'ground', from: 2, w: 2 },
  train: { kind: 'ground', from: 4, w: 5 },
  pt_boats: { kind: 'naval', from: 1, w: 8 },
  barges: { kind: 'naval', from: 2, w: 5 },
  destroyers: { kind: 'naval', from: 3, w: 6 },
  shipping: { kind: 'naval', from: 2, w: 4 },
  subs: { kind: 'naval', from: 6, w: 4 },
  cruiser: { kind: 'naval', from: 13, w: 3 },
};

/** The name of a level, such as "Operation Iron Gate", in the current language. */
export const opName = (L) => tr('Operation {a} {b}', { a: tr(L.op[0]), b: tr(L.op[1]) });

/**
 * Build level n (1..40) of campaign id. Returns a plain object:
 *  { n, campaign, act, actTitle, op, mission, missionName, briefing,
 *    time, weather, clouds, theatre, enemy, boss, bossName, megaboss,
 *    length (world units of scrolling before the finale), seed,
 *    terrain: { seed, theatre, segments }, waves: [{ at, type, n, side, seed }] }
 */
export function buildLevel(id, n) {
  const C = CAMPAIGNS[id];
  const seed = hash(id, n, 'level');
  const r = rng(seed);
  const actIndex = Math.min(3, Math.floor((n - 1) / 10));
  const act = ACTS[id][actIndex];
  const boss = C.bosses[n] || null;
  const megaboss = n === LEVELS;

  // --- presentation
  const op = [r.pick(OP_A), r.pick(OP_B)];
  let time = r.pick(TIMES);
  if (n === 1) time = 'day';
  if (megaboss) time = 'dusk';
  let weather = r.weighted([['clear', 5], ['clouds', 6], ['overcast', 2], ['rain', 2], ['storm', n > 8 ? 1.5 : 0], ['snow', act.biomes.includes('snow') ? 3 : 0]]);
  if (n <= 2) weather = 'clouds';
  if (time === 'night' && weather === 'storm') weather = 'rain';

  // --- mission type follows the act's biomes
  const watery = act.biomes.filter((b) => ['ocean', 'islands', 'atoll', 'harbor', 'coast'].includes(b)).length / act.biomes.length;
  const mission = r.weighted([['intercept', 3], ['sweep', 3], ['strike', 4 * (1 - watery) + 0.5], ['naval', 4 * watery + 0.3]]);

  // --- length and terrain plan
  const seconds = 62 + n * 1.4;
  const length = Math.round(seconds * SCROLL_SPEED);
  const segments = [];
  let at = 0;
  let prev = null;
  const favour = mission === 'naval' ? ['ocean', 'islands', 'atoll', 'harbor', 'coast'] : mission === 'strike' ? ['fields', 'town', 'forest', 'desert', 'snow', 'jungle', 'battlefield', 'coast', 'mountains'] : null;
  while (at < length + 2400) {
    let pool = act.biomes;
    if (favour && r.chance(0.6)) { const f = pool.filter((b) => favour.includes(b)); if (f.length) pool = f; }
    let b = r.pick(pool);
    if (b === prev && pool.length > 1) b = r.pick(pool.filter((x) => x !== prev));
    const len = Math.round(r.range(1500, 2800));
    segments.push({ to: at + len, biome: b });
    at += len;
    prev = b;
  }
  if (boss) {
    // the boss fights over its own ground
    const bb = act.bossBiome;
    while (segments.length && segments[segments.length - 1].to > length + 300) segments.pop();
    segments.push({ to: length + 300, biome: segments.length ? segments[segments.length - 1].biome : bb });
    segments.push({ to: length + 100000, biome: bb });
  } else {
    segments.push({ to: at + 100000, biome: segments[segments.length - 1].biome });
  }

  // --- waves
  const M = MISSIONS[mission];
  const waves = [];
  const gap0 = 2.7 - Math.min(1.25, n * 0.032); // seconds between waves
  let t = 3.2;
  let lastRed = 0;
  while (t * SCROLL_SPEED < length - 200) {
    const pool = [];
    for (const [type, w] of Object.entries(WAVES)) {
      if (n < w.from) continue;
      const k = w.kind === 'air' ? M.air : w.kind === 'ground' ? M.ground : M.naval;
      pool.push([type, w.w * k]);
    }
    let type = r.weighted(pool);
    if (t - lastRed > 26 && r.chance(0.55)) { type = 'red'; lastRed = t; }
    const count = Math.round(r.range(0.8, 1.25) * (3 + Math.min(4, n / 9)));
    waves.push({ at: Math.round(t * SCROLL_SPEED), type, n: count, side: r.chance(0.5) ? 1 : -1, seed: r.int(1, 1e9) });
    // sometimes a second, overlapping wave
    if (n > 5 && r.chance(Math.min(0.45, n / 70))) {
      const t2 = r.weighted(pool.filter(([ty]) => WAVES[ty].kind === 'air'));
      if (t2) waves.push({ at: Math.round((t + 0.8) * SCROLL_SPEED), type: t2, n: Math.max(2, count - 2), side: r.chance(0.5) ? 1 : -1, seed: r.int(1, 1e9) });
    }
    t += gap0 * r.range(0.75, 1.3);
  }
  // finale of non-boss levels: a heavy target
  const finale = boss ? null : r.pick(mission === 'naval' ? ['cruiser', 'shipping', 'destroyers'] : mission === 'strike' ? ['bunkers', 'tanks', 'heavy'] : ['heavy', 'bombers', 'aces']);
  if (finale) waves.push({ at: length - 120, type: finale, n: 3 + Math.floor(n / 10), side: 1, seed: r.int(1, 1e9), finale: true });

  const bossName = boss ? BOSS_NAMES[boss] : null;
  const briefing = boss
    ? megaboss
      ? N_('Final mission. Intelligence reports the {boss} in the area. Everything they have left is coming with it. Break through the escort and sink it, or bring it down.')
      : N_('Intelligence reports the {boss} in the area. Break through the escort and sink it, or bring it down.')
    : M.brief;

  return {
    n, campaign: id, act: actIndex + 1, actTitle: act.title, op, mission, missionName: M.name, briefing,
    time, weather, clouds: weather === 'clear' ? 0.25 : weather === 'clouds' ? 0.7 : 1,
    theatre: C.theatre, enemy: C.enemy, boss, bossName, megaboss, length, seed,
    terrain: { seed: hash(seed, 'terrain'), theatre: C.theatre, segments },
    waves,
  };
}
