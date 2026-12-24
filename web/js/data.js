// Game data: sides, campaigns, player aircraft, enemy rosters, difficulty
// tables and pilot ranks. Everything here is plain data; behaviour lives in
// game.js, drawing in sprites.js.

import { N_ } from './i18n.js';

/** Difficulty ids in order (the server has the same list, see config.go). */
export const DIFFICULTY_IDS = ['supereasy', 'easy', 'normal', 'hard', 'superhard', 'insane'];

/**
 * Per-difficulty multipliers.
 *  enemyHp      enemy and boss hit points
 *  fire         enemy fire rate
 *  bullet       enemy bullet speed
 *  damage       damage the player takes
 *  density      number of enemies per wave
 *  aim          0..1 how well enemies lead their shots
 *  lives        lives per credit, continues per run (Infinity = unlimited)
 *  score        score multiplier
 */
export const DIFFICULTIES = {
  supereasy: { name: N_('Super Easy'), blurb: N_('A training flight. Slow bullets, tough plane, unlimited continues.'), enemyHp: 0.55, fire: 0.35, bullet: 0.5, damage: 0.35, density: 0.6, aim: 0.0, lives: 5, continues: Infinity, score: 0.5, color: '#6ee7a8' },
  easy: { name: N_('Easy'), blurb: N_('Fewer enemies and gentle fire. Good for learning the campaign.'), enemyHp: 0.75, fire: 0.55, bullet: 0.65, damage: 0.6, density: 0.8, aim: 0.15, lives: 4, continues: 9, score: 0.75, color: '#9be76e' },
  normal: { name: N_('Normal'), blurb: N_('The intended experience: enemies lead their shots.'), enemyHp: 1, fire: 1.1, bullet: 1, damage: 1, density: 1, aim: 0.55, lives: 3, continues: 5, score: 1, color: '#ffd23f' },
  hard: { name: N_('Hard'), blurb: N_('Sharp shooting, tougher enemies. Bring your best.'), enemyHp: 1.3, fire: 1.5, bullet: 1.12, damage: 1.4, density: 1.15, aim: 0.8, lives: 3, continues: 3, score: 1.5, color: '#ff9f43' },
  superhard: { name: N_('Super Hard'), blurb: N_('Dense flak, fast bullets, few continues.'), enemyHp: 1.65, fire: 1.95, bullet: 1.25, damage: 1.8, density: 1.3, aim: 0.95, lives: 2, continues: 2, score: 2, color: '#ff5f5f' },
  insane: { name: N_('Insane'), blurb: N_('One life. No continues. The whole sky wants you dead.'), enemyHp: 2.2, fire: 2.6, bullet: 1.4, damage: 2.5, density: 1.5, aim: 1.0, lives: 1, continues: 0, score: 3, color: '#ff2fd0' },
};

/** Pilot ranks, by experience points (the server keeps the same list). */
export const RANKS = [
  { name: N_('Cadet'), xp: 0 },
  { name: N_('Pilot Officer'), xp: 400 },
  { name: N_('Flying Officer'), xp: 1200 },
  { name: N_('Flight Lieutenant'), xp: 2600 },
  { name: N_('Squadron Leader'), xp: 4800 },
  { name: N_('Wing Commander'), xp: 8000 },
  { name: N_('Group Captain'), xp: 12500 },
  { name: N_('Air Commodore'), xp: 18500 },
  { name: N_('Ace'), xp: 26000 },
  { name: N_('Double Ace'), xp: 36000 },
  { name: N_('Legend'), xp: 50000 },
];
export function rankFor(xp) {
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1].xp) i++;
  return i;
}

/** The three sides a player can join. */
export const SIDES = {
  us: { id: 'us', name: N_('United States'), short: 'USA', motto: N_('Army Air Forces'), color: '#4f7cff', accent: '#ffffff', insignia: 'us', theatres: ['pacific', 'europe'] },
  de: { id: 'de', name: N_('Germany'), short: 'GER', motto: N_('Luftwaffe'), color: '#9aa3ab', accent: '#f2d03b', insignia: 'de', theatres: ['europe'] },
  jp: { id: 'jp', name: N_('Japan'), short: 'JPN', motto: N_('Imperial Navy Air Service'), color: '#e84a4a', accent: '#ffffff', insignia: 'jp', theatres: ['pacific'] },
};

export const THEATRES = {
  pacific: { id: 'pacific', name: N_('Pacific Theatre'), blurb: 'Blue water, coral atolls, jungle islands and carrier task forces.' },
  europe: { id: 'europe', name: N_('European Theatre'), blurb: 'Patchwork fields, rivers, towns, the Alps, the Channel and the desert.' },
};

/** Player aircraft. Stats are relative: 1 = average. */
export const PLANES = {
  p38: {
    id: 'p38', name: 'P-38 Lightning', side: 'us', sprite: 'p38',
    blurb: N_('Twin engines, twin booms and a nose full of guns. Concentrated, hard-hitting fire.'),
    speed: 1.0, hp: 115, damage: 1.15, fireRate: 1.0, spread: 0.6, rollCooldown: 1.0, bombPower: 1.15,
    guns: [[-4, -26], [4, -26], [-2, -28], [2, -28]], cannon: [0, -30],
  },
  p51: {
    id: 'p51', name: 'P-51 Mustang', side: 'us', sprite: 'p51',
    blurb: N_('Fast and long-legged. Six wing guns give a wide cone of fire.'),
    speed: 1.12, hp: 100, damage: 1.0, fireRate: 1.1, spread: 1.25, rollCooldown: 0.9, bombPower: 1.0,
    guns: [[-14, -6], [14, -6], [-17, -5], [17, -5], [-20, -4], [20, -4]], cannon: null,
  },
  bf109: {
    id: 'bf109', name: 'Bf 109', side: 'de', sprite: 'bf109',
    blurb: N_('Climbs like a rocket. A hub cannon backs up the cowl machine guns.'),
    speed: 1.06, hp: 95, damage: 1.1, fireRate: 1.05, spread: 0.9, rollCooldown: 0.9, bombPower: 1.0,
    guns: [[-3, -22], [3, -22]], cannon: [0, -26],
  },
  zero: {
    id: 'zero', name: 'A6M Zero', side: 'jp', sprite: 'zero',
    blurb: N_('The most agile fighter in the sky. Light armour, deadly 20 mm wing cannon.'),
    speed: 1.18, hp: 85, damage: 1.05, fireRate: 1.0, spread: 1.0, rollCooldown: 0.7, bombPower: 0.95,
    guns: [[-3, -20], [3, -20], [-15, -4], [15, -4]], cannon: null,
  },
};

/**
 * Enemy rosters: what each opposing force flies and drives. The keys are
 * archetypes (see UNITS); values are sprite ids (sprites.js).
 */
export const ROSTERS = {
  jp: {
    name: 'Imperial Japanese forces', insignia: 'jp',
    fighter: ['zero_e', 'ki43'], ace: ['n1k'], jet: ['j7w'], dive: ['d3a'], torpedo: ['b5n'], medium: ['g4m'], heavy: ['h8k'], transport: ['l2d'],
    tank: 'tank_jp', heavytank: 'tank_jp', truck: 'truck_jp', aa: 'aa_jp', bunker: 'bunker', artillery: 'artillery_jp',
    pt: 'pt_jp', destroyer: 'destroyer_jp', cruiser: 'cruiser_jp', cargo: 'cargo_jp', sub: 'sub_jp', barge: 'barge_jp',
  },
  de: {
    name: 'German forces', insignia: 'de',
    fighter: ['bf109_e', 'fw190'], ace: ['fw190d'], jet: ['me262'], dive: ['ju87'], torpedo: ['me410'], medium: ['ju88', 'he111'], heavy: ['fw200'], transport: ['ju52'],
    tank: 'tank_de', heavytank: 'tiger', truck: 'truck_de', aa: 'aa_de', bunker: 'bunker', artillery: 'artillery_de',
    pt: 'pt_de', destroyer: 'destroyer_de', cruiser: 'cruiser_de', cargo: 'cargo_de', sub: 'sub_de', barge: 'barge_de',
  },
  al: {
    name: 'Allied forces', insignia: 'uk',
    fighter: ['spitfire', 'p47'], ace: ['tempest'], jet: ['meteor'], dive: ['typhoon'], torpedo: ['beaufighter'], medium: ['b25', 'mosquito'], heavy: ['b17', 'lancaster'], transport: ['c47'],
    tank: 'tank_us', heavytank: 'tank_us', truck: 'truck_us', aa: 'aa_us', bunker: 'bunker', artillery: 'artillery_us',
    pt: 'pt_us', destroyer: 'destroyer_us', cruiser: 'cruiser_us', cargo: 'cargo_us', sub: 'sub_us', barge: 'barge_us',
  },
  usn: {
    name: 'US Navy and Army forces', insignia: 'us',
    fighter: ['f6f', 'p40'], ace: ['f4u'], jet: ['p80'], dive: ['sbd'], torpedo: ['tbf'], medium: ['b25_usn'], heavy: ['b24'], transport: ['c47_usn'],
    tank: 'tank_us', heavytank: 'tank_us', truck: 'truck_us', aa: 'aa_us', bunker: 'bunker', artillery: 'artillery_us',
    pt: 'pt_us', destroyer: 'destroyer_us', cruiser: 'cruiser_us', cargo: 'cargo_us', sub: 'sub_us', barge: 'barge_us',
  },
};

/**
 * Unit archetypes. hp is at normal difficulty, level 1; levels add 2.5 % per
 * level. r is the hit radius in world units. weapon describes how the unit
 * fires (game.js fireWeapon).
 */
export const UNITS = {
  // air
  fighter: { kind: 'air', hp: 4, score: 100, r: 18, speed: 210, weapon: { type: 'aimed', n: 1, every: 2.4, speed: 290 } },
  ace: { kind: 'air', hp: 13, score: 450, r: 19, speed: 240, weapon: { type: 'burst', n: 3, every: 1.8, speed: 320 } },
  jet: { kind: 'air', hp: 10, score: 350, r: 20, speed: 380, weapon: { type: 'aimed', n: 2, every: 1.6, speed: 360 } },
  dive: { kind: 'air', hp: 8, score: 220, r: 21, speed: 170, weapon: { type: 'spread', n: 3, every: 2.8, speed: 250 } },
  torpedo: { kind: 'air', hp: 10, score: 260, r: 23, speed: 160, weapon: { type: 'aimed', n: 1, every: 2.2, speed: 280 } },
  medium: { kind: 'air', hp: 34, score: 900, r: 40, speed: 95, weapon: { type: 'turrets', n: 2, every: 1.6, speed: 260 } },
  heavy: { kind: 'air', hp: 90, score: 2200, r: 62, speed: 70, weapon: { type: 'turrets', n: 4, every: 1.3, speed: 260 } },
  transport: { kind: 'air', hp: 24, score: 600, r: 44, speed: 85, weapon: null, drops: true },
  // ground
  tank: { kind: 'ground', hp: 13, score: 300, r: 17, speed: 22, weapon: { type: 'shell', n: 1, every: 2.6, speed: 235 } },
  heavytank: { kind: 'ground', hp: 28, score: 650, r: 21, speed: 16, weapon: { type: 'shell', n: 2, every: 2.2, speed: 255 } },
  truck: { kind: 'ground', hp: 3, score: 120, r: 13, speed: 55, weapon: null },
  aa: { kind: 'ground', hp: 10, score: 280, r: 15, speed: 0, weapon: { type: 'flak', n: 1, every: 2.6, speed: 0 } },
  bunker: { kind: 'ground', hp: 23, score: 450, r: 20, speed: 0, weapon: { type: 'spread', n: 3, every: 2.5, speed: 235 } },
  artillery: { kind: 'ground', hp: 13, score: 320, r: 16, speed: 0, weapon: { type: 'spread', n: 2, every: 2.8, speed: 245 } },
  depot: { kind: 'ground', hp: 14, score: 500, r: 22, speed: 0, weapon: null, drops: true },
  // naval
  pt: { kind: 'naval', hp: 8, score: 250, r: 16, speed: 90, weapon: { type: 'burst', n: 3, every: 2.4, speed: 265 } },
  barge: { kind: 'naval', hp: 3, score: 120, r: 13, speed: 40, weapon: null },
  destroyer: { kind: 'naval', hp: 58, score: 1400, r: 34, speed: 30, weapon: { type: 'turrets', n: 2, every: 1.8, speed: 255 } },
  cruiser: { kind: 'naval', hp: 120, score: 3000, r: 50, speed: 20, weapon: { type: 'turrets', n: 4, every: 1.5, speed: 265 } },
  cargo: { kind: 'naval', hp: 34, score: 1100, r: 40, speed: 18, weapon: null, drops: true },
  sub: { kind: 'naval', hp: 18, score: 700, r: 22, speed: 26, weapon: { type: 'aimed', n: 1, every: 3, speed: 250 } },
};

/** The four campaigns. enemy is a key of ROSTERS. */
export const CAMPAIGNS = {
  'us-pacific': {
    id: 'us-pacific', side: 'us', theatre: 'pacific', plane: 'p38', enemy: 'jp',
    name: N_('Lightning over the Coral Sea'), short: N_('US · Pacific'),
    blurb: 'Fly the P-38 from island airstrips against the Imperial fleet, from the Solomons to the home waters.',
    bosses: { 10: 'cruiser', 20: 'carrier', 30: 'flyingboat', 40: 'superbattleship' },
  },
  'us-europe': {
    id: 'us-europe', side: 'us', theatre: 'europe', plane: 'p51', enemy: 'de',
    name: N_('Mustangs over the Reich'), short: N_('US · Europe'),
    blurb: 'Escort the bombers and strafe the rails in the P-51, from the Channel coast to the heart of Germany.',
    bosses: { 10: 'railgun', 20: 'flaktower', 30: 'amerikabomber', 40: 'landcruiser' },
  },
  'de-europe': {
    id: 'de-europe', side: 'de', theatre: 'europe', plane: 'bf109', enemy: 'al',
    name: N_('Defence of the Reich'), short: N_('Germany · Europe'),
    blurb: 'Climb in the Bf 109 against fighter sweeps, bomber streams and invasion fleets.',
    bosses: { 10: 'fortress', 20: 'battleship_al', 30: 'carrier_al', 40: 'skycolossus' },
  },
  'jp-pacific': {
    id: 'jp-pacific', side: 'jp', theatre: 'pacific', plane: 'zero', enemy: 'usn',
    name: N_('Wings of the Rising Sun'), short: N_('Japan · Pacific'),
    blurb: 'Take the Zero against carrier strikes, PT boats and the bomber offensive across the ocean.',
    bosses: { 10: 'cruiser_us', 20: 'carrier_us', 30: 'superfortress', 40: 'superbattleship_us' },
  },
};
export const CAMPAIGN_IDS = Object.keys(CAMPAIGNS);
export const LEVELS = 40;

/** Power-up kinds and their look. */
export const POWERUPS = {
  pow: { label: 'POW', color: '#ffcf3a', name: N_('Weapon upgrade') },
  repair: { label: '+', color: '#4ee38a', name: N_('Field repair') },
  rocket: { label: 'R', color: '#ff6a3d', name: N_('Rocket salvo') },
  wing: { label: 'W', color: '#59c7ff', name: N_('Wingmen') },
  shield: { label: 'S', color: '#b88cff', name: N_('Armour plating') },
  life: { label: '1UP', color: '#ff5fb8', name: N_('Extra plane') },
  medal: { label: '★', color: '#ffe680', name: N_('Medal') },
};
