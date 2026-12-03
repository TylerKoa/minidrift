# Mini Drift

A tiny, chill low-poly drifting game that runs in your browser. Cruise an endless road through changing weather, or race five rivals in kart race mode.

**Play:** https://tylerkoa.github.io/minidrift/

### Garage

- Five rides: the **Pocket Coupe** (the all-rounder), the **Kaiju GT** (a long-hood bruiser with four round tail lights, fastest flat out), the **Trail Buddy** (a boxy 4x4 that shrugs off grass and mud), the **Mini Pickup** (a lifted toy truck, floaty and bouncy) and the **Pocket F1** (a chubby toy formula car with a helmeted driver and fat rear tires: grippy, low, hates grass)
- Bolt-on mods for the cars: a widebody kit, a spoiler or an over-the-top XL wing, and an XL exhaust that throws bigger flames
- Underglow (rainbow or a solid color) and drift smoke styles: cloud, rainbow, flame, sakura petals, sparkles, hearts
- Mods are for looks; each car drives a little differently. Your build is saved, rivals turn up in random builds, and online everyone sees everyone's car

### Kart race mode

- Three tracks: **Mudwood Trail** (a muddy dirt road through the pines, with hills and puddles), **Sunset Grand Prix** (a wide, fast circuit with kerbs, tire walls and grandstands) and **Downtown Rush** (busy city streets with traffic to dodge)
- Five AI rivals on easy, normal or hard. They brake for bends, dodge traffic, use boost pads, trick off jumps and fire their own turbos
- Drift turbo: hold a drift to charge it (blue, then orange, then purple sparks); it fires when you straighten out
- Jumps and tricks on the race tracks: tap the drift button off a ramp to flip, roll or spin, and you get a boost when you land
- Boost pads, a 3-2-1 countdown with a rocket start (hit the gas on the last light), lap times and your best time per track

### Online

- Race friends over the internet: one player creates a room and shares the 5-letter code or the invite link, the others join
- Up to 6 players. The host picks the track and whether bots fill the empty grid spots
- Join any time: arrive mid-race and you take over a bot's car (or line up behind the pack if there are no bots)
- Drop out and come back: if your connection blips or you refresh the page, a bot keeps your seat warm and you get your car back when you reconnect, which happens on its own
- The race keeps running when a player (even the host) switches to another tab; autopilot holds their wheel until they're back
- Each player drives their own car on their own machine and sends its position about 20 times a second. The host also runs the bots and relays everything, and other cars are smoothed so they glide instead of jumping
- Peer to peer over WebRTC. [PeerJS](https://peerjs.com) (vendored in `vendor/peerjs`) uses its free public server to introduce players, plus public STUN/TURN servers when a direct connection isn't possible
- Strict networks (some school, office and hotel wifi) can still block the connection. To get through those, add your own TURN server on port 443 in `src/netconfig.js`

### Endless drive

- An endless road with sweepers and tight hairpins (no jumps, it's a chill drive), and a new road every time. Drifting here is smooth: no hop, no turbo
- Areas that blend into each other: Clover Meadow, Sakura Hills, Maple Ridge, Frosty Pass, Lavender Coast and more
- **Toy Room**: right after Clover Meadow the road drives through the front door of a giant house into a kid's bedroom, and you're a tiny die-cast car. The road turns into an orange plastic toy track with blue joints, running past a bed, bookshelf, toy chest, alphabet blocks, crayons, a rocket, a teddy and more. Toy blocks are worth points when you knock them over. With **loops & jumps** on (settings, world tab, on by default) the track also gets full loops, orange kicker jumps and spinning tire boosters. Turn it off for a chill drive
- Drift chains with a multiplier, cones to knock over, and scrap screws in small lines and curve arcs to collect for garage unlocks
- Weather: clear, rain, storm, snow (it sticks, and your wheels leave tracks), fog, or auto
- Times of day, three camera modes, tilt-shift miniature look, a generative lofi radio
- Keyboard, gamepad and touch controls

## Controls

WASD or the arrow keys drive. Space drifts (in a race, a long drift charges a turbo that fires when you straighten out, and tapping space off a ramp does a trick). T turns on cruise (endless only). P turns on pro drift (endless only): the car slides the road flat out by itself and stays on the asphalt, and steering while it is on moves it to that side of the road. C changes the camera. M toggles the radio. R puts you back on the road. Esc opens the menu.

## Editing this repo

- No build step. `index.html` plus plain ES modules in `src/`, three.js vendored in `vendor/three`. GitHub Pages serves `main` as it is.
- **Do not put `?v=...` tags on imports, the stylesheet or the `main.js` tag.** The loader at the top of `index.html` stamps every file with the page's own deploy time, so one deploy is always one consistent set of files. Hand-typed tags used to leave browsers running a new `index.html` with an old cached `ui.js`, which froze the game on the loading screen, and two different tags on one file loaded it twice (that broke the Mini Pickup).
- A new file in `src/`: write `import { X } from './x.js'` and add its name to the `MODULES` list at the top of `index.html` so it gets the build stamp on the first visit too.
- If the game fails before the title screen it reloads itself clean once, then shows a card with a reload button. `window.mdBoot` (in `index.html`) is that loader. `main.js` calls `mdBoot.ready()` when the title screen is up and `mdBoot.fail(err)` if the start fails. Keep both calls.
- Bump the version text in `index.html` (`#loading-version`) and `GAME_VERSION` in `src/main.js` together.
- To test, serve the folder over HTTP (any static server) and open it. Opening `index.html` as a file does not work.
- **The Toy Room lives in `src/toyroom.js`.** It owns the room layout (walls, doors, furniture), the toy props, the toy track pieces, and the loop ride (the car follows a precomputed loop path on rails, see `startLoop` / `stepLoop`). `terrain.js` flattens the land to the room floor, `world.js` streams the room shell and track pieces, and `World.setStunts` turns loops & jumps on or off.
- **Pro drift lives in `src/prodrift.js`.** It copies a few handling numbers from `Car.step` in `car.js` (they are listed at the top of the file). It test-drives ahead with the real `Car.step`, so it stays on the road when handling is tuned, but update those numbers there too so it stays sharp.

## Credits

- Built with [three.js](https://threejs.org) (MIT license, see `vendor/three/LICENSE`)
- [PeerJS](https://peerjs.com) for online play (MIT license, see `vendor/peerjs/LICENSE`)
- [Fredoka](https://fonts.google.com/specimen/Fredoka) font (SIL Open Font License, see `fonts/OFL.txt`)
- The coupe, the Mini Pickup and the props are modeled procedurally in Blender; the other cars and all the mods are built in code (`src/carmodels.js`). All music and sounds are synthesized live in the browser.
