# Mini Drift

A tiny low-poly drifting game that runs in your browser. Cruise an endless road, or race five rivals in kart race mode.

**Play:** https://tylerkoa.github.io/minidrift/

### Kart race mode

- Three tracks: **Mudwood Trail** (a muddy dirt road through the pines, with hills and puddles), **Sunset Grand Prix** (a wide, fast circuit with kerbs, tire walls and grandstands) and **Downtown Rush** (busy city streets with traffic to dodge)
- Five AI rivals on easy, normal or hard. They brake for bends, dodge traffic, use boost pads, trick off jumps and fire their own turbos
- Drift turbo: hold a drift to charge it (blue, then orange, then purple sparks) and let go to fire it
- Jumps and tricks: tap the drift button in the air to flip, roll or spin, and you get a boost when you land
- Boost pads, a 3-2-1 countdown with a rocket start (hit the gas on the last light), lap times and your best time per track

### Online

- Race friends over the internet: one player creates a room and shares the 5-letter code or the invite link, the others join
- Up to 6 players. The host picks the track and whether bots fill the empty grid spots
- Each player drives their own car on their own machine and sends its position about 20 times a second. The host also runs the bots and relays everything, and other cars are smoothed so they glide instead of jumping
- Peer to peer over WebRTC. [PeerJS](https://peerjs.com) (vendored in `vendor/peerjs`) uses its free public server to introduce players, plus public STUN/TURN servers when a direct connection isn't possible

### Endless drive

- An endless road with sweepers, tight hairpins and the odd jump, and a new road every time
- Five areas that blend into each other: Clover Meadow, Sakura Hills, Maple Ridge, Frosty Pass, Lavender Coast
- Drift chains with a multiplier, and cones to knock over
- Weather: clear, rain, storm, snow, fog, or auto
- Times of day, three camera modes, tilt-shift miniature look, a generative lofi radio
- Keyboard, gamepad and touch controls

## Controls

WASD or the arrow keys drive. Hold space to drift and let go to fire the turbo. Tap space in the air to do a trick. T turns on cruise (endless only). C changes the camera. M toggles the radio. R puts you back on the road. Esc opens the menu.

## Credits

- Built with [three.js](https://threejs.org) (MIT license, see `vendor/three/LICENSE`)
- [PeerJS](https://peerjs.com) for online play (MIT license, see `vendor/peerjs/LICENSE`)
- [Fredoka](https://fonts.google.com/specimen/Fredoka) font (SIL Open Font License, see `fonts/OFL.txt`)
- The car and props are modeled procedurally in Blender. All music and sounds are synthesized live in the browser.
