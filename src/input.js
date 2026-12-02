// Keyboard + gamepad. poll() gives analog driving input, take(action) gives one-shot presses.

const BIND = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  drift: ['Space', 'ShiftLeft', 'ShiftRight'],
};
const ACTIONS = {
  KeyR: 'reset',
  KeyC: 'camera',
  KeyM: 'music',
  KeyT: 'cruise',
  KeyP: 'pro',
  KeyH: 'hud',
  Escape: 'pause',
  KeyP: 'pause',
  Enter: 'start',
};

export class Input {
  constructor() {
    this.touchMode = false;
    this.touch = { left: false, right: false, brake: false, drift: false };
    this.down = new Set();
    this.queue = new Set();
    this.padPrev = [];
    this.usingPad = false;
    const block = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
      if (block.has(e.code)) e.preventDefault();
      if (!e.repeat && ACTIONS[e.code]) this.queue.add(ACTIONS[e.code]);
      this.down.add(e.code);
      this.usingPad = false;
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => {
      this.down.clear();
      this.queue.add('blur');
    });
  }

  // on-screen buttons: each [data-t] button holds its action while pressed
  bindTouch(root) {
    for (const b of root.querySelectorAll('[data-t]')) {
      const name = b.dataset.t;
      const press = (on) => {
        b.classList.toggle('down', on);
        if (name === 'menu') {
          if (on) this.queue.add('pause');
        } else if (name === 'cruise' || name === 'pro') {
          if (on) this.queue.add(name);
        } else this.touch[name] = on;
      };
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        press(true);
      });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => press(false));
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  _any(list) {
    for (const k of list) if (this.down.has(k)) return true;
    return false;
  }

  take(action) {
    if (this.queue.has(action)) {
      this.queue.delete(action);
      return true;
    }
    return false;
  }

  clearQueue() {
    this.queue.clear();
  }

  poll() {
    let throttle = this._any(BIND.up) ? 1 : 0;
    let brake = this._any(BIND.down) ? 1 : 0;
    let steer = (this._any(BIND.left) ? 1 : 0) - (this._any(BIND.right) ? 1 : 0);
    let handbrake = this._any(BIND.drift);
    if (this.touchMode) {
      const t = this.touch;
      if (t.brake) brake = 1;
      if (t.left || t.right) steer = (t.left ? 1 : 0) - (t.right ? 1 : 0);
      if (t.drift) handbrake = true;
    }

    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const b = (i) => (p.buttons[i] ? p.buttons[i].value : 0);
      const pressed = (i) => !!(p.buttons[i] && p.buttons[i].pressed);
      const ax = p.axes[0] || 0;
      const st = Math.abs(ax) > 0.12 ? -Math.sign(ax) * ((Math.abs(ax) - 0.12) / 0.88) : 0;
      const rt = b(7);
      const lt = b(6);
      if (Math.abs(st) > 0.01 || rt > 0.05 || lt > 0.05 || pressed(0)) this.usingPad = true;
      if (Math.abs(st) > Math.abs(steer)) steer = st;
      throttle = Math.max(throttle, rt);
      brake = Math.max(brake, lt);
      handbrake = handbrake || pressed(0) || pressed(1) || pressed(5);
      const edges = { 2: 'reset', 3: 'camera', 9: 'pause', 8: 'music', 4: 'cruise' };
      for (const i in edges) {
        const now = pressed(+i);
        if (now && !this.padPrev[i]) this.queue.add(edges[i]);
        this.padPrev[i] = now;
      }
      if (pressed(0) && !this.padPrev.a) this.queue.add('padA');
      this.padPrev.a = pressed(0);
      break;
    }
    return { throttle, brake, steer, handbrake };
  }
}
