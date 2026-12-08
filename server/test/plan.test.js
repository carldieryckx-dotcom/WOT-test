import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, matchRuns, isRun, LAYOUTS, SPINNING_DOW, SPINNING_TITLE, weekday, maxNextWeekKm, RACE, LONG_SHARE, LONG_MAX_MINUTES, riegel } from '../../marathon/plan.js';

// Live settings (issue #14): runsPerWeek 3, rest unchanged.
const LIVE = { startDate: '2026-11-30', goalTime: '3:59:00', runsPerWeek: 3, currentWeeklyKm: 8, currentLongRunKm: 7, peakWeeklyKm: 60 };
const TUESDAY = 1;

for (const runsPerWeek of [3, 4, 5, 6]) {
  test(`${runsPerWeek} loopjes: nooit een loop op dinsdag, ook niet in de raceweek`, () => {
    const plan = buildPlan({ ...LIVE, runsPerWeek });
    for (const w of plan.weeks) {
      assert.equal(w.days.length, 7);
      const tue = w.days[TUESDAY];
      assert.equal(weekday(tue.date), TUESDAY, `${tue.date} is een dinsdag`);
      assert.equal(isRun(tue), false, `week ${w.index}: ${tue.title} op dinsdag`);
      assert.equal(tue.km, 0);
      assert.equal(tue.type, 'cross');
      assert.equal(tue.title, SPINNING_TITLE);
      for (const d of w.days) if (isRun(d)) assert.notEqual(weekday(d.date), TUESDAY);
    }
  });

  test(`${runsPerWeek} loopjes: hoogstens ${runsPerWeek} loopjes per week`, () => {
    const plan = buildPlan({ ...LIVE, runsPerWeek });
    for (const w of plan.weeks) {
      const runs = w.days.filter(isRun).length;
      assert.ok(runs <= runsPerWeek, `week ${w.index} heeft ${runs} loopjes`);
    }
    // Regular weeks use exactly runsPerWeek runs.
    assert.equal(plan.weeks[0].days.filter(isRun).length, runsPerWeek);
  });
}

test('layouts laten dinsdag vrij', () => {
  assert.equal(SPINNING_DOW, TUESDAY);
  for (const [n, layout] of Object.entries(LAYOUTS)) {
    assert.equal(layout[TUESDAY], undefined, `layout ${n} plant iets op dinsdag`);
    assert.equal(Object.keys(layout).length, Number(n));
  }
});

test('3 loopjes: woensdag kwaliteit, vrijdag rustig, zondag lang', () => {
  const plan = buildPlan(LIVE);
  const w = plan.weeks[0];
  assert.deepEqual(w.days.filter(isRun).map((d) => d.dow), [2, 4, 6]);
  assert.equal(w.days[6].type, 'long');
  assert.equal(w.days[4].type, 'easy');
});

test('raceweek: kort marathontempo op woensdag, wedstrijd op zondag', () => {
  const plan = buildPlan(LIVE);
  const race = plan.weeks.at(-1);
  assert.equal(race.days[6].type, 'race');
  assert.equal(race.days[6].date, '2027-04-25');
  const mp = race.days.find((d) => d.title === 'Kort marathontempo');
  assert.equal(weekday(mp.date), 2);
  assert.equal(race.days.filter(isRun).length, 3);
});

test('spinning telt niet mee als loopje of in het weekvolume', () => {
  const plan = buildPlan(LIVE);
  const w = plan.weeks[0];
  assert.equal(w.plannedKm, w.days.filter(isRun).reduce((a, d) => a + d.km, 0));
  const tue = w.days[TUESDAY].date;
  const m = matchRuns(plan, [], tue);
  const day = m.weeks[0].days[TUESDAY];
  assert.equal(day.status, 'rest');
  assert.equal(m.compliance, null, 'dinsdag telt niet in de naleving');
});

// --- Issue #16: geleidelijke start en correcte taper ---

/** Weekvolume zonder de wedstrijd zelf. */
const trainingKm = (w) => w.days.filter((d) => isRun(d) && d.type !== 'race').reduce((a, d) => a + d.km, 0);
const longOf = (w) => w.days.find((d) => d.type === 'long')?.km ?? 0;
// Piekweek = de laatste week met het hoogste volume (bij een plateau telt de laatste plateauweek).
const peakIndex = (weeks) => weeks.reduce((best, w, i) => (trainingKm(w) >= trainingKm(weeks[best]) ? i : best), 0);

const SCENARIOS = [
  ['live', LIVE],
  ['4 loopjes, 25 km', { ...LIVE, runsPerWeek: 4, currentWeeklyKm: 25, currentLongRunKm: 12 }],
  ['3 loopjes, 15 km, piek 40', { ...LIVE, currentWeeklyKm: 15, currentLongRunKm: 10, peakWeeklyKm: 40 }],
  ['5 loopjes, 30 km', { ...LIVE, runsPerWeek: 5, currentWeeklyKm: 30, currentLongRunKm: 14 }],
];

for (const [name, settings] of SCENARIOS) {
  test(`${name}: geen week na de piek is hoger dan de piek (raceweek zonder wedstrijd)`, () => {
    const { weeks } = buildPlan(settings);
    const p = peakIndex(weeks);
    assert.ok(p < weeks.length - 3, `piek in week ${p + 1} valt niet voor de taper`);
    const peak = trainingKm(weeks[p]);
    for (const w of weeks.slice(p + 1)) {
      assert.ok(trainingKm(w) < peak, `week ${w.index}: ${trainingKm(w)} km ≥ piek ${peak} km`);
    }
  });

  test(`${name}: de laatste 3 weken dalen duidelijk`, () => {
    const { weeks } = buildPlan(settings);
    const peak = trainingKm(weeks[peakIndex(weeks)]);
    const last3 = weeks.slice(-3).map(trainingKm);
    assert.ok(last3[0] <= peak * 0.8, `3 weken voor de wedstrijd: ${last3[0]} km van piek ${peak}`);
    assert.ok(last3[1] <= peak * 0.6, `2 weken voor de wedstrijd: ${last3[1]} km van piek ${peak}`);
    assert.ok(last3[2] <= peak * 0.4, `raceweek zonder wedstrijd: ${last3[2]} km van piek ${peak}`);
    assert.ok(last3[0] > last3[1] && last3[1] > last3[2], `taper daalt niet: ${last3.join(', ')}`);
  });

  test(`${name}: de lange loop in de taper springt niet boven wat al gelopen is`, () => {
    const { weeks } = buildPlan(settings);
    const taper = weeks.slice(-3, -1);
    const longestBefore = Math.max(...weeks.slice(0, -3).map(longOf));
    let prev = longestBefore;
    for (const w of taper) {
      const l = longOf(w);
      assert.ok(l < longestBefore, `week ${w.index}: lange loop ${l} km ≥ langste ${longestBefore} km`);
      assert.ok(l <= prev, `week ${w.index}: lange loop ${l} km stijgt`);
      prev = l;
    }
  });

  test(`${name}: stijging per week binnen 10 % (minstens 2 km), herstelweken uitgezonderd`, () => {
    const { weeks, settings: s } = buildPlan(settings);
    let ref = s.currentWeeklyKm;
    for (const w of weeks) {
      if (w.phase === 'taper') break;
      if (w.cutback) {
        assert.ok(w.plannedKm < ref, `herstelweek ${w.index} is geen terugval`);
        continue;
      }
      assert.ok(w.plannedKm <= maxNextWeekKm(ref) + 0.01, `week ${w.index}: ${w.plannedKm} km na ${ref} km`);
      ref = w.plannedKm;
    }
  });

  test(`${name}: de lange loop staat altijd op zondag`, () => {
    for (const w of buildPlan(settings).weeks) {
      const sunday = w.days[6];
      assert.equal(weekday(sunday.date), 6);
      assert.ok(['long', 'race', 'test'].includes(sunday.type), `week ${w.index}: ${sunday.type} op zondag`);
      assert.equal(w.days.filter((d) => ['long', 'race', 'test'].includes(d.type)).length, 1);
    }
  });
}

test('live: week 1 ligt dicht bij 8 km per week en een lange loop van 7 km', () => {
  const [w1] = buildPlan(LIVE).weeks;
  assert.ok(w1.plannedKm >= LIVE.currentWeeklyKm, `week 1: ${w1.plannedKm} km`);
  assert.ok(w1.plannedKm <= maxNextWeekKm(LIVE.currentWeeklyKm), `week 1: ${w1.plannedKm} km`);
  assert.ok(w1.plannedKm <= 10, `week 1: ${w1.plannedKm} km`);
  const long = longOf(w1);
  assert.ok(long <= LIVE.currentLongRunKm && long >= LIVE.currentLongRunKm - 1.5, `lange loop week 1: ${long} km`);
  assert.equal(w1.days.filter(isRun).length, 3);
});

test('week 1 volgt de instellingen, ook bij een hoger startniveau', () => {
  const [w1] = buildPlan({ ...LIVE, currentWeeklyKm: 20, currentLongRunKm: 9 }).weeks;
  assert.ok(w1.plannedKm >= 20 && w1.plannedKm <= maxNextWeekKm(20), `week 1: ${w1.plannedKm} km`);
  assert.equal(longOf(w1), 9);
});

test('live: geplande weekvolumes tellen exact op tot de som van de sessies', () => {
  for (const w of buildPlan(LIVE).weeks.slice(0, -1)) {
    assert.equal(w.plannedKm, w.days.reduce((a, d) => a + d.km, 0));
    for (const d of w.days.filter(isRun)) assert.ok(d.km >= 2, `week ${w.index}: loopje van ${d.km} km`);
  }
});

test('live: taper gaat uit van het geplande piekvolume, niet van peakWeeklyKm', () => {
  const { weeks } = buildPlan(LIVE);
  const peak = trainingKm(weeks[peakIndex(weeks)]);
  assert.ok(peak < LIVE.peakWeeklyKm, 'live settings halen 60 km niet');
  assert.equal(trainingKm(weeks.at(-3)), Math.floor(peak * 0.75 * 2) / 2);
});

test('raceweek: wedstrijd blijft intact', () => {
  const race = buildPlan(LIVE).weeks.at(-1).days[6];
  assert.equal(race.date, RACE.date);
  assert.equal(race.km, 42.195);
  assert.equal(race.title, 'Skylux Marathon Kortrijk');
});

// --- Coachreview 29/11: lange loop, intensiteit, herstel in de piek, testwedstrijden, kracht ---

const HARD = new Set(['fartlek', 'tempo', 'interval', 'mp', 'test']);
const isHard = (d) => HARD.has(d.type) || d.title === 'Lange duurloop met MP';

for (const [name, settings] of SCENARIOS) {
  test(`${name}: hoogstens twee harde trainingen per week (raceweek uitgezonderd)`, () => {
    for (const w of buildPlan(settings).weeks.slice(0, -1)) {
      const hard = w.days.filter(isHard);
      assert.ok(hard.length <= 2, `week ${w.index}: ${hard.map((d) => d.title).join(', ')}`);
    }
  });

  test(`${name}: lange loop binnen het aandeel van de week en hoogstens ~3 uur`, () => {
    const { weeks, paces, settings: s } = buildPlan(settings);
    const capKm = (LONG_MAX_MINUTES * 60) / ((paces.long.min + paces.long.max) / 2);
    for (const w of weeks.slice(0, -1)) {
      const long = longOf(w);
      if (!long) continue;
      assert.ok(long <= capKm + 0.01, `week ${w.index}: ${long} km > ${capKm.toFixed(1)} km`);
      if (w.index > 1) assert.ok(long <= w.plannedKm * LONG_SHARE[s.runsPerWeek] + 1 + 0.01, `week ${w.index}: ${long} van ${w.plannedKm} km`);
    }
  });

  test(`${name}: elke 4e week is een herstelweek, ook in de piek`, () => {
    for (const w of buildPlan(settings).weeks) {
      if (w.phase === 'taper') assert.equal(w.cutback, false);
      else assert.equal(w.cutback, w.index % 4 === 0, `week ${w.index}`);
    }
  });

  test(`${name}: twee testwedstrijden in herstelweken, met de tijd die bij het doel hoort`, () => {
    const { weeks } = buildPlan(settings);
    const tests = weeks.flatMap((w) => w.days.filter((d) => d.type === 'test').map((d) => ({ w, d })));
    assert.equal(tests.length, 2);
    for (const { w, d } of tests) {
      assert.ok(w.cutback, `test in week ${w.index} is geen herstelweek`);
      assert.equal(d.dow, 6);
      assert.ok(isRun(d));
      assert.match(d.detail, /hoort ongeveer \d/);
    }
    assert.equal(tests[0].w.phase, 'build');
    assert.equal(tests[1].w.phase, 'peak');
  });
}

test('4 loopjes: geen twee weken na elkaar een grote lange loop', () => {
  const { weeks, paces } = buildPlan(SCENARIOS[1][1]);
  const big = (LONG_MAX_MINUTES * 60) / ((paces.long.min + paces.long.max) / 2) * 0.9;
  const regular = weeks.filter((w) => !w.cutback && w.phase !== 'taper');
  for (let j = 1; j < regular.length; j++) {
    if (regular[j].index !== regular[j - 1].index + 1) continue; // a recovery week sits in between
    const a = longOf(regular[j - 1]), b = longOf(regular[j]);
    assert.ok(!(a >= big && b >= big), `weken ${regular[j - 1].index} en ${regular[j].index}: ${a} en ${b} km`);
  }
  assert.ok(Math.max(...weeks.slice(0, -1).map(longOf)) >= 26, 'er blijven lange lopen van 26 km of meer');
});

test('riegel: 3:59 op de marathon komt overeen met ongeveer 52′ op 10 km', () => {
  const t = riegel(3 * 3600 + 59 * 60, RACE.distanceKm, 10);
  assert.ok(t > 51 * 60 && t < 53 * 60, `${t} s`);
});

test('live: twee krachtsessies per week die niet als loopje tellen', () => {
  for (const w of buildPlan(LIVE).weeks.slice(0, -1)) {
    const strength = w.days.filter((d) => d.type === 'strength');
    assert.equal(strength.length, 2, `week ${w.index}`);
    for (const d of strength) {
      assert.equal(isRun(d), false);
      assert.equal(d.km, 0);
    }
  }
});

test('live: langste loop haalt 28 km (≈ 3 uur), 3 tot 5 weken voor de race', () => {
  const { weeks } = buildPlan(LIVE);
  const longs = weeks.slice(0, -1).map(longOf);
  const max = Math.max(...longs);
  assert.ok(max >= 28, `langste loop ${max} km`);
  const weeksBefore = weeks.length - 1 - longs.lastIndexOf(max);
  assert.ok(weeksBefore >= 3 && weeksBefore <= 5, `langste loop ${weeksBefore} weken voor de race`);
});

test('live: week 1 stijgt hoogstens 2 km, daarna mag het 3 km per week', () => {
  const { weeks } = buildPlan(LIVE);
  assert.ok(weeks[0].plannedKm <= LIVE.currentWeeklyKm + 2);
  assert.ok(weeks[1].plannedKm - weeks[0].plannedKm <= 3);
});
