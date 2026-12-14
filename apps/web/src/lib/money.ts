import Decimal from 'decimal.js';

export type Grouping = 'international' | 'lakh';

export interface MoneyFormat {
  /** 'lakh' groups as 12,34,56,789.00 (Bangladesh/India); 'international' as 123,456,789.00. */
  grouping?: Grouping;
  decimals?: number;
  /** Show negatives as (1,234.00), the accounting convention. Default true. */
  parentheses?: boolean;
  /** Optional currency symbol/code prefix, e.g. '৳' or 'BDT '. */
  symbol?: string;
  /** Render zero as a dash, common in financial statements. */
  zeroAsDash?: boolean;
}

/** Parse API money (strings from NUMERIC columns) safely; never use parseFloat for money. */
export const toDecimal = (v: Decimal.Value | null | undefined): Decimal => new Decimal(v ?? 0);

function group(intPart: string, grouping: Grouping): string {
  if (grouping === 'international' || intPart.length <= 3) {
    return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

export function formatMoney(value: Decimal.Value | null | undefined, opts: MoneyFormat = {}): string {
  const { grouping = 'international', decimals = 2, parentheses = true, symbol = '', zeroAsDash = false } = opts;
  const d = toDecimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
  if (zeroAsDash && d.isZero()) return '–';
  const [intPart = '0', frac] = d.abs().toFixed(decimals).split('.');
  const body = symbol + group(intPart, grouping) + (frac ? `.${frac}` : '');
  if (!d.isNegative() || d.isZero()) return body;
  return parentheses ? `(${body})` : `-${body}`;
}

/** Sum money values exactly. */
export const sumMoney = (values: Decimal.Value[]): Decimal => values.reduce<Decimal>((a, v) => a.plus(toDecimal(v)), new Decimal(0));
