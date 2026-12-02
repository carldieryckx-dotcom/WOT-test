// Typewriter core for /lab: erase the current text character by character, then type the new one.
// DOM-free and self-contained, so it can be unit-tested in Node and inlined into the page script
// via Function.prototype.toString (the page has no external scripts). Keep it plain ES2015, with
// no references to anything outside the function body.
//
// opts.render({ text, empty, busy })  draw a frame; text is plain text (the page uses textContent),
//                                      empty = show the quiet dash, busy = animation still running
// opts.schedule(fn, ms) / opts.cancel(handle)   timers (setTimeout/clearTimeout in the browser)
// opts.reduced()                       true when prefers-reduced-motion: switch instantly
// opts.typeMs / eraseMs / maxMs / minTick       speed (ms per character), cap per phase, smallest timer
//
// set(text): go to the newest text. A running animation is broken off: it erases from whatever is
// visible at that moment and then types the newest text; intermediate texts are never queued.
// Characters are Unicode code points (Array.from), so an emoji is one keystroke.

export function createTypewriter(opts) {
  var render = opts.render;
  var schedule = opts.schedule;
  var cancel = opts.cancel;
  var reduced = opts.reduced || function () { return false; };
  var typeMs = opts.typeMs || 50;
  var eraseMs = opts.eraseMs || 25;
  var maxMs = opts.maxMs || 3000;
  var minTick = opts.minTick || 16;

  var shown = [];      // code points currently visible
  var target = null;   // code points of the newest text (null until the first set)
  var phase = 'idle';  // 'erase' | 'type' | 'idle'
  var timer = null;
  var perChar = 0;     // ms per character for the current phase

  function draw() {
    var busy = phase !== 'idle';
    var empty = !busy && target.length === 0;
    render({ text: empty ? '' : shown.join(''), empty: empty, busy: busy });
  }

  // Never more than maxMs for a phase: long texts get a proportionally faster pace.
  function pace(base, n) { return n > 0 ? Math.min(base, maxMs / n) : base; }

  function next() {
    // Very fast paces would hit the browser's minimum timer delay; batch characters instead.
    var count = Math.max(1, Math.ceil(minTick / perChar));
    timer = schedule(step.bind(null, count), perChar * count);
  }

  function startType() {
    phase = shown.length < target.length ? 'type' : 'idle';
    perChar = pace(typeMs, target.length);
  }

  function step(count) {
    timer = null;
    for (var i = 0; i < count && phase !== 'idle'; i++) {
      if (phase === 'erase') {
        shown.pop();
        if (shown.length === 0) startType();
      } else {
        shown.push(target[shown.length]);
        if (shown.length >= target.length) phase = 'idle';
      }
    }
    draw();
    if (phase !== 'idle') next();
  }

  function set(text) {
    if (typeof text !== 'string') return;
    var t = Array.from(text);
    if (target !== null && t.join('') === target.join('')) return;
    target = t;
    if (timer !== null) { cancel(timer); timer = null; }
    if (reduced()) {
      shown = target.slice();
      phase = 'idle';
      draw();
      return;
    }
    if (shown.length > 0) {
      phase = 'erase';
      perChar = pace(eraseMs, shown.length);
    } else {
      startType();
    }
    draw();
    if (phase !== 'idle') next();
  }

  return {
    set: set,
    /** Currently visible text (for tests and debugging). */
    shown: function () { return shown.join(''); },
    busy: function () { return phase !== 'idle'; },
  };
}

/** Source of the core, to inline into the page script. */
export const TYPEWRITER_SOURCE = createTypewriter.toString();
