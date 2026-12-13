# WW2 Air Battle: usage

1. [Playing](#1-playing)
2. [Controls](#2-controls)
3. [Campaigns, progression and scoring](#3-campaigns-progression-and-scoring)
4. [Settings in the game](#4-settings-in-the-game)
5. [Running the server](#5-running-the-server)
6. [Configuration reference](#6-configuration-reference)
7. [HTTP API](#7-http-api)
8. [Arcade launcher](#8-arcade-launcher)

[INSTALL.md](INSTALL.md) covers building and installing, [DESIGN.md](DESIGN.md)
the architecture, [SECURITY.md](SECURITY.md) the hardening.

## 1. Playing

Open `http://<host>:8096/` (or the HTTPS address if TLS is set up) in any
current browser: desktop, phone, tablet or TV. The title screen runs an
attract demo behind the menu.

1. **Start campaign.** Choose your side: the **United States**, **Germany**
   or **Japan**. Americans then pick a theatre:
   | Side | Theatre | Aircraft | Campaign |
   |------|---------|----------|----------|
   | USA | Pacific | P-38 Lightning | *Lightning over the Coral Sea* |
   | USA | Europe | P-51 Mustang | *Mustangs over the Reich* |
   | Germany | Europe | Bf 109 | *Defence of the Reich* |
   | Japan | Pacific | A6M Zero | *Wings of the Rising Sun* |
2. **Difficulty.** Super easy, easy, normal, hard, super hard or insane
   (see the table below).
3. **Pilot name.** It goes on the top 10 list.
4. **Briefing.** Mission number and operation, the act, the mission type
   (fighter sweep, interception, ground strike, naval strike), time of day
   and weather, the boss (if any), and your pilot's record. *Take off!*
5. **Fly.** The level scrolls upwards. Shoot down aircraft, bomb tanks, flak
   guns, trains, bunkers, depots and ships. At the end of every tenth
   mission a boss waits; mission 40 ends with a megaboss.
6. **Debrief.** Kills, accuracy, bonuses and what your pilot gained.

The campaign is saved in the browser after every mission. *Continue
campaign* on the title screen resumes it (one saved run per campaign and
difficulty). Quitting in the middle of a mission keeps the run at the start
of that mission.

When the last plane is lost, *Continue* within ten seconds to fly on from
where you were with a full set of planes (score kept, multiplier reset), or
give up. Game over and victory submit the score to the server's top 10.

### Difficulties

| Difficulty | Lives | Continues | Score × | In short |
|---|---|---|---|---|
| Super easy | 5 | unlimited | 0.5 | Slow bullets, tough plane |
| Easy | 4 | 9 | 0.75 | Fewer enemies, gentle fire |
| Normal | 3 | 5 | 1 | The intended game: enemies lead their shots |
| Hard | 3 | 3 | 1.5 | Sharp shooting, tougher enemies |
| Super hard | 2 | 2 | 2 | Dense flak, fast bullets |
| Insane | 1 | 0 | 3 | One life, no continues |

Difficulty also scales enemy hit points, fire rate, bullet speed, damage
taken, wave size and how well enemy gunners lead their shots (on easy
and super easy they mostly fire where you are, not where you will be). Server options `-lives` and `-continues` override the
lives and continues for every difficulty.

## 2. Controls

Default keys (all can be changed in *Settings → Controls*):

| Action | Keys | Gamepad | Touch |
|---|---|---|---|
| Fly | arrows, WASD | left stick, D-pad | drag anywhere (relative, like a trackpad) |
| Fire | Space, Z, J (auto-fire is on by default) | A | fires while you touch |
| Bombs | X, K | B | **BOMB** |
| Evasive roll | C, L | X | **ROLL** |
| Rocket salvo | V, I | Y | **RKT** |
| Pause | Enter, P, Esc | Start | ❚❚ |

Menus work with the arrow keys, Enter and Esc, with a gamepad (stick/D-pad,
A, B) and with mouse or touch.

* **Guns** hit aircraft and the turrets of bosses.
* **Bombs** hit everything on the ground and on the water inside the blast
  radius at the reticle in front of your plane. Two bombs per drop, with a
  short reload.
* **Roll**: a second of invulnerability; three per life.
* **Rocket salvo**: ten homing rockets, and every enemy bullet on screen is
  cleared. Earned from power-ups.

### Power-ups

Shooting a red squadron completely, a supply depot, a cargo ship or a
transport leaves a power-up:

| | Power-up | Effect |
|---|---|---|
| **POW** | Weapon upgrade | More guns, five levels (one is lost with each plane; at most three are carried into the next mission) |
| **+** | Field repair | Restores almost half of the armour |
| **R** | Rocket salvo | One more salvo (max 9) |
| **W** | Wingmen | Two escorts fly and fire with you for 25 s |
| **S** | Armour plating | Damage taken is cut by three quarters for 12 s |
| **1UP** | Extra plane | One more life |
| **★** | Medal | Points, worth more each time |

## 3. Campaigns, progression and scoring

Each campaign has **40 missions in four acts** of ten (for example the US
Pacific campaign: The Solomons, Island Hopping, The Philippine Sea, Home
Waters). Missions are generated from a fixed seed, so mission 17 of a
campaign is always the same mission, with its own terrain, weather, time
of day, enemy waves and music. Later missions are longer and harder.

**Bosses** close missions 10, 20 and 30: a cruiser, an aircraft carrier,
a battleship, a railway gun, a flak tower, a lead bomber, a flying boat, a
long-range bomber or a super-heavy bomber, depending on the campaign. Bosses have destructible
turrets and engines; their armoured core opens when most of them are
destroyed. **Mission 40** ends with a megaboss with three phases (a
super-battleship, a land cruiser or a giant eight-engine bomber).

**Pilot progression.** Every mission won raises:

* **XP** — rank, from Cadet through Pilot Officer, Flying Officer, …, Ace,
  Double Ace to Legend. The rank is recorded in the top 10.
* **Stamina** — maximum armour (+2 per mission, +5 more for a boss, +1 for
  an untouched mission).
* **Strength** — firepower of guns, bombs and rockets (+1.5 % per mission,
  +5 % more for a boss).

**Score.** Points per kill (bigger targets are worth more), a chain
multiplier for quick successive kills (up to ×3), and mission bonuses:
mission complete, marksman (accuracy ≥ 50 %), untouched or light damage,
no losses, long chains and boss kills. Everything is multiplied by the
difficulty's score factor. There is one top 10 per difficulty.

## 4. Settings in the game

*Settings* (title screen, briefing or pause menu) has four tabs; all
choices are kept in the browser:

* **Controls** — two keys per action (select a slot and press a key;
  Backspace clears it), auto-fire, touch controls (automatic, always,
  never), touch sensitivity, gamepad dead zone.
* **Display** — theme (Squadron, Pacific, Grey Wolf, Red Sun, Night Raid,
  Arcade, Newsreel), HUD colour, colour filter (natural, vivid,
  technicolor, vintage film, newsreel, warm, cool), CRT scanlines, screen
  shake, effects quality, FPS counter.
* **Audio** — master, music and effects volume; music and sound on/off.
* **Game** — default difficulty.

The server's options set the defaults for new players (theme, auto-fire,
screen shake, music, sound, touch controls).

### Screens

The playfield is 600 units wide and between 800 and 1300 high, depending
on the aspect ratio, so the same game fits a phone held upright, a tablet,
a laptop and a TV. On wide screens the score, mission, pilot and weapon
information moves to side panels; on narrow screens it is overlaid. The
canvas renders at the device's pixel density (capped at 4K) and sprites
are rendered at the matching resolution.

## 5. Running the server

```bash
ww2-airbattle -port 8080
```

```bash
ww2-airbattle -config /etc/ww2-airbattle/ww2-airbattle.json
```

```bash
WW2AIR_PORT=8443 WW2AIR_TLS_CERT=/etc/ww2-airbattle/tls/fullchain.pem WW2AIR_TLS_KEY=/etc/ww2-airbattle/tls/privkey.pem ww2-airbattle
```

Settings are applied in this order, later ones winning: built-in defaults,
the JSON file (`-config` or `WW2AIR_CONFIG`), environment variables
`WW2AIR_<FLAG>` (flag name in upper case, `-` as `_`), command line flags.
Unknown keys in the JSON file are errors, so typos do not go unnoticed.

```bash
ww2-airbattle -config my.json -check-config
```

```bash
ww2-airbattle -config my.json -print-config
```

The first validates and exits; the second prints the effective
configuration (with secrets masked).

For development, `-static-dir web -sandbox=false` serves the client from
the source tree.

## 6. Configuration reference

The shipped [configs/ww2-airbattle.json](../configs/ww2-airbattle.json)
lists every key with its default.

### Network

| Key | Flag | Default | |
|---|---|---|---|
| `listen` | `-listen` | `0.0.0.0` | Listen address |
| `port` | `-port` | `8096` | TCP port (HTTP, or HTTPS with a certificate) |
| `trustProxyHeaders` | `-trust-proxy-headers` | `false` | Use `X-Forwarded-For`/`-Proto` from trusted proxies |
| `trustedProxies` | `-trusted-proxies` | loopback | CIDRs whose headers are trusted |
| `frameAncestors` | `-frame-ancestors` | `'self'` | Origins allowed to embed the game (arcade launcher) |
| `tls.cert`, `tls.key` | `-tls-cert`, `-tls-key` | | PEM files; enables HTTPS; reloaded when they change |
| `tls.redirectPort` | `-tls-redirect-port` | `0` | Plain HTTP port that redirects to HTTPS and serves ACME challenges |
| `tls.acmeWebroot` | `-acme-webroot` | | Directory for Let's Encrypt HTTP-01 challenges |
| `tls.hsts` | `-hsts` | `false` | Send `Strict-Transport-Security` |
| `tls.minVersion` | `-tls-min-version` | `1.2` | `1.2` or `1.3` |

### Game

| Key | Flag | Default | |
|---|---|---|---|
| `game.title` | `-title` | WW2 Air Battle | Browser title |
| `game.defaultDifficulty` | `-difficulty` | `normal` | Preselected difficulty |
| `game.campaigns` | `-campaigns` | all four | Campaigns offered, e.g. `-campaigns us-pacific,jp-pacific` |
| `game.lives` | `-lives` | `-1` | Lives per credit for all difficulties (1–9; −1 = per difficulty) |
| `game.continues` | `-continues` | `-1` | Continues per run (0–99; −1 = per difficulty) |
| `game.scoresPerTable` | `-scores-per-table` | `10` | Entries per top list |
| `game.maxNameLength` | `-max-name-length` | `14` | Pilot name length |
| `game.allowLevelSelect` | `-level-select` | `false` | Accept runs that start after mission 1 |
| `game.autoFire` | `-auto-fire` | `true` | Default for new players |
| `game.screenShake` | `-screen-shake` | `true` | Default for new players |
| `game.touchControls` | `-touch-controls` | `auto` | `auto`, `on`, `off` |
| `game.theme` | `-theme` | `squadron` | Default theme |
| `game.music`, `game.sound` | `-music`, `-sound` | `true` | Defaults for new players |
| `game.runTokenTTL` | `-run-token-ttl` | `168h` | How long a run may last and still submit its score |
| `game.maxScorePerSecond` | `-max-score-per-second` | `4000` | Plausibility bound for scores |
| `game.scoreSecret` | `-score-secret` | random | Key for run tokens (default: `dataDir/secret.key`) |

### Storage, logging, limits, sandbox

| Key | Flag | Default | |
|---|---|---|---|
| `dataDir` | `-data-dir` | `data` | High scores (`scores.json`) and `secret.key` |
| `logLevel`, `logFormat` | `-log-level`, `-log-format` | `info`, `text` | `json` for log collectors |
| `limits.requestsPerMinute` | `-rate-limit` | `600` | Per client IP, 0 = off |
| `limits.scoresPerMinute` | `-score-rate-limit` | `6` | Score submissions per client IP |
| `limits.readTimeout` … `idleTimeout` | `-read-timeout` … | 15s / 30s / 2m | HTTP timeouts |
| `sandbox.enabled` | `-sandbox` | `true` | Landlock, seccomp, capabilities, no_new_privs |
| `sandbox.user`, `sandbox.group` | `-sandbox-user`, `-sandbox-group` | | Account to switch to when started as root |
| `sandbox.strict` | `-sandbox-strict` | `false` | Refuse to start if a mechanism is missing |
| `sandbox.landlock`, `sandbox.seccomp` | `-landlock`, `-seccomp` | `true` | Individual mechanisms |

## 7. HTTP API

| Method and path | |
|---|---|
| `GET /api/config` | Client configuration (difficulties, campaigns, defaults, limits) |
| `POST /api/run` `{"difficulty","campaign","level"}` | Starts a run; returns `{"token"}` |
| `GET /api/scores?difficulty=normal` | One top list (`all` = best of all difficulties) |
| `POST /api/scores` `{"token","name","score","level","campaign","kills","rank","cleared","difficulty"}` | Submits a finished run; returns the table and the position |
| `GET /healthz` | Liveness (`ok`) |

## 8. Arcade launcher

WW2 Air Battle plugs into [arcadelauncher](https://github.com/rom/arcadelauncher):
[deploy/arcade/ww2-airbattle.json](../deploy/arcade/ww2-airbattle.json) is
its catalog entry and `ww2-airbattle.jpg` its 960×600 cover. Copy both to
the launcher's games directory and install the binary on its `PATH` (or
let the launcher build it from the `source` section). The launcher starts
the game with `-listen {address} -port {port} -data-dir {data}
-trust-proxy-headers=true`, checks `/healthz`, reads the high scores from
`/api/scores?difficulty=all` and stops the server when idle.

Inside the launcher:

* the game starts on its title screen; *Exit to arcade* appears in the
  title, pause and game over menus and returns to the launcher;
* holding **Esc** leaves the game at any time (the launcher's bridge), a
  short press pauses;
* the gamepad works directly (`nativeGamepad`), and the launcher's button
  mapping sends A = fire, B = bombs, X = roll, Y = rockets, Start = pause;
* a submitted score (`POST /api/scores`) tells the launcher that a game
  ended.
