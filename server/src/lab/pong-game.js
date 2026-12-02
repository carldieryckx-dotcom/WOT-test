// Pong core for /lab/pong: field, ball, two paddles and the score. DOM-free and self-contained, so it
// can be unit-tested in Node and inlined into the laptop page via Function.prototype.toString (the
// page has no external scripts). Keep it plain ES2015, with no references outside the function body.
//
// Logical field: W x H units (the page scales it to the canvas). Player paddle on the left, CPU right.
// opts.random()  0..1 (Math.random in the browser), only for the serve angle
//
// step(ms)          advance the game; long frames (tab in background) are capped and cut into sub-steps
// setTarget(y)      where the player paddle should go (paddle centre, field units); null = stay put
// state()           snapshot for drawing and tests

export function createPong(opts) {
  var o = opts || {};
  var random = o.random || Math.random;
  var W = 800, H = 500;
  var PW = 10, PH = 80, R = 6, INSET = 24;
  var SPEED = 330, SPEED_MAX = 620, SPEEDUP = 1.06;
  var PLAYER_SPEED = 900; // units/s, how fast the player paddle chases the tilt target
  var CPU_SPEED = 250; // units/s: slower than the ball gets, so the CPU can be beaten
  var CPU_DEAD = 10; // no jitter when the ball is almost level with the paddle
  var SERVE_MS = 900;
  var LX = INSET, RX = W - INSET - PW; // left edges of the paddles

  var s = {
    w: W, h: H, pw: PW, ph: PH, r: R, lx: LX, rx: RX,
    bx: W / 2, by: H / 2, vx: 0, vy: 0,
    py: H / 2, cy: H / 2, target: null,
    player: 0, cpu: 0, wait: SERVE_MS, dir: random() < 0.5 ? -1 : 1,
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
    s.bx = W / 2; s.by = H / 2; s.vx = 0; s.vy = 0;
    s.wait = SERVE_MS;
  }

  function tick(dt) {
    var sec = dt / 1000;
    if (s.target !== null) s.py = toward(s.py, clampPaddle(s.target), PLAYER_SPEED * sec);
    // CPU: follows the ball while it comes its way, otherwise drifts back to the middle.
    var goal = s.vx > 0 ? s.by : H / 2;
    if (Math.abs(goal - s.cy) > CPU_DEAD) s.cy = clampPaddle(toward(s.cy, goal, CPU_SPEED * sec));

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
      var left = Math.max(0, Math.min(100, Number(ms) || 0)); // a hidden tab must not teleport the ball
      while (left > 0) { var d = Math.min(8, left); tick(d); left -= d; }
    },
    setTarget: function (y) { s.target = (typeof y === 'number' && isFinite(y)) ? y : null; },
    state: function () {
      return { w: W, h: H, pw: PW, ph: PH, r: R, lx: LX, rx: RX, bx: s.bx, by: s.by, vx: s.vx, vy: s.vy,
        py: s.py, cy: s.cy, player: s.player, cpu: s.cpu, serving: s.wait > 0 };
    },
  };
}

/** Source of the core, to inline into the page script. */
export const PONG_SOURCE = createPong.toString();
