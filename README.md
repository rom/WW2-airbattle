# WW2 Air Battle

<p align="center">
  <img src="docs/images/cover.jpg" alt="WW2 Air Battle" width="820">
</p>

A vertical-scrolling Second World War air combat shooter in the classic
arcade style. It runs in the browser and is served by a single hardened Go
binary.

* **Pick a side**: the **United States** (P-38 Lightning over the Pacific
  or P-51 Mustang over Europe), **Germany** (Bf 109 over Europe) or
  **Japan** (A6M Zero over the Pacific).
* **Air, ground and naval combat** against fighters, aces, dive and torpedo
  bombers, medium and heavy bombers, jets, transports, tanks, trucks,
  trains, flak, bunkers, artillery, depots, PT boats, landing barges,
  destroyers, cruisers, cargo ships and submarines. Guns, bombs, evasive
  rolls, homing rocket salvos, wingmen and power-ups.
* **40 missions per campaign** in four acts, a **boss every 10 missions**
  (cruisers, carriers, battleships, a railway gun, a flak tower, bombers)
  and a **megaboss at mission 40**.
* **Pilot progression**: every mission won adds **XP** (rank from Cadet to
  Legend), **stamina** (armour) and **strength** (firepower). Campaigns are
  saved and can be continued.
* **Six difficulties** (super easy, easy, normal, hard, super hard,
  insane) with a **top 10** for each.
* **Procedural graphics**: about 50 aircraft types, ships, vehicles and
  bosses drawn from code; scrolling terrain with oceans, atolls, jungle,
  coasts, harbours, fields, towns, forests, desert, snow, mountains and
  battlefields; clouds with shadows, dawn, dusk, night with searchlights,
  rain, snow and thunderstorms; explosions, smoke, wakes and flak.
* **Procedural music** for every mission and boss, in the style of your
  side, and synthesised sound effects, without any audio files.
* **Settings**: rebindable keys, gamepads, touch controls, seven themes,
  HUD colours, colour filters, CRT scanlines, audio volumes.
* **Responsive**: phones, tablets, desktops and 4K TVs.
* **English and Swedish**: follows the browser, or pick a flag in the top
  right corner.
* Works standalone or in the
  [arcade launcher](https://github.com/rom/arcadelauncher).

| | |
|---|---|
| ![Choose your side](docs/images/select.jpg) | ![Over the Channel coast](docs/images/gameplay.jpg) |
| ![A carrier boss](docs/images/boss.jpg) | ![Debrief and pilot progress](docs/images/debrief.jpg) |

## Quick start

You need Go 1.24 or later.

```bash
make build
```

```bash
bin/ww2-airbattle -port 8096 -data-dir data -sandbox=false
```

Then open <http://localhost:8096>. Every option can also be set in a JSON
config file (`-config configs/ww2-airbattle.json`) or with `WW2AIR_*`
environment variables; `bin/ww2-airbattle -help` lists them. For a real
installation use `scripts/install.sh`, which sets up a system user, the
systemd unit and the sandbox (see [INSTALL.md](docs/INSTALL.md)).

Default keys: arrow keys or **WASD** to fly, **Space** fire (auto-fire is
on by default), **X** bombs, **C** evasive roll, **V** rocket salvo,
**Enter** or **Esc** pause. Gamepads and touch work too.

## Documentation

* [Installation](docs/INSTALL.md): building, systemd, TLS certificates
  (self-signed and Let's Encrypt), SELinux and AppArmor, Docker, reverse
  proxies.
* [Usage](docs/USAGE.md): playing, controls, campaigns, progression and
  scoring, settings, server configuration, HTTP API, the arcade launcher.
* [Design and architecture](docs/DESIGN.md): server, simulation, mission
  generator, procedural terrain, sprites and music, input and layout.
* [Security](docs/SECURITY.md): Landlock, seccomp, capabilities, systemd
  sandboxing, SELinux, AppArmor, web hardening, score integrity.

## Certificates

```bash
scripts/gen-selfsigned.sh -n game.lan -d tls
```

```bash
sudo scripts/letsencrypt.sh -d game.example.com -e admin@example.com
```

The first creates a self-signed certificate in `tls/` (`-c` makes a small
local CA instead); the second gets a Let's Encrypt certificate, installs it
into `/etc/ww2-airbattle/tls` and sets up renewal. The server reloads
renewed certificates without a restart. Run either with `-h` for all
options, and start the server with `-tls-cert` and `-tls-key`.

## Development

```bash
make test
```

runs `go vet`, the Go tests and the JavaScript tests (`node --test`, Node
20 or later). `bin/ww2-airbattle -static-dir web -sandbox=false` serves the
client from disk so edits show up on reload. The client is plain ES
modules with no build step.

## License

GPL-3.0, see [LICENSE](LICENSE). The fonts in `web/fonts` (Black Ops One
and Oswald) are under the SIL Open Font License, included next to them.
