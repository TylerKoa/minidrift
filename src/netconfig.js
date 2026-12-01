// Connection servers for online play.
//
// Players connect to each other directly (WebRTC). STUN servers help two players find a path
// to each other; TURN servers relay the traffic when no direct path exists. The free public
// ones below cover most home and mobile networks.
//
// Some strict networks (school, office, hotel wifi) only allow web traffic on port 443. To get
// through those you need a TURN server that listens on 443 over TLS. Free tiers exist (for
// example metered.ca or expressturn.com): sign up, then paste what they give you here, e.g.
//
//   export const EXTRA_ICE_SERVERS = [
//     { urls: 'turns:your-server.example.com:443?transport=tcp', username: '...', credential: '...' },
//   ];
//
// Anything listed here is public (it ships to every player's browser), so only use credentials
// a provider says are safe to embed in a web page.
export const EXTRA_ICE_SERVERS = [];

export const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  {
    // PeerJS's free relay, over UDP and (for networks that block UDP) TCP
    urls: [
      'turn:eu-0.turn.peerjs.com:3478',
      'turn:us-0.turn.peerjs.com:3478',
      'turn:eu-0.turn.peerjs.com:3478?transport=tcp',
      'turn:us-0.turn.peerjs.com:3478?transport=tcp',
    ],
    username: 'peerjs',
    credential: 'peerjsp',
  },
  ...EXTRA_ICE_SERVERS,
];
