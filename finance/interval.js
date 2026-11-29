// Abonnementsinterval -> factor naar maandbedrag. Zuiver, zonder DOM: ook bruikbaar in Node-tests.
// Lange vormen (FINANCE.md) plus korte en Engelse aliassen, hoofdletterongevoelig.

const W = 52 / 12, BW = 26 / 12, M = 1, BM = 1 / 2, Q = 1 / 3, H = 1 / 6, Y = 1 / 12;

export const PER_MONTH = Object.freeze({
  // lange vormen
  wekelijks: W, tweewekelijks: BW, maandelijks: M, tweemaandelijks: BM,
  driemaandelijks: Q, kwartaal: Q, trimestrieel: Q, halfjaarlijks: H, jaarlijks: Y,
  // korte Nederlandse vormen
  week: W, tweeweken: BW, '2-wekelijks': BW, maand: M, tweemaanden: BM, '2-maandelijks': BM,
  trimester: Q, halfjaar: H, jaar: Y,
  // Engels
  weekly: W, biweekly: BW, fortnightly: BW, monthly: M, month: M,
  quarterly: Q, quarter: Q, semiannual: H, semiannually: H, 'semi-annual': H, 'semi-annually': H,
  halfyearly: H, 'half-yearly': H, yearly: Y, year: Y, annual: Y, annually: Y,
});

// Factor naar maandbedrag, of null bij een onbekend/ontbrekend interval.
export function monthlyFactor(interval) {
  const f = PER_MONTH[String(interval ?? '').trim().toLowerCase()];
  return typeof f === 'number' ? f : null;
}

// Maandequivalent van een bedrag (altijd positief), of null bij een onbekend interval.
export function monthlyAmount(amount, interval) {
  const f = monthlyFactor(interval);
  if (f == null) return null;
  const n = Number(amount);
  return (Number.isFinite(n) ? Math.abs(n) : 0) * f;
}
