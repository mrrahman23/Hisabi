import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import type { ReportResult } from '../api';
import { cn } from '@/lib/utils';
import { toDecimal } from '@/lib/money';
import { type DrillPeriod, drillUrl } from '../drill';
import { fmtDate, money } from '../shared';

// solid mixes of muted over card: translucent fills look different on the sticky column
const TINT_50 = 'bg-[color-mix(in_oklab,var(--muted)_50%,var(--card))]';
const TINT_40 = 'bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]';
const TINT_20 = 'bg-[color-mix(in_oklab,var(--muted)_20%,var(--card))]';

const cell = (v: string | null | undefined, format: 'amount' | 'percent') => {
  if (v === null || v === undefined) return '';
  // the engine already returns percentages (100.00 = 100%)
  if (format === 'percent') return `${toDecimal(v).toFixed(1)}%`;
  return money(v, { zeroAsDash: true });
};

/**
 * Renders any report-engine result: built-in statements, saved reports and the builder preview.
 * With `drill`, row labels and amounts link to what is behind them: a report row to its group
 * ledger view (or another report), an account to its ledger, using the clicked column's dates.
 */
export function ReportTable({ result, drill = true }: { result: ReportResult; drill?: boolean }) {
  // period columns carry dates; calculated columns (e.g. "Change") do not
  const periodCols = result.columns.filter((c) => c.to);
  const first: DrillPeriod = periodCols[0] ?? {};
  return (
    // rounded-b-xl: row tints would otherwise paint over the card's rounded bottom corners
    <div className="overflow-x-auto rounded-b-xl">
      <table className="w-full min-w-[28rem] text-sm">
        <thead>
          <tr className={cn('border-b text-xs uppercase tracking-wide text-muted-foreground', TINT_50)}>
            <th className={cn('sticky left-0 px-4 py-2.5 text-left font-medium', TINT_50)}>{result.currency}</th>
            {result.columns.map((c) => (
              <th key={c.key} className="px-4 py-2.5 text-right font-medium" title={c.from ? `${fmtDate(c.from)} to ${fmtDate(c.to)}` : c.to ? `As at ${fmtDate(c.to)}` : undefined}>
                <div className="normal-case tracking-normal text-foreground">{c.label}</div>
                {(c.from || c.to) && <div className="font-normal normal-case tracking-normal">{c.from ? `${fmtDate(c.from)} – ${fmtDate(c.to)}` : `at ${fmtDate(c.to)}`}</div>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((r, i) => {
            const isHeader = r.kind === 'header';
            const strong = r.emphasis || isHeader || (r.kind === 'accounts' && r.level === 0);
            const bg = r.emphasis ? TINT_40 : isHeader ? TINT_20 : 'bg-card';
            const rowLink = drill ? drillUrl(r.drill, first, r.label) : null;
            const label = <>{r.accountCode && <span className="tabular text-muted-foreground">{r.accountCode} </span>}{r.label}</>;
            return (
              <tr key={`${r.key}-${i}`} className={cn('group/row border-b last:border-0', bg)}>
                <td className={cn('sticky left-0 px-4 py-2 [--indent:0.6rem] sm:[--indent:1.1rem]', bg, strong && 'font-semibold', r.emphasis && 'border-t-2 border-double')} style={{ paddingLeft: `calc(1rem + ${r.level} * var(--indent))` }}>
                  {rowLink ? (
                    <Link to={rowLink} className="inline-flex items-center gap-1 hover:text-primary hover:underline" title={drillTitle(r.drill?.type)}>
                      <span>{label}</span>
                      <ChevronRight className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover/row:opacity-60" />
                    </Link>
                  ) : label}
                </td>
                {result.columns.map((c) => {
                  const text = isHeader ? '' : cell(r.values[c.key], c.format === 'percent' ? 'percent' : r.format);
                  const link = drill && c.to && text && r.format !== 'percent' ? drillUrl(r.drill, c, r.label) : null;
                  return (
                    <td key={c.key} className={cn('px-4 py-2 text-right tabular', strong && 'font-semibold', r.emphasis && 'border-t-2 border-double')}>
                      {link ? <Link to={link} className="-mx-1 rounded px-1 hover:bg-accent hover:text-accent-foreground hover:underline">{text}</Link> : text}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const drillTitle = (t: string | undefined) =>
  t === 'ledger' ? 'Open the ledger' : t === 'report' ? 'Open the report behind this figure' : 'Show the accounts behind this figure';
