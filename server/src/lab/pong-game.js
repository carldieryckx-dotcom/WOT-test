// Pong core for /pong: field, ball, two paddles and the score. DOM-free and self-contained, so it
// can be unit-tested in Node and inlined into the laptop page via Function.prototype.toString (the
// page has no external scripts). Keep it plain ES2015, with no references outside the function body.
//
// Logical field: W x H units (the page scales it to the canvas). Left paddle = player, right = CPU
// (1 player) or the second player (2 players). Field names: py/cy = left/right paddle centre,
// player/cpu = left/right score (in a 2-player game "cpu" is simply the right player).
// opts.random()  0..1 (Math.random in the browser), only for the serve angle
// opts.players   1 (default: right paddle is the CPU) or 2 (right paddle follows setTarget(y, 'right'))
//
// The game starts paused (waiting): no serve, ball and CPU still, player input ignored. start() begins
// play (first serve after SERVE_MS); pause() goes back to waiting: ball back to the centre and stopped,
// paddles stay where they are, the score is kept. The next start() replays that point (same serve side).
//
// Every player paddle (left; right too with 2 players) eases towards its own target with
// frame-rate-independent exponential smoothing:
//   y += (target - y) * (1 - exp(-dt / PLAYER_TAU))         PLAYER_TAU = 75 ms
// plus a speed limit (PLAYER_MAX_SPEED) as a safety net only. A new target never makes it jump.
//
// step(ms)          advance the game; long frames (tab in background) are capped at 100 ms and cut into
//                   sub-steps of at most 8 ms (the smoothing composes exactly over sub-steps)
// setTarget(y, side) where that player's paddle should go (paddle centre, field units); side 'left'
//                   (default) or 'right' (2 players only); null = stay put. Ignored while waiting.
// start() / pause() see above
// state()           snapshot for drawing and tests (playing = false while waiting)

export function createPong(opts) {
  var o = opts || {};
  var random = o.random || Math.random;
  var TWO = o.players === 2;
  var W = 800, H = 500;
  var PW = 10, PH = 80, R = 6, INSET = 24;
  var SPEED = 330, SPEED_MAX = 620, SPEEDUP = 1.06;
  var PLAYER_TAU = 75; // ms, time constant of the player paddle's easing towards its target
  var PLAYER_MAX_SPEED = 3000; // units/s, safety net on top of the easing (field is 500 high)
  var MAX_FRAME = 100; // ms simulated per step() at most: a hidden tab must not teleport anything
  var CPU_SPEED = 250; // units/s: slower than the ball gets, so the CPU can be beaten
  var CPU_DEAD = 10; // no jitter when the ball is almost level with the paddle
  var SERVE_MS = 900;
  var LX = INSET, RX = W - INSET - PW; // left edges of the paddles

  var s = {
    w: W, h: H, pw: PW, ph: PH, r: R, lx: LX, rx: RX,
    bx: W / 2, by: H / 2, vx: 0, vy: 0,
    py: H / 2, cy: H / 2, target: null, rtarget: null,
    player: 0, cpu: 0, wait: SERVE_MS, playing: false, dir: random() < 0.5 ? -1 : 1,
  };

  function clampPaddle(y) { return Math.max(PH / 2, Math.min(H - PH / 2, y)); }
  function toward(cur, goal, max) { var d = goal - cur; return Math.abs(d) <= max ? goal : cur + (d > 0 ? max : -max); }

  function serve() {
    var a = (random() - 0.5) * 0.7; // within about +-20 degrees
    s.bx = W / 2; s.by = H / 2;
    s.vx = s.dir * SPEED * Math.cos(a);
    s.vy = SPEED * Math.sin(a);
  }

  function bounce(paddleY, side) {
    var off = (s.by - paddleY) / (PH / 2 + R); // -1..1
    off = Math.max(-1, Math.min(1, off));
    var sp = Math.min(SPEED_MAX, Math.sqrt(s.vx * s.vx + s.vy * s.vy) * SPEEDUP);
    var a = off * 0.9; // up to ~52 degrees
    s.vx = side * sp * Math.cos(a);
    s.vy = sp * Math.sin(a);
  }

  function point(byPlayer) {
    if (byPlayer) s.player++; else s.cpu++;
    s.dir = byPlayer ? 1 : -1; // serve towards whoever lost the point
    rest();
  }

  function ease(y, target, dt) { // new paddle centre
    if (target === null) return y;
    var goal = clampPaddle(target), d = goal - y;
    if (Math.abs(d) < 0.01) return goal;
    var m = d * (1 - Math.exp(-dt / PLAYER_TAU)), lim = PLAYER_MAX_SPEED * dt / 1000;
    return y + Math.max(-lim, Math.min(lim, m));
  }

  function rest() { // ball back to the centre, stopped, waiting for the next serve
    s.bx = W / 2; s.by = H / 2; s.vx = 0; s.vy = 0;
    s.wait = SERVE_MS;
  }

  function tick(dt) {
    var sec = dt / 1000;
    s.py = ease(s.py, s.target, dt);
    if (TWO) s.cy = ease(s.cy, s.rtarget, dt);
    if (!s.playing) return; // waiting: no serve, ball and CPU still
    if (!TWO) { // CPU: follows the ball while it comes its way, otherwise drifts back to the middle.
      var goal = s.vx > 0 ? s.by : H / 2;
      if (Math.abs(goal - s.cy) > CPU_DEAD) s.cy = clampPaddle(toward(s.cy, goal, CPU_SPEED * sec));
    }

    if (s.wait > 0) {
      s.wait -= dt;
      if (s.wait <= 0) { s.wait = 0; serve(); }
      return;
    }
    var px = s.bx;
    s.bx += s.vx * sec;
    s.by += s.vy * sec;
    if (s.by < R) { s.by = R + (R - s.by); s.vy = Math.abs(s.vy); }
    if (s.by > H - R) { s.by = (H - R) - (s.by - (H - R)); s.vy = -Math.abs(s.vy); }

    // Paddle faces: crossed this sub-step and within the paddle's height.
    var lf = LX + PW, rf = RX;
    if (s.vx < 0 && px - R >= lf - 1 && s.bx - R < lf && Math.abs(s.by - s.py) <= PH / 2 + R) {
      s.bx = lf + R; bounce(s.py, 1);
    } else if (s.vx > 0 && px + R <= rf + 1 && s.bx + R > rf && Math.abs(s.by - s.cy) <= PH / 2 + R) {
      s.bx = rf - R; bounce(s.cy, -1);
    }
    if (s.bx < -R) point(false);
    else if (s.bx > W + R) point(true);
  }

  return {
    W: W,
    H: H,
    step: function (ms) {
      var left = Math.max(0, Math.min(MAX_FRAME, Number(ms) || 0));
      while (left > 0) { var d = Math.min(8, left); tick(d); left -= d; }
    },
    setTarget: function (y, side) {
      if (!s.playing) return;
      var v = (typeof y === 'number' && isFinite(y)) ? y : null;
      if (side === 'right') { if (TWO) s.rtarget = v; } else s.target = v;
    },
    start: function () { s.playing = true; },
    pause: function () {
      if (!s.playing) return;
      s.playing = false; s.target = null; s.rtarget = null;
      if (s.wait === 0) rest(); // mid-rally: that point is replayed after the next start
    },
    state: function () {
      return { w: W, h: H, pw: PW, ph: PH, r: R, lx: LX, rx: RX, bx: s.bx, by: s.by, vx: s.vx, vy: s.vy,
        py: s.py, cy: s.cy, player: s.player, cpu: s.cpu, serving: s.wait > 0, playing: s.playing, players: TWO ? 2 : 1 };
    },
  };
}

/** Source of the core, to inline into the page script. */
export const PONG_SOURCE = createPong.toString();
