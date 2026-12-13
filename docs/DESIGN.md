# WW2 Air Battle: design and architecture

1. [Goals](#1-goals)
2. [Overview](#2-overview)
3. [Server](#3-server)
4. [Client modules](#4-client-modules)
5. [The game loop and simulation](#5-the-game-loop-and-simulation)
6. [Levels and campaigns](#6-levels-and-campaigns)
7. [Graphics](#7-graphics)
8. [Audio](#8-audio)
9. [Input](#9-input)
10. [Screens and run state](#10-screens-and-run-state)
11. [Responsive layout](#11-responsive-layout)
12. [Arcade launcher integration](#12-arcade-launcher-integration)
13. [Testing](#13-testing)
14. [Extending the game](#14-extending-the-game)

## 1. Goals

* An original vertical-scrolling WW2 air combat shooter in the classic
  arcade style: four campaigns (USA in the Pacific and in Europe, Germany,
  Japan), air-to-air, air-to-ground and air-to-naval combat, 40 missions
  per campaign, a boss every ten missions and a megaboss at mission 40,
  pilot progression, six difficulties, top 10 lists.
* One self-contained binary: no database, no CDN, no asset pipeline. All
  graphics and all music are generated in the browser from code, so the
  download is small (about 400 KB of JavaScript and two fonts) and there
  are no third-party assets to license.
* Runs anywhere from a phone to a 4K TV, with keyboard, gamepad or touch.
* Hardened for the open internet (see [SECURITY.md](SECURITY.md)).
* Works standalone and inside the arcade launcher.

## 2. Overview

```
 browser ─────────────────────────────────────────────┐        server (Go, one static binary)
 │ index.html, css, fonts (no inline script or style)  │        ┌──────────────────────────────────┐
 │ main.js ── screens, run state, loop ──┐             │  GET   │ static files (embedded web/)     │
 │   ├─ game.js     simulation           │             │ ─────► │ security headers, CSP, ETag      │
 │   │   ├─ levels.js  mission generator │             │        │                                  │
 │   │   ├─ terrain.js procedural ground │             │  JSON  │ /api/config   client settings    │
 │   │   ├─ bosses.js  boss layouts      │             │ ─────► │ /api/run      signed run token   │
 │   │   └─ fx.js      particles         │             │        │ /api/scores   top lists (GET)    │
 │   ├─ render.js   canvas drawing, HUD  │             │        │               submit (POST)      │
 │   │   └─ sprites.js procedural sprites│             │        │ /healthz                          │
 │   ├─ audio.js    WebAudio synth/music │             │        │ scores.json (atomic writes)       │
 │   ├─ input.js    keys/pads/touch      │             │        │ sandbox: Landlock, seccomp, caps  │
 │   ├─ settings.js localStorage prefs   │             │        └──────────────────────────────────┘
 │   └─ api.js      fetch wrappers       │             │
 └─────────────────────────────────────────────────────┘
```

The whole game runs in the browser. The server serves the client, hands
out signed run tokens and keeps the high scores.

## 3. Server

`cmd/ww2-airbattle` wires the packages together:

| Package | Role |
|---|---|
| `internal/config` | Defaults, JSON file, `WW2AIR_*` environment, flags (in that order); validation; the shared lists (difficulties, campaigns, themes, level count) |
| `internal/server` | HTTP(S) server: static files from the embedded `web` FS (or `-static-dir`), API handlers, security headers and CSP, per-IP rate limits, body limits, TLS with hot certificate reload, HTTP→HTTPS redirect and ACME webroot, run tokens |
| `internal/scores` | One table per difficulty, sorted, capped, persisted atomically (`write tmp → fsync → rename`) |
| `internal/sandbox` | no_new_privs, user switch, capability drop, Landlock (read-only binary/config/certs, read-write data dir, bind/connect rules), seccomp allow-list |
| `web` | `embed.FS` with the client |

**Run tokens.** `POST /api/run` returns `base64(nonce | start time |
difficulty | campaign | start level | HMAC-SHA256)`. `POST /api/scores`
checks the MAC, the age, single use of the nonce, that difficulty and
campaign match the token, and that the score is plausible for the elapsed
server time (`maxScorePerSecond`). The entry stores name, score, mission,
campaign, the aircraft (from the campaign), kills, pilot rank, whether the
campaign was cleared, difficulty and date.

**Startup order.** Configuration → data directory and secret → TLS
certificate → listeners → sandbox → serve. The sandbox comes last so the
process can still open what it needs, and first-of-all before any request
is served.

## 4. Client modules

Plain ES modules, no build step and no framework: the browser loads
`js/main.js` and its imports directly. The CSP (`script-src 'self'`,
`style-src 'self'`) forbids inline code; styles set from script go through
the CSSOM.

| Module | Contents |
|---|---|
| `util.js` | Seeded RNG (mulberry32), hashing, value noise/fBm, Catmull-Rom paths with arc-length parametrisation, colour helpers, DOM builder, localStorage wrapper |
| `data.js` | Difficulties, ranks, sides, theatres, player aircraft, enemy rosters per force, unit archetypes, campaigns (with bosses), power-ups |
| `levels.js` | The mission generator (§6) |
| `terrain.js` | Procedural, chunked, time-sliced ground (§7) |
| `sprites.js` | Procedural sprites: about 50 aircraft types from one parametric plane builder, tanks, trucks, guns, bunkers, trains, ships with turret mounts, boss hulls; cached per resolution |
| `bosses.js` | Boss part layouts (turrets, engines, core) and weapon timings |
| `fx.js` | Particle system (fire, smoke, flashes, water, dust, debris, craters) and floating texts |
| `game.js` | The simulation (§5); knows nothing about the DOM |
| `render.js` | Layout, layered drawing, lighting and weather, HUD and side panels |
| `audio.js` | WebAudio: 31 synthesised sound effects and a procedural composer (§8) |
| `input.js` | Rebindable keyboard, gamepads, touch drag and buttons (§9) |
| `settings.js` | Preferences in localStorage, themes, filters, key names |
| `api.js` | `fetch` wrappers for the API |
| `main.js` | Screens, run state, main loop, launcher integration (§10) |

## 5. The game loop and simulation

`main.js` drives `requestAnimationFrame`. Each frame it polls input and
advances `Game.update(dt, input)` in steps of at most 1/60 s, then draws.

The world is 600 units wide; its height `H` follows the screen (800–1300).
Air units, bullets and the player live in screen space. Ground and naval
units live on the terrain: each frame they move down by the distance the
ground scrolled, plus their own motion (tanks follow roads, trains follow
rails, ships steer around land, submarines dive). The scroll speed slows
for bosses and stops for fortress bosses.

`Game.update` runs, in order: phase logic (intro → play → warning → boss →
clear, or dead), wave spawning by scroll distance, the player (movement,
guns by power level, bombs, roll, rocket salvo), units (movement along
spline paths or on the ground, firing patterns: aimed, burst, spread,
shells, flak, turrets), the boss (entry, movement, parts, core, phases),
bullets and collisions, pickups and particles.

* Bullets hit aircraft and boss parts; bombs hit ground and naval targets
  in a radius; flak shells burst at a marked point after a delay; rockets
  home in on the nearest target and can be shot down.
* A boss is a hull with parts. Turrets turn towards the player and fire
  their weapon pattern; the core is armoured (bullets glance off it) until
  60 % of the other parts are destroyed. Megabosses have a third phase.
* The game emits events (`kill`, `boss`, `bossdown`, `clear`, `gameover`,
  `lifelost`, `pickup` …) that `main.js` turns into music changes, screens
  and run updates.

The **attract demo** is the same `Game` with `demo: true` and an
autopilot (`demoInput`) that tracks targets, dodges bullets and attacks
boss parts.

## 6. Levels and campaigns

`buildLevel(campaign, n)` returns a complete mission description from a
seed `hash(campaign, n)`, so every mission is the same every time and needs
no data files:

* **Act** (missions 1–10, 11–20, …) with a title and a pool of biomes, e.g.
  *The Winter Forest*: forest, snow, battlefield, town.
* **Presentation**: operation name, mission type (fighter sweep,
  interception, ground strike, naval strike — weighted by how much water
  the act has), time of day (dawn, day, dusk, night), weather (clear,
  clouds, overcast, rain, storm, snow), briefing text.
* **Terrain plan**: biome segments along the route, favouring water for
  naval strikes and land for ground strikes; a boss biome at the end.
* **Waves**: at increasing scroll distances, typed waves (fighters in V,
  snake, side, from behind or looping; dive bombers, torpedo bombers, aces,
  bombers, heavy bombers, jets, transports; tanks, convoys, flak sites,
  bunkers, depots, trains; PT boats, landing barges, destroyers, shipping,
  submarines, cruisers), chosen by mission type and level, with density
  and variety rising with `n`. Red squadrons (shoot them all for a
  power-up) and a finale wave on non-boss missions.
* **Enemies** come from the campaign's opponent roster: the Japanese forces
  (Zero, Ki-43, Val, Kate, Betty, Emily …) for the US Pacific campaign,
  German forces for the US Europe campaign, Allied forces (Spitfire, P-47,
  Typhoon, B-17, Lancaster …) for Germany, and the US Navy and Army
  (Hellcat, Corsair, Dauntless, Avenger, B-24 …) for Japan.

Difficulty and level scale enemy hit points (+2.4 % per level), fire rate
(+1.2 % per level) and bullet speed; enemy gunners lead the player by a
per-difficulty fraction (0 on super easy, 0.55 on normal, 1 on insane).

## 7. Graphics

Everything is drawn with Canvas 2D.

**Sprites** are drawn once from code into offscreen canvases at a
resolution matching the screen (`setQuality`), then blitted with rotation.
Aircraft come from one parametric builder (fuselage length/width, wing
plan with taper, ellipse or sweep, single or twin engines, twin booms,
glazed noses, canopy, camouflage, invasion stripes, nationality markings,
propeller discs) so every type in the rosters has its own silhouette.
Shadow and white-flash variants are derived from the colour sprite.

**Terrain** is built in 512-unit chunks, ahead of the view, in a time
budget of a few milliseconds per frame:

1. a land score per 2.5-unit cell from noise and the biome's shape
   function (coastlines, islands, atolls, rivers);
2. colours from biome palettes with hill shading and anti-aliased shore
   lines, blended across biome boundaries;
3. upscaling with smoothing, then vector details: waves, roads with
   bridges, railways, fields, towns with houses and their shadows, trees,
   pines, palms, rocks and craters.

**Layers**, bottom to top: terrain, cloud shadows, crater decals, ground
and naval units with wakes and smoke, low particles, flak markers, bombs
and the bomb reticle, low clouds, aircraft shadows, aircraft, enemy
bullets, tracers, rockets, the player, wingmen, high particles, pickups,
high clouds, then atmosphere: overcast, dawn and dusk tints, night (with
muzzle and fire light and searchlights), rain, snow, lightning, vignette,
damage flash. The HUD and the side panels come last.

**Particles** use pre-rendered radial textures with additive blending for
fire and flashes and normal blending for smoke, water and dust. Effects
quality scales particle counts.

## 8. Audio

`audio.js` synthesises everything with WebAudio, no samples and no
worklets (they would need looser CSP rules).

* **Mixer**: music and effects buses, a generated convolution reverb, a
  feedback delay, a glue compressor and a limiter, master volume. Effects
  are capped per name and globally so a stream of gunfire never clips.
* **Sound effects**: guns, cannon, rockets, hits, three sizes of
  explosion, bomb whistle and impact, splash, flak, power-ups, medal,
  extra life, alarm, low-health warning, level clear, level up, menu
  sounds and more, each built from oscillators, filtered noise and
  envelopes. An engine drone follows the player's speed.
* **Music**: a song is a seeded composition. The player's side picks the
  style (US: swing big band; Germany: march; Japan: pentatonic with taiko
  and flute; neutral: orchestral), then scale, key, tempo (rising with the
  mission), chord progressions with cadences, motifs developed into
  AABA-style phrases with call and response, and arrangement density that
  grows with the level. Every mission has its own track and title; bosses
  and megabosses, title, briefing, debrief, victory, game over and the
  ending have their own kinds. A 25 ms scheduler queues notes a little
  ahead of the audio clock; changing songs cross-fades.

Audio starts on the first key press or touch (browser autoplay rules) and
pauses with the game and when the tab is hidden.

## 9. Input

`input.js` merges three sources:

* **Keyboard**: two keys per action (rebindable, stored in settings); the
  game reads held keys and edge presses; Esc always pauses.
* **Gamepads**: the standard mapping; stick (with dead zone) or D-pad,
  A/B/X/Y for fire/bombs/roll/rockets, Start to pause; menu navigation
  with repeat.
* **Touch**: dragging anywhere moves the plane by the finger's movement
  (relative, scaled by the sensitivity setting, so the finger never covers
  the plane), and guns fire while touching; buttons for bombs, roll,
  rockets and pause. The buttons show automatically on touch devices.

Menus are navigated by geometry: the arrow keys move the focus to the
nearest element in that direction, so every screen works with keys, pads,
mouse and touch without per-screen code.

## 10. Screens and run state

Screens are DOM overlays over the canvas (`#screens`), built with a small
element helper. A screen object has its elements and optional `back`,
`nav`, `tick` and `leave` hooks.

Flow: title (attract demo behind) → side → theatre (USA) → difficulty →
pilot name → briefing → mission → debrief → briefing … → victory → game
over / score. Pause, continue, top 10, settings and how-to-play hang off
that flow.

A **run** holds campaign, difficulty, pilot, token, mission, score,
kills, XP, stamina, strength, lives, power level, rockets and history. It
is saved to localStorage after every mission (`ww2ab.runs.v1`, one per
campaign and difficulty), so a campaign can be continued later with the
same token (tokens live for 7 days by default). On game over or victory
the run is submitted and removed.

**Progression** after each mission: XP `120 + 15·n + 4·kills + 25·medals`
(+ boss and untouched bonuses), stamina +2 (+5 for a boss), strength
+1.5 % (+5 % for a boss); weapon power carried into the next mission is
capped at 3 of 5. Stamina adds to the aircraft's armour, strength
multiplies gun, bomb and rocket damage.

## 11. Responsive layout

* The playfield is 600 world units wide; its height follows the aspect
  ratio between 800 and 1300 units, and it is scaled to fit and centred.
* On wide screens with at least 210 CSS px beside the playfield, the HUD
  moves into side panels; otherwise a compact HUD overlays the playfield.
* The canvas backing store uses the device pixel ratio, capped at about
  3840×2160 pixels; sprites and terrain are rendered at the matching
  resolution, so a 4K TV gets sharp graphics without a slow fill rate.
* Menus use a base unit `--u` computed from the viewport (`clamp()` with
  `vmin`/`vmax`), so text and buttons scale from phones to TVs; layouts
  switch to one column on narrow screens; short landscape phones get a
  denser layout; touch targets are at least 44 px; safe-area insets are
  respected.

## 12. Arcade launcher integration

The launcher runs the binary with its own address, port and data
directory and serves it under its gateway with an injected bridge script.
The game:

* is a single page that starts on the title screen and needs no
  configuration;
* allows framing by the launcher (`frameAncestors`);
* detects that it runs in a frame and offers **Exit to arcade**, which
  posts `{source: 'arcade-bridge', type: 'exit'}` to the parent;
* pauses on a short Esc and leaves the long Esc to the bridge;
* reads gamepads itself (`nativeGamepad: true`) and keeps keyboard
  defaults that match the catalog's button mapping;
* submits scores with `POST /api/scores`, which the launcher takes as the
  end of a game, and lists them at `/api/scores?difficulty=all`;
* answers `/healthz`.

## 13. Testing

* `go test ./...`: configuration precedence and validation, score tables,
  tokens (forgery, replay, expiry, mismatched difficulty or campaign,
  implausible scores), HTTP headers and limits, sandbox helpers.
* `node --test test/*.test.mjs`: the client data against the Go lists
  (difficulties, campaigns, themes, ranks, level count, aircraft names);
  every mission of every campaign builds deterministically with bosses at
  10/20/30/40; every roster sprite exists; key bindings are unique.
* End-to-end checks with a headless browser drove the real UI through the
  whole flow (menus, missions, bosses, debrief, continue, game over, score
  submission, settings) on phone, tablet, desktop and 4K viewports.

## 14. Extending the game

* **A new enemy aircraft**: add a `plane({...})` definition in
  `sprites.js` and put its id in a roster in `data.js`.
* **A new wave type**: add it to `WAVES` in `levels.js` and a `case` in
  `Game.wave()`.
* **A new boss**: draw its hull in `sprites.js`, describe its parts in
  `bossDef()` and reference it in a campaign's `bosses`.
* **A new campaign**: add it to `CAMPAIGNS` (side, theatre, plane, enemy,
  bosses), to `ACTS` in `levels.js`, and to `config.Campaigns` and
  `Planes` in the Go server; the tests check that the lists agree.
* **A new theme**: a `html[data-theme=…]` block in `style.css`, an entry in
  `THEMES` and in `config.Themes`.
