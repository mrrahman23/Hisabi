import { BarChart3, ChevronRight, Plus, Table2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Can } from '@/auth/session';
import { Button, Card, CardBody, CardHeader, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { formatMoney, toDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type Book, type Dashboard, useDashboard, useJournals, useReport } from '../api';
import { groupUrl } from '../drill';
import { fmtDate, JournalStatusBadge, money, Stat, WithBook } from '../shared';

export function AccountingHomePage() {
  return <WithBook>{(book) => <Home book={book} />}</WithBook>;
}

function Home({ book }: { book: Book }) {
  const navigate = useNavigate();
  const d = useDashboard();
  const pl = useReport('income_statement', {});
  const recent = useJournals({ limit: 6 });
  const net = pl.data?.rows.find((r) => r.key === 'net_profit')?.values.current ?? null;

  return (
    <>
      <PageHeader
        title="Accounting"
        description={`${book.name} · ${book.baseCurrency} · as at ${fmtDate(book.today)}`}
        actions={<Can permission="accounting.journal:create"><Button onClick={() => navigate('/accounting/journals/new')}><Plus /> New journal</Button></Can>}
      />
      {d.isError ? <Card><ErrorState error={d.error} onRetry={() => void d.refetch()} /></Card> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Link to={groupUrl({ subtypes: ['cash', 'bank'] }, { to: book.today }, 'Cash & bank')} className="rounded-xl hover:ring-2 hover:ring-primary/40">
              <Stat label="Cash & bank" value={d.data ? money(d.data.cashAndBank) : <Skeleton className="h-7 w-24" />} hint="See accounts →" />
            </Link>
            <Link to={groupUrl({ subtypes: ['receivable'] }, { to: book.today }, 'Receivables')} className="rounded-xl hover:ring-2 hover:ring-primary/40">
              <Stat label="Receivables" value={d.data ? money(d.data.receivables) : <Skeleton className="h-7 w-24" />} hint="Owed to you →" />
            </Link>
            <Link to={groupUrl({ subtypes: ['payable'] }, { to: book.today }, 'Payables')} className="rounded-xl hover:ring-2 hover:ring-primary/40">
              <Stat label="Payables" value={d.data ? money(d.data.payables) : <Skeleton className="h-7 w-24" />} hint="You owe →" />
            </Link>
            <Stat
              label="Net profit, this FY"
              value={net === null ? (pl.isPending ? <Skeleton className="h-7 w-24" /> : '—') : money(net)}
              tone={net !== null && toDecimal(net).isNegative() ? 'danger' : undefined}
              hint={<Link to="/accounting/reports/view/income_statement" className="hover:underline">Income statement →</Link>}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
            <Card className="min-w-0">{d.data ? <IncomeExpenseChart data={d.data} /> : <CardBody><Skeleton className="h-56 w-full" /></CardBody>}</Card>
            <Card className="min-w-0">
              <CardHeader title="Recent journals" actions={<Link to="/accounting/journals" className="text-sm text-primary hover:underline">All</Link>} />
              <ul className="divide-y">
                {(recent.data?.items ?? []).map((j) => (
                  <li key={j.id}>
                    <Link to={`/accounting/journals/${j.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/40">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-sm">{j.number && <span className="font-medium tabular">{j.number}</span>} <JournalStatusBadge status={j.status} /></div>
                        <div className="truncate text-xs text-muted-foreground">{fmtDate(j.date)} · {j.memo || '—'}</div>
                      </div>
                      <span className="text-sm tabular">{money(j.total)}</span>
                      <ChevronRight className="size-4 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
                {recent.data?.items.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted-foreground">No journals yet</li>}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------- income vs expense, last six months: grouped bars ---------- */

const SERIES = [
  { key: 'income', label: 'Income', color: 'var(--series-1)' },
  { key: 'expense', label: 'Expenses', color: 'var(--series-2)' },
] as const;

/** Round the axis maximum up to a "nice" number (1, 2, 2.5, 5 × 10^n). */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}
const compact = (v: number) => (v >= 1e7 ? `${+(v / 1e7).toFixed(1)}Cr` : v >= 1e5 ? `${+(v / 1e5).toFixed(1)}L` : v >= 1e3 ? `${+(v / 1e3).toFixed(0)}K` : String(v));

function IncomeExpenseChart({ data }: { data: Dashboard }) {
  const [asTable, setAsTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  // drawn at the container's real width so labels stay legible on phones (a scaled viewBox shrinks text)
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(560);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { if (e) setW(Math.max(260, Math.round(e.contentRect.width))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [asTable]);
  const months = data.months;
  const max = niceMax(Math.max(...months.flatMap((m) => [Number(m.income), Number(m.expense)])));
  const ticks = [0, 0.5, 1].map((f) => f * max);

  // geometry in CSS pixels
  const H = W < 480 ? 200 : 220, L = 44, B = 24, T = 8;
  const plotW = W - L, plotH = H - B - T;
  const band = plotW / months.length;
  const barW = Math.min(22, (band - 16) / 2);
  const y = (v: number) => T + plotH - (Math.max(0, v) / max) * plotH;

  return (
    <>
      <CardHeader
        title="Income and expenses"
        description="Last six months, by posting date"
        actions={
          <Button variant="ghost" size="sm" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable}>
            {asTable ? <><BarChart3 /> Chart</> : <><Table2 /> Table</>}
          </Button>
        }
      />
      <CardBody className="pt-0">
        {/* legend: always present for two series; swatch carries identity, text stays in text ink */}
        <div className="mb-2 flex gap-4 text-sm" aria-hidden={asTable}>
          {SERIES.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: s.color }} />{s.label}</span>
          ))}
        </div>
        {asTable ? (
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs uppercase text-muted-foreground"><th className="py-2">Month</th><th className="py-2 text-right">Income</th><th className="py-2 text-right">Expenses</th><th className="py-2 text-right">Net</th></tr></thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.from} className="border-b last:border-0">
                  <td className="py-2">{m.month}</td>
                  <td className="py-2 text-right tabular">{money(m.income)}</td>
                  <td className="py-2 text-right tabular">{money(m.expense)}</td>
                  <td className="py-2 text-right tabular">{money(toDecimal(m.income).minus(m.expense).toFixed(2))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div ref={box} className="relative">
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block" role="img" aria-label="Income and expenses for the last six months. Use the Table button for exact figures." onMouseLeave={() => setHover(null)}>
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={L} x2={W} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} strokeDasharray={t === 0 ? undefined : '2 3'} />
                  <text x={L - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px]">{compact(t)}</text>
                </g>
              ))}
              {months.map((m, i) => {
                const cx = L + band * i + band / 2;
                const vals = [Number(m.income), Number(m.expense)];
                return (
                  <g key={m.from}>
                    {/* hit target spans the whole band, larger than the marks */}
                    <rect x={L + band * i} y={T} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onClick={() => setHover(i)} tabIndex={0} aria-label={`${m.month}: income ${formatMoney(m.income)}, expenses ${formatMoney(m.expense)}`} />
                    {hover === i && <rect x={L + band * i + 2} y={T} width={band - 4} height={plotH} className="fill-muted" opacity={0.6} pointerEvents="none" />}
                    {vals.map((v, k) => {
                      const x = cx + (k === 0 ? -barW - 1 : 1); // 2px surface gap between the pair
                      const top = y(v), h = Math.max(0, T + plotH - top);
                      if (h === 0) return null;
                      const r = Math.min(4, h, barW / 2);
                      // rounded data-end, square at the baseline
                      return <path key={k} pointerEvents="none" fill={SERIES[k]!.color} d={`M${x},${T + plotH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${T + plotH} Z`} />;
                    })}
                    <text x={cx} y={H - 6} textAnchor="middle" className={cn('text-[11px]', hover === i ? 'fill-foreground' : 'fill-muted-foreground')}>{m.month.split(' ')[0]}</text>
                  </g>
                );
              })}
            </svg>
            {hover !== null && months[hover] && (
              <div
                className="pointer-events-none absolute top-0 z-10 w-48 rounded-md border bg-card p-2.5 text-xs shadow-lg"
                style={{ left: `clamp(0px, calc(${((L + band * hover + band / 2) / W) * 100}% - 6rem), calc(100% - 12rem))` }}
              >
                <div className="mb-1 font-medium">{months[hover].month}</div>
                {SERIES.map((s) => (
                  <div key={s.key} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: s.color }} />{s.label}</span>
                    <span className="tabular">{money(months[hover]![s.key])}</span>
                  </div>
                ))}
                <div className="mt-1 flex justify-between border-t pt-1"><span>Net</span><span className="tabular">{money(toDecimal(months[hover].income).minus(months[hover].expense).toFixed(2))}</span></div>
              </div>
            )}
          </div>
        )}
      </CardBody>
    </>
  );
}
