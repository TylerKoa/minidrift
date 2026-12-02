# Mini Drift

A tiny, chill low-poly drifting game that runs in your browser. Cruise an endless road through changing weather, or race five rivals in kart race mode.

**Play:** https://tylerkoa.github.io/minidrift/

### Garage

- Four rides: the **Pocket Coupe** (the all-rounder), the **Kaiju GT** (a long-hood bruiser with four round tail lights, fastest flat out), the **Trail Buddy** (a boxy 4x4 that shrugs off grass and mud) and the **Mini Pickup** (a lifted toy truck, floaty and bouncy)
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
- Five areas that blend into each other: Clover Meadow, Sakura Hills, Maple Ridge, Frosty Pass, Lavender Coast
- Drift chains with a multiplier, cones to knock over, and scrap screws in small lines and curve arcs to collect for garage unlocks
- Weather: clear, rain, storm, snow (it sticks, and your wheels leave tracks), fog, or auto
- Times of day, three camera modes, tilt-shift miniature look, a generative lofi radio
- Keyboard, gamepad and touch controls

## Controls

WASD or the arrow keys drive. Space drifts (in a race, a long drift charges a turbo that fires when you straighten out, and tapping space off a ramp does a trick). T turns on cruise (endless only). C changes the camera. M toggles the radio. R puts you back on the road. Esc opens the menu.

## Credits

- Built with [three.js](https://threejs.org) (MIT license, see `vendor/three/LICENSE`)
- [PeerJS](https://peerjs.com) for online play (MIT license, see `vendor/peerjs/LICENSE`)
- [Fredoka](https://fonts.google.com/specimen/Fredoka) font (SIL Open Font License, see `fonts/OFL.txt`)
- The coupe, the Mini Pickup and the props are modeled procedurally in Blender; the other cars and all the mods are built in code (`src/carmodels.js`). All music and sounds are synthesized live in the browser.
