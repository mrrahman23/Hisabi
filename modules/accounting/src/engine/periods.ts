import type { PeriodSpec } from '@erp/accounting-contracts';

/** Date arithmetic on YYYY-MM-DD strings (no time zones involved). */
const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const parts = (d: string) => d.split('-').map(Number) as [number, number, number];
const addMonths = (y: number, m: number, n: number): [number, number] => {
  const idx = y * 12 + (m - 1) + n;
  return [Math.floor(idx / 12), (idx % 12) + 1];
};
const monthEnd = (y: number, m: number) => ymd(y, m, daysInMonth(y, m));

/** Calendar year in which the fiscal year containing `date` starts. */
export function fiscalYearStart(date: string, startMonth: number): number {
  const [y, m] = parts(date);
  return m >= startMonth ? y : y - 1;
}

export function fiscalYearLabel(startYear: number, startMonth: number): string {
  return startMonth === 1 ? String(startYear) : `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

export function fiscalYearRange(startYear: number, startMonth: number): { from: string; to: string } {
  const [ey, em] = addMonths(startYear, startMonth, 11);
  return { from: ymd(startYear, startMonth, 1), to: monthEnd(ey, em) };
}

/** The 12 monthly periods of a fiscal year. */
export function fiscalMonths(startYear: number, startMonth: number) {
  return Array.from({ length: 12 }, (_, i) => {
    const [y, m] = addMonths(startYear, startMonth, i);
    const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en', { month: 'short', timeZone: 'UTC' }) + ` ${y}`;
    return { name, from: ymd(y, m, 1), to: monthEnd(y, m) };
  });
}

/** Resolve a period preset relative to `asOf`. `from` is null for "everything up to". */
export function resolvePeriod(spec: PeriodSpec, asOf: string, startMonth: number): { from: string | null; to: string } {
  const [y, m] = parts(asOf);
  const fy = fiscalYearStart(asOf, startMonth);
  const fiscalMonthIdx = (y * 12 + m - 1) - (fy * 12 + startMonth - 1); // 0..11
  const qStartIdx = Math.floor(fiscalMonthIdx / 3) * 3;
  switch (spec.preset) {
    case 'this_month': return { from: ymd(y, m, 1), to: monthEnd(y, m) };
    case 'last_month': { const [ly, lm] = addMonths(y, m, -1); return { from: ymd(ly, lm, 1), to: monthEnd(ly, lm) }; }
    case 'this_quarter': {
      const [qy, qm] = addMonths(fy, startMonth, qStartIdx);
      const [ey, em] = addMonths(qy, qm, 2);
      return { from: ymd(qy, qm, 1), to: monthEnd(ey, em) };
    }
    case 'last_quarter': {
      const [qy, qm] = addMonths(fy, startMonth, qStartIdx - 3);
      const [ey, em] = addMonths(qy, qm, 2);
      return { from: ymd(qy, qm, 1), to: monthEnd(ey, em) };
    }
    case 'fy_to_date': return { from: fiscalYearRange(fy, startMonth).from, to: asOf };
    case 'last_fy_to_date': {
      const [ly] = addMonths(y, m, -12);
      const d = Math.min(parts(asOf)[2], daysInMonth(ly, m));
      return { from: fiscalYearRange(fy - 1, startMonth).from, to: ymd(ly, m, d) };
    }
    case 'this_fy': return fiscalYearRange(fy, startMonth);
    case 'last_fy': return fiscalYearRange(fy - 1, startMonth);
    case 'all_to_date': return { from: null, to: asOf };
    case 'custom': {
      if (!spec.to) throw new Error('Custom period needs "to"');
      return { from: spec.from ?? null, to: spec.to };
    }
  }
}

/** Split a range into calendar months (for monthly columns). */
export function monthsBetween(from: string, to: string): { from: string; to: string; label: string }[] {
  const out: { from: string; to: string; label: string }[] = [];
  let [y, m] = parts(from);
  const [ty, tm] = parts(to);
  while (y * 12 + m <= ty * 12 + tm && out.length < 36) {
    const start = out.length === 0 ? from : ymd(y, m, 1);
    const end = y === ty && m === tm ? to : monthEnd(y, m);
    const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    out.push({ from: start, to: end, label });
    [y, m] = addMonths(y, m, 1);
  }
  return out;
}

export function localToday(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
