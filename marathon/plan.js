// Marathon training plan generator (pure functions, no DOM, no network).
// Builds a periodised plan from the start date to race day:
//   base → build → peak → taper, with a cutback week every 4th week.
// Volume starts near the runner's current level and grows gradually; the taper is
// computed from the planned peak week, not from the peakWeeklyKm setting.

export const RACE = {
  name: 'Skylux Marathon Kortrijk',
  date: '2027-04-25',
  distanceKm: 42.195,
};

export const DEFAULTS = {
  startDate: '2026-11-30',
  goalTime: '3:59:00',
  runsPerWeek: 4,
  currentWeeklyKm: 25,
  currentLongRunKm: 12,
  peakWeeklyKm: 60,
};

const DAY = 86400000;
export const parseDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
export const fmtDate = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => fmtDate(new Date(parseDate(s).getTime() + n * DAY));
export const daysBetween = (a, b) => Math.round((parseDate(b) - parseDate(a)) / DAY);
/** Monday-based weekday: 0 = Monday … 6 = Sunday */
export const weekday = (s) => (parseDate(s).getUTCDay() + 6) % 7;
export const mondayOf = (s) => addDays(s, -weekday(s));

export function parseTime(t) {
  const parts = String(t).trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  while (parts.length < 3) parts.unshift(0);
  const [h, m, s] = parts;
  return h * 3600 + m * 60 + s;
}
export function fmtPace(secPerKm) {
  const s = Math.round(secPerKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export function fmtDuration(sec) {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
const round05 = (x) => Math.round(x * 2) / 2;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Training paces in seconds per km, derived from the goal marathon pace. */
export function pacesFor(goalTime) {
  const mp = parseTime(goalTime) / RACE.distanceKm;
  const range = (a, b) => ({ min: mp + a, max: mp + b, label: `${fmtPace(mp + a)}–${fmtPace(mp + b)} /km` });
  return {
    marathon: { min: mp - 3, max: mp + 3, label: `${fmtPace(mp)} /km` },
    easy: range(45, 75),
    long: range(30, 60),
    recovery: range(75, 100),
    tempo: range(-22, -15),
    interval: range(-35, -28),
    mpSeconds: mp,
  };
}

export const TYPE_LABELS = {
  rest: 'Rust',
  easy: 'Rustige duurloop',
  recovery: 'Herstelloop',
  long: 'Lange duurloop',
  fartlek: 'Fartlek / snelheid',
  tempo: 'Tempo / drempel',
  interval: 'Intervallen',
  mp: 'Marathontempo',
  race: 'Wedstrijd',
  test: 'Testwedstrijd',
  cross: 'Cross-training',
  strength: 'Kracht',
};

// Tuesday (0 = Monday) is Carl's fixed 1-hour spinning class: never plan a run on it,
// whatever runsPerWeek is, race week included. Shown as cross-training (0 km, not a run).
export const SPINNING_DOW = 1;
export const SPINNING_TITLE = 'Spinning 1u';
const STRENGTH_DETAIL = 'Kuiten, heupen/billen en core: kuitheffen, lunges, single-leg deadlift, plank (2–3 sets)';

/** True when a plan day is a planned run (not rest, cross-training or strength). */
export const isRun = (d) => d.type !== 'rest' && d.type !== 'cross' && d.type !== 'strength';

// Quality sessions per phase: [title, work description, approx total km incl. warm-up/cool-down, pace key]
const QUALITY = {
  base: [
    ['Fartlek', '8 × 1′ vlot / 1′ rustig, met 2 km in- en uitlopen', 8, 'tempo'],
    ['Heuvels', '8 × 45″ stevig bergop, rustig terug, met 2 km in- en uitlopen', 8, 'interval'],
    ['Rustig + strides', 'Rustige loop met 6 × 100 m versnellingen op het einde', 7, 'easy'],
    ['Fartlek', '10 × 1′ vlot / 1′ rustig, met 2 km in- en uitlopen', 9, 'tempo'],
  ],
  build: [
    ['Tempo', '3 × 10′ op drempeltempo, 2′ dribbel, met 2 km in- en uitlopen', 11, 'tempo'],
    ['Intervallen', '5 × 1 km op 10K-tempo, 2′ dribbel, met 2,5 km in- en uitlopen', 11, 'interval'],
    ['Tempo', '2 × 15′ op drempeltempo, 3′ dribbel, met 2 km in- en uitlopen', 12, 'tempo'],
    ['Intervallen', '6 × 800 m op 10K-tempo, 90″ dribbel, met 2,5 km in- en uitlopen', 10, 'interval'],
    ['Tempo', '25′ continu op drempeltempo, met 2,5 km in- en uitlopen', 11, 'tempo'],
  ],
  peak: [
    ['Intervallen', '6 × 1 km op 10K-tempo, 2′ dribbel, met 2,5 km in- en uitlopen', 12, 'interval'],
    ['Tempo', '4 × 2 km op drempeltempo, 2′ dribbel, met 2 km in- en uitlopen', 14, 'tempo'],
    ['Intervallen', '3 × 3 km iets sneller dan marathontempo, 3′ dribbel, met 2 km in- en uitlopen', 14, 'tempo'],
  ],
  taper: [
    ['Scherpte', '4 × 1 km op marathontempo, 2′ dribbel, met 2 km in- en uitlopen', 9, 'marathon'],
    ['Scherpte', '3 × 1 km op 10K-tempo, 2′ dribbel, met 2 km in- en uitlopen', 8, 'interval'],
  ],
};

// Which weekday carries which kind of run, by runs per week (0 = Monday).
// Tuesday (SPINNING_DOW) stays free in every layout.
export const LAYOUTS = {
  3: { 2: 'q', 4: 'easy', 6: 'long' },
  4: { 0: 'easy', 2: 'q', 4: 'q2', 6: 'long' },
  5: { 0: 'easy', 2: 'q', 3: 'easy', 4: 'q2', 6: 'long' },
  6: { 0: 'recovery', 2: 'q', 3: 'easy', 4: 'q2', 5: 'easy', 6: 'long' },
};

export function normaliseSettings(input = {}) {
  const s = { ...DEFAULTS, ...input };
  s.runsPerWeek = clamp(Math.round(Number(s.runsPerWeek) || DEFAULTS.runsPerWeek), 3, 6);
  s.currentWeeklyKm = clamp(Number(s.currentWeeklyKm) || DEFAULTS.currentWeeklyKm, 5, 150);
  s.currentLongRunKm = clamp(Number(s.currentLongRunKm) || DEFAULTS.currentLongRunKm, 4, 35);
  s.peakWeeklyKm = clamp(Number(s.peakWeeklyKm) || DEFAULTS.peakWeeklyKm, 25, 160);
  if (s.peakWeeklyKm < s.currentWeeklyKm) s.peakWeeklyKm = s.currentWeeklyKm;
  if (!parseTime(s.goalTime) || parseTime(s.goalTime) < 2 * 3600 || parseTime(s.goalTime) > 7 * 3600) s.goalTime = DEFAULTS.goalTime;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.startDate)) s.startDate = DEFAULTS.startDate;
  return s;
}

function phaseList(n) {
  const taper = 3, peak = n >= 12 ? 3 : 2;
  const rest = n - taper - peak;
  const base = Math.max(1, Math.round(rest * 0.4));
  const build = rest - base;
  return [
    ...Array(base).fill('base'),
    ...Array(build).fill('build'),
    ...Array(peak).fill('peak'),
    ...Array(taper).fill('taper'),
  ];
}

export const PHASE_LABELS = { base: 'Basis', build: 'Opbouw', peak: 'Piek', taper: 'Taper' };

// --- Progression rules (issue #16) ---
// Week 1 starts a small step (10 %, at least FIRST_STEP_MIN_KM) above currentWeeklyKm. After that
// a regular week may grow by 10 %, but at least STEP_MIN_KM: at a low base 10 % is only a few
// hundred metres, and with 2 km a week a runner starting at 8 km/week only reaches ~40 km and a
// 21 km long run by race day. 3 km a week lets the longest run reach ~28 km, the usual marathon
// minimum (28–32 km or 2,5–3 hours). Every 4th week (not in the taper) is a cutback (80 %).
export const STEP_PCT = 0.1;
export const STEP_MIN_KM = 3;
export const FIRST_STEP_MIN_KM = 2;
export const CUTBACK_FACTOR = 0.8;
export const MIN_RUN_KM = 2;   // shortest planned run
export const MIN_LONG_KM = 4;  // shortest long run
/** Highest planned volume allowed for the week after a regular week of `prev` km. */
export const maxNextWeekKm = (prev) => prev + Math.max(prev * STEP_PCT, STEP_MIN_KM);
// Taper, relative to the *planned* peak week and longest run (not to peakWeeklyKm).
export const TAPER = { 2: { vol: 0.75, long: 0.8 }, 1: { vol: 0.55, long: 0.55 } };

// --- Long run and intensity rules (coach review, 29/11) ---
// Share of the weekly volume the long run may take (+1 km), by runs per week: with fewer runs
// the long run is necessarily a bigger part of the week (with 3 runs up to 60 %, so it can reach
// ~28 km on a ~50 km week), but never half the week at 4+ runs.
export const LONG_SHARE = { 3: 0.6, 4: 0.45, 5: 0.4, 6: 0.35 };
// No long run longer than ~3 hours at the middle of the long-run pace range: beyond that the
// recovery cost rises sharply while the training effect hardly grows.
export const LONG_MAX_MINUTES = 180;
// A "big" long run (≥ 90 % of that cap) is never planned two regular weeks in a row; the week
// after one gets a medium long run (75 %), so the plan holds a few big runs instead of a streak.
export const BIG_LONG_FRACTION = 0.9;
export const MEDIUM_LONG_FACTOR = 0.75;
// Longest other (non-long) run in a medium-long week, so the week still adds up to its volume.
export const MAX_OTHER_RUN_KM = 14;

/** Riegel: equivalent time over `toKm` for a time `sec` over `fromKm`. */
export const riegel = (sec, fromKm, toKm) => sec * (toKm / fromKm) ** 1.06;

const floor05 = (x) => Math.floor(x * 2 + 1e-9) / 2;

/**
 * Quality session for the Wednesday slot. When the week has less room than the full session
 * (early weeks, low volume), a lighter version of the same kind is planned.
 */
function qualitySession(phase, q, km, nominal) {
  let [title, detail, , paceKey] = q;
  // Within 1,5 km of the full session the full session stays (its km are approximate anyway).
  if (km < 4 || km < nominal - 1.5) {
    if (km < 4 || title === 'Rustig + strides') {
      title = 'Rustig + strides';
      detail = 'Rustige loop met 4 × 100 m versnellingen op het einde';
      paceKey = 'easy';
    } else if (phase === 'base') {
      title = 'Korte fartlek';
      detail = `${clamp(Math.floor((km - 2) / 0.35), 4, 10)} × 1′ vlot / 1′ rustig, met 1 km in- en uitlopen`;
      paceKey = 'tempo';
    } else if (phase === 'taper') {
      title = 'Scherpte';
      detail = `${clamp(Math.floor(km - 3), 2, 4)} × 1 km op marathontempo, 2′ dribbel, met 1,5 km in- en uitlopen`;
      paceKey = 'marathon';
    } else if (paceKey === 'interval') {
      title = 'Korte intervallen';
      detail = `${clamp(Math.floor((km - 3) / 1.2), 2, 6)} × 800 m op 10K-tempo, 90″ dribbel, met 1,5 km in- en uitlopen`;
    } else {
      const min = clamp(5 * Math.floor((km - 3) / 0.19 / 5), 10, 40);
      title = 'Korte tempo';
      detail = min > 25
        ? `2 × ${min / 2}′ op drempeltempo, 3′ dribbel, met 1,5 km in- en uitlopen`
        : `${min}′ op drempeltempo, met 1,5 km in- en uitlopen`;
      paceKey = 'tempo';
    }
  }
  const type = title === 'Rustig + strides' || paceKey === 'easy' ? 'easy'
    : phase === 'base' ? 'fartlek'
    : paceKey === 'marathon' ? 'mp' : paceKey;
  return { title, detail, paceKey, type };
}

export function buildPlan(rawSettings) {
  const s = normaliseSettings(rawSettings);
  const start = mondayOf(s.startDate);
  const raceMonday = mondayOf(RACE.date);
  const n = clamp(Math.floor(daysBetween(start, raceMonday) / 7) + 1, 6, 40);
  const phases = phaseList(n);
  const paces = pacesFor(s.goalTime);
  const layout = LAYOUTS[s.runsPerWeek];
  const firstPeak = phases.indexOf('peak');
  // Every 4th week is a recovery week, in the peak phase too (never in the taper).
  const isCutback = (i) => phases[i] !== 'taper' && i % 4 === 3;

  // --- weekly volume and long-run targets ---
  const k = s.runsPerWeek - 1; // runs besides the long run
  const minWeek = MIN_LONG_KM + k * MIN_RUN_KM;
  // Long run: a share of the week (LONG_SHARE + 1 km), at most ~3 hours, and leave every other
  // run at least MIN_RUN_KM.
  const longTimeCapKm = floor05((LONG_MAX_MINUTES * 60) / ((paces.long.min + paces.long.max) / 2));
  const longCap = (vol) => Math.min(vol - k * MIN_RUN_KM, vol * LONG_SHARE[s.runsPerWeek] + 1, longTimeCapKm);
  const isBigLong = (km) => km >= BIG_LONG_FRACTION * longTimeCapKm;
  let lastWasBig = false;
  const volumes = [];
  const longs = [];
  let lastVol = s.currentWeeklyKm;
  let lastLong = s.currentLongRunKm;
  let peakVol = 0, peakLong = 0;

  for (let i = 0; i < n; i++) {
    const phase = phases[i];
    const weeksToRace = n - 1 - i;
    let vol, long;
    if (phase === 'taper') {
      if (weeksToRace === 0) {
        vol = 0; // race week: fixed sessions, see below
        long = RACE.distanceKm;
      } else {
        const t = TAPER[weeksToRace] || TAPER[2];
        vol = Math.max(minWeek, floor05(peakVol * t.vol));
        long = floor05(Math.min(peakLong * t.long, longCap(vol)));
      }
    } else if (isCutback(i)) {
      vol = Math.max(minWeek, floor05(lastVol * CUTBACK_FACTOR));
      long = floor05(Math.min(lastLong * 0.75, longCap(vol)));
      lastWasBig = false;
    } else {
      const ceiling = Math.max(s.peakWeeklyKm, lastVol);
      const step = i === 0 ? lastVol + Math.max(lastVol * STEP_PCT, FIRST_STEP_MIN_KM) : maxNextWeekKm(lastVol);
      vol = Math.max(minWeek, floor05(Math.min(step, ceiling)));
      long = i === 0 ? s.currentLongRunKm : Math.min(lastLong + 2, longTimeCapKm);
      long = Math.max(MIN_LONG_KM, floor05(Math.min(long, longCap(vol))));
      if (lastWasBig && isBigLong(long)) {
        // Medium long run after a big one; lastLong stays, so next week can go big again.
        // At least what the other runs cannot carry (each at most MAX_OTHER_RUN_KM), but still
        // below a big long run.
        const carry = floor05(vol - k * MAX_OTHER_RUN_KM);
        long = Math.max(MIN_LONG_KM, Math.min(Math.max(floor05(lastLong * MEDIUM_LONG_FACTOR), carry),
          Math.ceil(BIG_LONG_FRACTION * longTimeCapKm * 2) / 2 - 0.5));
        lastWasBig = false;
      } else {
        lastLong = long;
        lastWasBig = isBigLong(long);
      }
      lastVol = vol;
      peakVol = Math.max(peakVol, vol);
      peakLong = Math.max(peakLong, long);
    }
    volumes.push(vol);
    longs.push(long);
  }

  // --- test races: in the first recovery week of the build and of the peak phase ---
  // They replace the long run and show the time that matches the goal, so the goal (and with
  // it every training pace) can be adjusted to real fitness.
  const goalSec = parseTime(s.goalTime);
  const tests = new Map();
  for (const ph of ['build', 'peak']) {
    const i = phases.findIndex((p, j) => p === ph && isCutback(j));
    if (i < 1) continue;
    const longest = Math.max(...longs.slice(0, i));
    const [dist, title] = ph === 'build'
      ? (longest >= 12 ? [10, '10 km-test'] : [5, '5 km-test'])
      : (longest >= 20 ? [21.0975, 'Halve marathon (test)'] : [10, '10 km-test']);
    const pred = riegel(goalSec, RACE.distanceKm, dist);
    tests.set(i, { dist, title, km: round05(dist + 3), pred });
  }

  // --- days ---
  const weeks = [];
  const qCount = { base: 0, build: 0, peak: 0, taper: 0 };
  for (let i = 0; i < n; i++) {
    const phase = phases[i];
    const weekStart = addDays(start, i * 7);
    const weeksToRace = n - 1 - i;
    const cutback = isCutback(i);
    const days = [];
    const make = (dow, type, km, title, detail, paceKey) => ({
      date: addDays(weekStart, dow),
      dow,
      type,
      km: type === 'race' ? km : km ? round05(km) : 0,
      title: title || TYPE_LABELS[type],
      detail: detail || '',
      pace: paceKey && paces[paceKey] ? paces[paceKey].label : '',
    });
    const spinning = (raceWeek) => make(SPINNING_DOW, 'cross', 0, SPINNING_TITLE,
      raceWeek ? 'Vaste spinningles, telt niet als loopje. Raceweek: hou het rustig.'
        : 'Vaste spinningles, telt niet als loopje. Hou ze rustig tot matig: woensdag volgt een kwaliteitstraining.');

    if (weeksToRace === 0) {
      // Race week (small plans: keep the extra runs well under the planned peak)
      const mpRace = Math.min(6, Math.max(3, floor05(peakVol * 0.15)));
      const easyRace = Math.min(5, Math.max(MIN_RUN_KM, floor05(peakVol * 0.12)));
      const mpDetail = mpRace >= 6 ? '1,5 km inlopen, 3 km op marathontempo, 1,5 km uitlopen'
        : `1 km inlopen, ${mpRace - 2} km op marathontempo, 1 km uitlopen`;
      for (let d = 0; d < 7; d++) {
        if (d === SPINNING_DOW) days.push(spinning(true));
        else if (d === 0 && s.runsPerWeek >= 5) days.push(make(d, 'easy', easyRace, null, 'Heel rustig, korte benen', 'easy'));
        else if (d === 2) days.push(make(d, 'mp', mpRace, 'Kort marathontempo', mpDetail, 'marathon'));
        else if (d === 4) days.push(make(d, 'easy', easyRace, 'Rustig + strides', 'Rustige loop met 4 × 100 m versnellingen', 'easy'));
        else if (d === 5 && s.runsPerWeek >= 4) days.push(make(d, 'recovery', 3, 'Shake-out', '20′ heel rustig, startnummer ophalen', 'recovery'));
        else if (d === 6) days.push(make(d, 'race', RACE.distanceKm, RACE.name, `Doel: ${s.goalTime} — start op ${paces.marathon.label}, niet sneller`, 'marathon'));
        else days.push(make(d, 'rest', 0, null, 'Rust, slaap en koolhydraten'));
      }
    } else {
      const qList = QUALITY[phase];
      const q = qList[qCount[phase] % qList.length];
      qCount[phase]++;
      const vol = volumes[i];
      const test = tests.get(i);
      const longKm = test ? test.km : longs[i];
      const slots = Object.entries(layout).map(([d, kind]) => [Number(d), kind]).filter(([d]) => d !== SPINNING_DOW);
      // Quality run: the full session when the week has room for it, otherwise a lighter one.
      // It takes a bit more than an equal share of what is left after the long run.
      const nominalQ = cutback ? floor05(q[2] * 0.8) : q[2];
      const rest = vol - longKm;
      const qKm = Math.max(MIN_RUN_KM, floor05(Math.min(nominalQ, Math.max(MIN_RUN_KM, (rest * 1.25) / k), rest - (k - 1) * MIN_RUN_KM)));
      const qs = qualitySession(phase, q, qKm, nominalQ);
      // q2: marathon-pace run in build/peak, otherwise easy
      let mpKm = phase === 'build' ? clamp(6 + Math.floor(i / 2), 6, 10) : phase === 'peak' ? 10 : phase === 'taper' ? 8 : 0;
      // Keep the marathon-pace run inside this week's volume budget (easy runs keep at least 8 km,
      // so the week does not hang on one short easy run and three big ones)
      const plainEasy = slots.filter(([, kd]) => kd === 'easy' || kd === 'recovery').length;
      if (mpKm && slots.some(([, kd]) => kd === 'q2')) {
        const budget = vol - qKm - longKm - plainEasy * 8 - 4;
        mpKm = budget >= 4 ? Math.min(mpKm, Math.floor(budget)) : 0;
      }
      // At most two hard sessions a week: no separate marathon-pace run when the long run
      // already ends at marathon pace (or is a test race).
      const longMp = test ? 0
        : phase === 'peak' && i - firstPeak === 1 ? 0.35
        : phase === 'build' && !cutback && i % 2 === 0 && longKm >= 20 ? 0.25 : 0;
      const hasMp = mpKm && !cutback && !longMp && !test;
      const fixed = qKm + longKm + (hasMp && slots.some(([, kd]) => kd === 'q2') ? mpKm + 4 : 0);
      const easySlots = slots.filter(([, kd]) => kd === 'easy' || kd === 'recovery' || (kd === 'q2' && !hasMp));
      // Spread what is left over the easy runs in 0,5 km steps so the week adds up to its volume.
      const remaining = Math.max(0, vol - fixed);
      const easyBase = floor05(remaining / Math.max(1, easySlots.length));
      let extraHalves = Math.round((remaining - easyBase * easySlots.length) * 2);
      const easyKm = new Map(easySlots.map(([d]) => {
        const km = easyBase + (extraHalves-- > 0 ? 0.5 : 0);
        return [d, clamp(km, MIN_RUN_KM, 16)];
      }));

      for (let d = 0; d < 7; d++) {
        if (d === SPINNING_DOW) { days.push(spinning(false)); continue; }
        const kind = layout[d];
        if (!kind) {
          // Strength twice a week: Thursday, and Monday when it is free (3 runs a week);
          // with more runs the second session follows the Monday run.
          if (d === 3 || (d === 0 && s.runsPerWeek === 3)) {
            days.push(make(d, 'strength', 0, d === 3 ? 'Kracht 25′' : 'Kracht/core 20′',
              phase === 'taper' ? 'Lichte versie: halve sets, niets nieuws meer' : STRENGTH_DETAIL));
          } else {
            days.push(make(d, 'rest', 0, null, d === 5 ? 'Rust voor de lange duurloop' : 'Rust of rustig fietsen / mobiliteit'));
          }
          continue;
        }
        if (kind === 'q') {
          days.push(make(d, qs.type, qKm, qs.title, qs.detail, qs.paceKey));
        } else if (kind === 'long') {
          if (test) {
            const day = make(d, 'test', longKm, test.title,
              `Testwedstrijd of tijdrit van ${test.dist === 21.0975 ? '21,1' : test.dist} km, voluit, met 1,5 km in- en uitlopen. `
              + `Bij je doel ${s.goalTime} hoort ongeveer ${fmtDuration(test.pred)}. Sneller of trager? Pas je doeltijd aan in de instellingen: alle tempo's schuiven mee.`);
            day.pace = `${fmtPace(test.pred / test.dist)} /km`;
            days.push(day);
            continue;
          }
          let detail = 'Gelijkmatig en ontspannen; oefen je voeding (gel/drank) onderweg';
          let title = 'Lange duurloop';
          if (longMp) {
            title = 'Lange duurloop met MP';
            detail = `Laatste ${Math.round(longKm * longMp)} km op marathontempo (${paces.marathon.label})`;
          } else if (cutback) {
            detail = 'Herstelweek: korter en rustig';
          } else if (i < 4) {
            detail = 'Rustig en ontspannen, op praattempo';
          }
          days.push(make(d, 'long', longKm, title, detail, 'long'));
        } else if (kind === 'q2' && hasMp) {
          days.push(make(d, 'mp', mpKm + 4, 'Marathontempo', `2 km inlopen, ${mpKm} km op marathontempo, 2 km uitlopen`, 'marathon'));
        } else if (kind === 'recovery') {
          days.push(make(d, 'recovery', Math.min(easyKm.get(d), 8), null, 'Heel rustig, op gevoel', 'recovery'));
        } else {
          const strengthAfter = d === 0 && s.runsPerWeek >= 4 && phase !== 'taper' ? '; daarna 15′ kracht/core' : '';
          days.push(make(d, 'easy', easyKm.get(d), null, `Comfortabel tempo, je kunt nog praten${strengthAfter}`, 'easy'));
        }
      }
    }
    weeks.push({
      index: i + 1,
      phase,
      phaseLabel: PHASE_LABELS[phase],
      cutback,
      start: weekStart,
      end: addDays(weekStart, 6),
      plannedKm: round05(days.reduce((a, d) => a + d.km, 0)),
      days,
    });
  }
  return { settings: s, race: RACE, paces, weeks };
}

/**
 * Compare the plan with actual runs.
 * runs: [{ id, date: 'YYYY-MM-DD', km, ... }]
 * Returns per-day status and per-week totals.
 */
export function matchRuns(plan, runs, today) {
  const byDate = new Map();
  for (const r of runs) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  let pastPlanned = 0, pastDone = 0;
  const weeks = plan.weeks.map((w) => {
    let actualKm = 0;
    const days = w.days.map((d) => {
      const actual = byDate.get(d.date) || [];
      const km = actual.reduce((a, r) => a + r.km, 0);
      actualKm += km;
      let status;
      const run = isRun(d);
      if (d.date > today) status = run ? 'planned' : 'rest';
      else if (!run) status = km > 0 ? 'extra' : 'rest';
      else if (d.date === today && km === 0) status = 'today';
      else if (km >= d.km * 0.7) status = 'done';
      else if (km > 0) status = 'partial';
      else status = 'missed';
      if (run && d.date <= today && !(d.date === today && km === 0)) {
        pastPlanned++;
        if (status === 'done') pastDone++;
      }
      return { ...d, actual, actualKm: km, status };
    });
    return { ...w, days, actualKm };
  });
  return { weeks, compliance: pastPlanned ? pastDone / pastPlanned : null };
}
