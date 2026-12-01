// Online races: a seat changing hands mid-race, and dropping into a race that's already going.
// Kept apart from the UI so the same code runs in the game and in the headless race tests.

const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const STEP = 1 / 120;

// ctx: { race, world, host (bool), newCar() -> Car (already in the scene), setLook(car, look), note(text) }
// On the host this does the handover and returns where the car is (for its new driver);
// on guests it just updates who's who.
export function seatChange(ctx, seat, kind, s, p, was) {
  const { race, world, host } = ctx;
  let r = race.racers.find((x) => x.id === seat.id);
  if (r && r.isPlayer) return null; // my own seat: the host talks to me about that directly
  if (!r) {
    if (kind === 'gone' || kind === 'away') return null;
    // someone new, lining up behind the pack
    const c = ctx.newCar();
    r = race.addRacer({ car: c, id: seat.id, name: seat.name, paint: seat.paint, isPlayer: false, human: true, puppet: true });
    if (host) {
      const live = race.racers.filter((x) => x !== r && !x.finished && !x.gone).sort((x, y) => x.prog - y.prog);
      const last = live[0] || race.player;
      const fi = last.fi >= 5 ? last.fi - 4 : last.fi;
      world.respawn(c, fi);
      c.step(STEP, IDLE, world);
      c.vx = c.vz = 0;
      c.events.length = 0;
      r.fi = fi;
      r.lap = last.lap;
      r.prog = (r.lap - 1) * world.track.n + fi;
    } else if (s) {
      c.applyState(s, 0);
      race.applyProgress(r, p);
    }
  }
  r.name = seat.name;
  r.paint = seat.paint;
  // a new driver brings their own car (a bot keeping a seat warm keeps driving theirs)
  if (kind !== 'away' && kind !== 'gone' && ctx.setLook) ctx.setLook(r.car, seat.look);
  r.car.setPaint(seat.paint);
  if (kind === 'gone') {
    race.drop(seat.id);
    r.car.root.visible = false;
    ctx.note(`${was || seat.name} left the race`);
    return null;
  }
  if (kind === 'away') {
    if (host) race.toBot(r, race.racers.indexOf(r) + 1);
    else {
      r.human = false;
      r.away = true;
      ctx.note(`${seat.name} dropped out. a bot has their car until they're back`);
    }
    return null;
  }
  // takeover / back / new: a person is driving this seat from now on
  if (host) race.toRemote(r);
  else {
    r.human = true;
    r.away = false;
    r.gone = false;
    ctx.note(kind === 'back' ? `${seat.name} is back` : kind === 'takeover' ? `${seat.name} joined (took over from ${was})` : `${seat.name} joined the race`);
  }
  r.car.root.visible = true;
  return host ? { t: race.t, phase: race.phase, count: race.count, s: r.car.packState(), p: race.progressOf(r) } : null;
}

// Take the host's clock and, when dropping in mid-race, my seat's car from where it is now.
// Returns true if the car was handed over.
export function resumeRace(race, car, d) {
  race.resumeAt(d);
  if (!d.s) return false;
  car.adopt(d.s);
  race.adoptProgress(race.player, d.p);
  return true;
}
