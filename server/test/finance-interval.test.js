// Interval-aliassen voor het abonnemententotaal op /finance (finance/interval.js).
// Alleen verzonnen testdata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthlyFactor, monthlyAmount } from '../../finance/interval.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test('korte vormen maand en jaar geven een maandequivalent', () => {
  close(monthlyAmount(10, 'maand'), 10);
  close(monthlyAmount(120, 'jaar'), 10);
  close(monthlyAmount(-120, 'Jaar'), 10); // afschrijvingen zijn negatief; hoofdletterongevoelig
  close(monthlyAmount(10, ' MAAND '), 10);
});

test('Engelse varianten', () => {
  close(monthlyAmount(10, 'monthly'), 10);
  close(monthlyAmount(120, 'yearly'), 10);
  close(monthlyAmount(120, 'annual'), 10);
  close(monthlyAmount(120, 'Annually'), 10);
  close(monthlyAmount(120, 'year'), 10);
  close(monthlyAmount(30, 'quarterly'), 10);
  close(monthlyAmount(12, 'weekly'), 52);
  close(monthlyAmount(12, 'week'), 52);
  close(monthlyAmount(12, 'biweekly'), 26);
  close(monthlyAmount(60, 'semiannual'), 10);
  close(monthlyAmount(60, 'halfjaar'), 10);
});

test('aliassen hebben dezelfde factor als de lange vorm', () => {
  const pairs = [
    ['maand', 'maandelijks'], ['monthly', 'maandelijks'],
    ['jaar', 'jaarlijks'], ['year', 'jaarlijks'], ['yearly', 'jaarlijks'], ['annual', 'jaarlijks'], ['annually', 'jaarlijks'],
    ['week', 'wekelijks'], ['weekly', 'wekelijks'], ['biweekly', 'tweewekelijks'],
    ['quarterly', 'kwartaal'], ['halfjaar', 'halfjaarlijks'], ['semiannual', 'halfjaarlijks'],
  ];
  for (const [alias, long] of pairs) assert.equal(monthlyFactor(alias), monthlyFactor(long), alias);
});

test('bestaande lange vormen blijven werken', () => {
  for (const k of ['wekelijks', 'tweewekelijks', 'maandelijks', 'tweemaandelijks', 'driemaandelijks', 'kwartaal', 'trimestrieel', 'halfjaarlijks', 'jaarlijks']) {
    assert.ok(monthlyFactor(k) > 0, k);
  }
  close(monthlyAmount(30, 'driemaandelijks'), 10);
  close(monthlyAmount(120, 'jaarlijks'), 10);
});

test('onbekende of ontbrekende intervallen blijven null en vallen buiten het totaal', () => {
  for (const v of ['onbekend', '', undefined, null, 'constructor', 'toString', '__proto__', 42]) {
    assert.equal(monthlyFactor(v), null, String(v));
    assert.equal(monthlyAmount(10, v), null, String(v));
  }
  const subs = [
    { amount: -10, interval: 'maand' },
    { amount: -120, interval: 'jaar' },
    { amount: -5, interval: 'monthly' },
    { amount: -99, interval: 'onbekend' },
  ];
  const monthly = subs.map((s) => monthlyAmount(s.amount, s.interval));
  close(monthly.reduce((s, m) => s + (m ?? 0), 0), 25);
  assert.equal(monthly.filter((m) => m == null).length, 1);
});
