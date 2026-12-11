// Consistency checks of the client's game data, run with `node --test`.
// The Go server keeps its own copies of some lists (difficulties,
// campaigns, themes, ranks); these tests read the Go sources so the two
// sides cannot drift apart.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DIFFICULTY_IDS, DIFFICULTIES, RANKS, rankFor, CAMPAIGNS, CAMPAIGN_IDS, PLANES, ROSTERS, UNITS, SIDES, LEVELS } from '../web/js/data.js';
import { buildLevel, WAVES } from '../web/js/levels.js';
import { bossDef } from '../web/js/bosses.js';
import { THEMES, ACTIONS, DEFAULT_KEYS } from '../web/js/settings.js';
import * as Sprites from '../web/js/sprites.js';

const goConfig = readFileSync(new URL('../internal/config/config.go', import.meta.url), 'utf8');
const goAPI = readFileSync(new URL('../internal/server/api.go', import.meta.url), 'utf8');

function goList(src, name) {
  const m = src.match(new RegExp(`var ${name} = \\[\\]string\\{([^}]*)\\}`));
  assert.ok(m, `Go list ${name}`);
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
}

test('lists match the Go server', () => {
  assert.deepEqual(DIFFICULTY_IDS, goList(goConfig, 'Difficulties'));
  assert.deepEqual(CAMPAIGN_IDS, goList(goConfig, 'Campaigns'));
  assert.deepEqual(THEMES.map((t) => t.id), goList(goConfig, 'Themes'));
  assert.deepEqual(RANKS.map((r) => r.name), goList(goAPI, 'Ranks'));
  assert.equal(LEVELS, Number(goConfig.match(/const LevelCount = (\d+)/)[1]));
  for (const id of CAMPAIGN_IDS) assert.match(goAPI, new RegExp(`"${id}":\\s*"${PLANES[CAMPAIGNS[id].plane].name}"`), `plane name of ${id} in api.go`);
});

test('at least 40 levels, six difficulties', () => {
  assert.ok(LEVELS >= 40);
  assert.equal(DIFFICULTY_IDS.length, 6);
  for (const d of DIFFICULTY_IDS) assert.ok(DIFFICULTIES[d], d);
});

test('ranks are ordered', () => {
  for (let i = 1; i < RANKS.length; i++) assert.ok(RANKS[i].xp > RANKS[i - 1].xp);
  assert.equal(rankFor(0), 0);
  assert.equal(rankFor(1e9), RANKS.length - 1);
});

test('campaigns: sides, planes, rosters and bosses', () => {
  for (const id of CAMPAIGN_IDS) {
    const C = CAMPAIGNS[id];
    assert.ok(SIDES[C.side], `${id} side`);
    assert.ok(SIDES[C.side].theatres.includes(C.theatre), `${id} theatre`);
    assert.ok(PLANES[C.plane], `${id} plane`);
    assert.ok(ROSTERS[C.enemy], `${id} enemy`);
    assert.deepEqual(Object.keys(C.bosses).map(Number).sort((a, b) => a - b), [10, 20, 30, 40], `${id} bosses every 10 levels`);
    for (const b of Object.values(C.bosses)) assert.ok(bossDef(b), `${id} boss ${b}`);
    assert.ok(bossDef(C.bosses[40]).mega, `${id} megaboss`);
  }
});

test('every roster sprite exists', () => {
  for (const [rid, R] of Object.entries(ROSTERS)) {
    for (const [arch, v] of Object.entries(R)) {
      if (!UNITS[arch]) continue;
      for (const s of [].concat(v)) assert.ok(Sprites.has(s), `${rid}.${arch}: sprite ${s}`);
    }
  }
});

test('every level builds and is well formed', () => {
  for (const id of CAMPAIGN_IDS) {
    for (let n = 1; n <= LEVELS; n++) {
      const L = buildLevel(id, n);
      assert.equal(L.n, n);
      assert.equal(!!L.boss, n % 10 === 0, `${id} ${n} boss`);
      assert.equal(L.megaboss, n === LEVELS);
      assert.ok(L.waves.length > 5, `${id} ${n} waves`);
      for (let i = 1; i < L.waves.length; i++) assert.ok(L.waves[i].at >= L.waves[i - 1].at, `${id} ${n} waves sorted`);
      for (const w of L.waves) assert.ok(WAVES[w.type] || w.type === 'red', `${id} ${n} wave type ${w.type}`);
      assert.ok(L.terrain.segments.at(-1).to > L.length, `${id} ${n} terrain covers the level`);
      assert.deepEqual(buildLevel(id, n), L, 'deterministic');
    }
  }
});

test('levels get longer and harder', () => {
  const a = buildLevel('us-pacific', 1), b = buildLevel('us-pacific', 39);
  assert.ok(b.length > a.length);
  assert.ok(b.waves.length > a.waves.length);
});

test('default key bindings are complete and unique', () => {
  const seen = new Set();
  for (const a of ACTIONS) {
    assert.ok(DEFAULT_KEYS[a.id] && DEFAULT_KEYS[a.id].length, a.id);
    for (const k of DEFAULT_KEYS[a.id]) { assert.ok(!seen.has(k), `key ${k} bound twice`); seen.add(k); }
  }
});
