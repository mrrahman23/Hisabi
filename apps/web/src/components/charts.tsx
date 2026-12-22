/**
 * Small chart kit for the dashboards: hand-drawn SVG/HTML on the design tokens, no chart library.
 * Rules it follows: thin marks with 4px rounded data-ends on the baseline, 2px surface gaps between fills,
 * 2px lines, recessive grid, a hover layer on every plotted chart, a legend for 2+ series, a table view
 * for exact figures, and text always in text inks (colour sits on the marks only).
 */
import { BarChart3, Table2 } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button, Card, CardBody, Tooltip } from '@/components/ui';
import { cn } from '@/lib/utils';

/** Round an axis maximum up to a "nice" number (1, 2, 2.5, 5 × 10^n). */
export function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= v) ?? 10) * p;
}

/** Axis labels in the South Asian way: K, L (lakh), Cr (crore). */
export function compact(v: number) {
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e7) return `${s}${+(a / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${s}${+(a / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${s}${+(a / 1e3).toFixed(0)}K`;
  return `${s}${+a.toFixed(0)}`;
}

/** Width of a box in CSS pixels, so charts draw at real size (a scaled viewBox would shrink the text). */
function useWidth(dep?: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { if (e) setW(Math.max(240, Math.round(e.contentRect.width))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [dep]);
  return [ref, w] as const;
}

/** A bar with a 4px rounded data-end and a square foot on the baseline. */
function barPath(x: number, top: number, w: number, base: number) {
  const h = base - top;
  if (h <= 0) return '';
  const r = Math.min(4, h, w / 2);
  return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
}

const tooltipCls = 'pointer-events-none absolute top-0 z-10 w-52 rounded-xl border bg-raised p-3 text-xs shadow-pop';

/* ---------- card shell with an optional Chart/Table toggle ---------- */

export function ChartCard({ title, description, table, actions, children, className }: {
  title: ReactNode; description?: ReactNode; table?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const toggleLabel = asTable ? 'Show chart' : 'Show table';
  return (
    <Card className={cn('flex min-w-0 flex-col', className)}>
      {/* actions stay on the title row; the description wraps beneath the title, never under the buttons */}
      <div className="flex items-start gap-3 border-b px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-[-0.005em]">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {(actions || table) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {actions}
            {table && (
              <Tooltip content={toggleLabel}>
                <Button variant="ghost" size="icon-sm" onClick={() => setAsTable((t) => !t)} aria-pressed={asTable} aria-label={toggleLabel} className="-my-1">
                  {asTable ? <BarChart3 /> : <Table2 />}
                </Button>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <CardBody className="flex-1">{asTable && table ? <div className="overflow-x-auto">{table}</div> : children}</CardBody>
    </Card>
  );
}

/** Plain table for the Table view. */
export function FiguresTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="w-full text-sm">
      <thead><tr className="border-b text-left text-xs font-bold text-muted-foreground">{head.map((h, i) => <th key={h} className={cn('py-2 pr-3', i > 0 && 'text-right')}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-b last:border-0">{r.map((c, j) => <td key={j} className={cn('py-2 pr-3', j > 0 && 'text-right tabular')}>{c}</td>)}</tr>)}</tbody>
    </table>
  );
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {items.map((s) => <span key={s.label} className="flex items-center gap-1.5"><span className="size-2.5 rounded-[3px]" style={{ background: s.color }} />{s.label}</span>)}
    </div>
  );
}

/* ---------- grouped vertical bars over time ---------- */

export interface BarSeries { label: string; color: string; values: number[] }

export function GroupedBars({ labels, series, format, extra }: {
  labels: string[]; series: BarSeries[]; format: (v: number) => string;
  /** Extra tooltip line for a column, e.g. the net. */
  extra?: (i: number) => ReactNode;
}) {
  const [box, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const H = W < 480 ? 200 : 230, L = 44, B = 24, T = 8;
  const plotH = H - B - T, base = T + plotH;
  const band = (W - L) / labels.length;
  const n = series.length;
  const barW = Math.max(4, Math.min(22, (band - 16 - (n - 1) * 2) / n));
  const y = (v: number) => base - (Math.max(0, v) / max) * plotH;

  return (
    <>
      {n > 1 && <Legend items={series} />}
      <div ref={box} className="relative">
        <svg width={W} height={H} className="block" role="img" aria-label={`${series.map((s) => s.label).join(' and ')} by month. Use the Table button for exact figures.`} onMouseLeave={() => setHover(null)}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={L} x2={W} y1={y(f * max)} y2={y(f * max)} className="stroke-border" strokeDasharray={f === 0 ? undefined : '2 3'} />
              <text x={L - 6} y={y(f * max)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px]">{compact(f * max)}</text>
            </g>
          ))}
          {labels.map((lab, i) => {
            const groupW = n * barW + (n - 1) * 2;
            const x0 = L + band * i + (band - groupW) / 2;
            return (
              <g key={lab}>
                {hover === i && <rect x={L + band * i + 2} y={T} width={band - 4} height={plotH} rx={8} className="fill-foreground" opacity={0.045} />}
                {series.map((s, k) => <path key={s.label} className="anim-bar" style={{ ['--i' as string]: i * n + k }} fill={s.color} d={barPath(x0 + k * (barW + 2), y(s.values[i] ?? 0), barW, base)} />)}
                <text x={L + band * i + band / 2} y={H - 6} textAnchor="middle" className={cn('text-[11px]', hover === i ? 'fill-foreground font-semibold' : 'fill-muted-foreground')}>{lab.split(' ')[0]}</text>
                {/* hit target: the whole column, bigger than the marks */}
                <rect x={L + band * i} y={T} width={band} height={plotH + B} fill="transparent" tabIndex={0}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setHover(i)}
                  aria-label={`${lab}: ${series.map((s) => `${s.label} ${format(s.values[i] ?? 0)}`).join(', ')}`} />
              </g>
            );
          })}
        </svg>
        {hover !== null && (
          <div className={tooltipCls} style={{ left: `clamp(0px, ${L + band * hover + band / 2}px - 6.5rem, calc(100% - 13rem))` }}>
            <div className="mb-1.5 font-bold">{labels[hover]}</div>
            {series.map((s) => (
              <div key={s.label} className="flex items-center justify-between gap-2 py-0.5">
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-[3px]" style={{ background: s.color }} />{s.label}</span>
                <span className="tabular font-semibold">{format(s.values[hover] ?? 0)}</span>
              </div>
            ))}
            {extra?.(hover)}
          </div>
        )}
      </div>
    </>
  );
}

/* ---------- one series over time: line with a soft area ---------- */

export function TrendArea({ labels, values, format, color = 'var(--series-1)', name }: {
  labels: string[]; values: number[]; format: (v: number) => string; color?: string; name: string;
}) {
  const [box, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, '');
  const lo = Math.min(0, ...values), hi = niceMax(Math.max(0, ...values));
  const H = W < 480 ? 170 : 190, L = 44, R = 12, B = 24, T = 12;
  const plotH = H - B - T;
  const step = labels.length > 1 ? (W - L - R) / (labels.length - 1) : 0;
  const x = (i: number) => L + step * i;
  const y = (v: number) => T + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
  const pts = values.map((v, i) => `${x(i)},${y(v)}`);
  const last = values.length - 1;

  return (
    <div ref={box} className="relative">
      <svg width={W} height={H} className="block" role="img" aria-label={`${name} at each month end, latest ${format(values[last] ?? 0)}. Use the Table button for exact figures.`} onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity={0.22} />
            <stop offset="1" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((f) => {
          const v = lo + f * (hi - lo);
          return (
            <g key={f}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-border" strokeDasharray={f === 0 ? undefined : '2 3'} />
              <text x={L - 6} y={y(v)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px]">{compact(v)}</text>
            </g>
          );
        })}
        {values.length > 1 && <path className="anim-fade" d={`M${x(0)},${y(Math.max(lo, 0))} L${pts.join(' L')} L${x(last)},${y(Math.max(lo, 0))} Z`} fill={`url(#${gid})`} />}
        <polyline className="anim-line" pathLength={1} points={pts.join(' ')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {labels.map((lab, i) => (
          <text key={lab} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'} className={cn('text-[11px]', hover === i ? 'fill-foreground font-semibold' : 'fill-muted-foreground')}>{lab.split(' ')[0]}</text>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={T + plotH} className="stroke-muted-foreground" strokeDasharray="2 3" />}
        {/* the latest point always marked; the hovered one too. 8px marker with a 2px surface ring */}
        {[...new Set([last, hover ?? last])].map((i) => <circle key={i} cx={x(i)} cy={y(values[i] ?? 0)} r={4} fill={color} className={cn('stroke-card', i === last && 'anim-pop')} strokeWidth={2} />)}
        {labels.map((lab, i) => (
          <rect key={lab} x={x(i) - step / 2} y={T} width={Math.max(step, 24)} height={plotH} fill="transparent" tabIndex={0}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setHover(i)}
            aria-label={`${lab}: ${format(values[i] ?? 0)}`} />
        ))}
      </svg>
      {hover !== null && (
        <div className={cn(tooltipCls, 'w-44')} style={{ left: `clamp(0px, ${x(hover)}px - 5.5rem, calc(100% - 11rem))` }}>
          <div className="mb-1 font-bold">{labels[hover]}</div>
          <div className="flex items-center justify-between gap-2"><span className="text-muted-foreground">{name}</span><span className="tabular font-semibold">{format(values[hover] ?? 0)}</span></div>
          {hover > 0 && (() => {
            const d = (values[hover] ?? 0) - (values[hover - 1] ?? 0);
            return <div className="mt-1 flex justify-between border-t pt-1 text-muted-foreground"><span>vs {labels[hover - 1]?.split(' ')[0]}</span><span className="tabular">{d >= 0 ? '+' : '−'}{format(Math.abs(d))}</span></div>;
          })()}
        </div>
      )}
    </div>
  );
}

/* ---------- ranked horizontal bars (one hue; names and values as text, so it is its own table) ---------- */

export interface BarRow { key: string; label: ReactNode; value: number; hint?: ReactNode; to?: string }

export function BarList({ rows, format, color = 'var(--series-1)', limit = 6, otherLabel = 'Everything else', empty = 'Nothing to show yet' }: {
  rows: BarRow[]; format: (v: number) => string; color?: string; limit?: number; otherLabel?: string; empty?: ReactNode;
}) {
  const sorted = [...rows].filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  // past the limit, fold the tail into one row rather than inventing more bars
  const shown = sorted.length > limit
    ? [...sorted.slice(0, limit - 1), { key: '__other', label: `${otherLabel} (${sorted.length - limit + 1})`, value: sorted.slice(limit - 1).reduce((s, r) => s + r.value, 0) }]
    : sorted;
  const total = sorted.reduce((s, r) => s + r.value, 0);
  const max = Math.max(...shown.map((r) => r.value), 1);
  if (!shown.length) return <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-3">
      {shown.map((r, idx) => {
        const pct = total ? (r.value / total) * 100 : 0;
        const body = (
          <>
            <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-semibold">{r.label}{'hint' in r && r.hint ? <span className="ml-1.5 font-medium text-muted-foreground">{r.hint}</span> : null}</span>
              <span className="shrink-0 tabular"><span className="font-semibold">{format(r.value)}</span> <span className="text-xs text-muted-foreground">{pct < 1 ? '<1' : Math.round(pct)}%</span></span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-foreground/[0.055]">
              <div className={cn('anim-width h-full rounded-full', r.key === '__other' && 'opacity-50')} style={{ width: `${Math.max(1.5, (r.value / max) * 100)}%`, background: color, ['--i' as string]: idx }} />
            </div>
          </>
        );
        return (
          <li key={r.key}>
            {'to' in r && r.to ? <Link to={r.to} className="-mx-2 block rounded-xl px-2 py-1 hover:bg-foreground/[0.035]">{body}</Link> : <div className="py-1">{body}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- one bar split into ordered segments (ageing) ---------- */

export interface Segment { key: string; label: string; value: number; color: string }

export function SegmentBar({ segments, format, total, to }: { segments: Segment[]; format: (v: number) => string; total: number; to?: (key: string) => string }) {
  const [hover, setHover] = useState<string | null>(null);
  const live = segments.filter((s) => s.value > 0);
  return (
    <div>
      {/* 2px surface gap between segments; each carries its name and value in the list below, so colour is never alone */}
      <div className="flex h-4 gap-[2px] overflow-hidden rounded-full bg-foreground/[0.055]" role="img" aria-label={segments.map((s) => `${s.label} ${format(s.value)}`).join(', ')}>
        {live.map((s, idx) => (
          <div key={s.key} title={`${s.label}: ${format(s.value)}`} onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
            className={cn('anim-width h-full transition-opacity first:rounded-l-full last:rounded-r-full', hover && hover !== s.key && 'opacity-40')}
            style={{ width: `${(s.value / (total || 1)) * 100}%`, background: s.color, ['--i' as string]: idx }} />
        ))}
      </div>
      <ul className="mt-4 space-y-1">
        {segments.map((s) => {
          const row = (
            <>
              <span className="flex items-center gap-2"><span className="size-2.5 rounded-[3px]" style={{ background: s.color }} />{s.label}</span>
              <span className="tabular"><span className="font-semibold">{format(s.value)}</span> <span className="inline-block w-9 text-right text-xs text-muted-foreground">{total ? Math.round((s.value / total) * 100) : 0}%</span></span>
            </>
          );
          const cls = cn('-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm', hover === s.key && 'bg-foreground/[0.045]');
          return (
            <li key={s.key} onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}>
              {to && s.value > 0 ? <Link to={to(s.key)} className={cn(cls, 'hover:bg-foreground/[0.045]')}>{row}</Link> : <div className={cls}>{row}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- sparkline: one series, no axes; the tile around it carries the figure in text ---------- */

export function Sparkline({ values, color = 'var(--series-1)', height = 44 }: { values: number[]; color?: string; height?: number }) {
  const [box, W] = useWidth();
  const gid = useId().replace(/:/g, '');
  if (values.length < 2) return <div ref={box} style={{ height }} />;
  const lo = Math.min(...values), hi = Math.max(...values);
  const pad = 4, step = (W - pad * 2) / (values.length - 1);
  const x = (i: number) => pad + step * i;
  const y = (v: number) => pad + (height - pad * 2) * (1 - (v - lo) / (hi - lo || 1));
  const pts = values.map((v, i) => `${x(i)},${y(v)}`);
  const last = values.length - 1;
  return (
    <div ref={box} aria-hidden>
      <svg width={W} height={height} className="block overflow-visible">
        <defs>
          <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity={0.18} />
            <stop offset="1" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <path className="anim-fade" d={`M${x(0)},${height} L${pts.join(' L')} L${x(last)},${height} Z`} fill={`url(#${gid})`} />
        <polyline className="anim-line" pathLength={1} points={pts.join(' ')} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle className="anim-pop stroke-card" cx={x(last)} cy={y(values[last] ?? 0)} r={3.5} fill={color} strokeWidth={2} />
      </svg>
    </div>
  );
}

/* ---------- striped month columns: hairline-filled bars with a solid data-end; the latest month solid ---------- */

export function StripedBars({ labels, series, format, extra }: {
  labels: string[]; series: BarSeries[]; format: (v: number) => string; extra?: (i: number) => ReactNode;
}) {
  const [box, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const uid = useId().replace(/:/g, '');
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const H = W < 480 ? 220 : 270, L = 44, B = 26, T = 10;
  const plotH = H - B - T, base = T + plotH;
  const band = (W - L) / labels.length, n = series.length;
  const barW = Math.max(6, Math.min(26, (band - 18 - (n - 1) * 4) / n));
  const y = (v: number) => base - (Math.max(0, v) / max) * plotH;
  const last = labels.length - 1;
  const lit = hover ?? last;

  return (
    <>
      <div ref={box} className="relative">
        <svg width={W} height={H} className="block" role="img" aria-label={`${series.map((s) => s.label).join(' and ')} by month. Use the Table button for exact figures.`} onMouseLeave={() => setHover(null)}>
          <defs>
            {/* hairline fills: one in the neutral ink, one per series for the highlighted month */}
            <pattern id={`${uid}-n`} width={4} height={4} patternUnits="userSpaceOnUse"><rect width={1.25} height={4} className="fill-muted-foreground" opacity={0.42} /></pattern>
            {series.map((s, k) => <pattern key={k} id={`${uid}-${k}`} width={4} height={4} patternUnits="userSpaceOnUse"><rect width={4} height={4} fill={s.color} opacity={0.18} /><rect width={1.6} height={4} fill={s.color} /></pattern>)}
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line x1={L} x2={W} y1={y(f * max)} y2={y(f * max)} className="stroke-border" strokeDasharray={f === 0 ? undefined : '2 4'} />
              <text x={L - 8} y={y(f * max)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px]">{compact(f * max)}</text>
            </g>
          ))}
          {labels.map((lab, i) => {
            const groupW = n * barW + (n - 1) * 4;
            const x0 = L + band * i + (band - groupW) / 2;
            const on = i === lit;
            return (
              <g key={lab}>
                {on && <rect x={L + band * i + 3} y={T} width={band - 6} height={plotH + B - 2} rx={12} className="fill-primary" opacity={0.06} />}
                {series.map((s, k) => {
                  const v = s.values[i] ?? 0, top = y(v), x = x0 + k * (barW + 4);
                  if (base - top < 1) return null;
                  return (
                    <g key={k} className="anim-bar" style={{ ['--i' as string]: i * n + k }}>
                      <path d={barPath(x, top, barW, base)} fill={`url(#${uid}-${on ? k : 'n'})`} />
                      <rect x={x} y={top} width={barW} height={Math.min(3.5, base - top)} rx={1.75} fill={s.color} />
                    </g>
                  );
                })}
                <text x={L + band * i + band / 2} y={H - 7} textAnchor="middle" className={cn('text-[11px]', on ? 'fill-foreground font-semibold' : 'fill-muted-foreground')}>{lab.split(' ')[0]}</text>
                <rect x={L + band * i} y={T} width={band} height={plotH + B} fill="transparent" tabIndex={0}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setHover(i)}
                  aria-label={`${lab}: ${series.map((s) => `${s.label} ${format(s.values[i] ?? 0)}`).join(', ')}`} />
              </g>
            );
          })}
        </svg>
        {hover !== null && (
          <div className={tooltipCls} style={{ left: `clamp(0px, ${L + band * hover + band / 2}px - 6.5rem, calc(100% - 13rem))` }}>
            <div className="mb-1.5 font-bold">{labels[hover]}</div>
            {series.map((s) => (
              <div key={s.label} className="flex items-center justify-between gap-2 py-0.5">
                <span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: s.color }} />{s.label}</span>
                <span className="tabular font-semibold">{format(s.values[hover] ?? 0)}</span>
              </div>
            ))}
            {extra?.(hover)}
          </div>
        )}
      </div>
    </>
  );
}

/* ---------- tick gauge: a half-circle of ticks, lit up to a share (capped at the full arc) ---------- */

export function TickGauge({ share, color = 'var(--primary)', ticks = 72, children, label }: {
  share: number; color?: string; ticks?: number; children?: ReactNode; label: string;
}) {
  const W = 300, R = 138, cx = W / 2, cy = R + 6;
  const on = Math.round(Math.max(0, Math.min(1, share)) * ticks);
  return (
    <div className="relative mx-auto w-full max-w-[340px]" role="img" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${cy + 4}`} className="block w-full" aria-hidden>
        {Array.from({ length: ticks }, (_, i) => {
          const a = Math.PI - (i / (ticks - 1)) * Math.PI;
          const r0 = i % 2 ? R * 0.7 : R * 0.64;
          const lit = i < on;
          return (
            <line key={i} x1={cx + Math.cos(a) * r0} y1={cy - Math.sin(a) * r0} x2={cx + Math.cos(a) * R} y2={cy - Math.sin(a) * R}
              stroke={lit ? color : 'currentColor'} strokeWidth={2.2} strokeLinecap="round"
              className={cn('anim-tick', !lit && 'text-muted-foreground/30')} style={{ ['--i' as string]: i }} />
          );
        })}
      </svg>
      <div className="absolute inset-x-0 bottom-1 text-center">{children}</div>
    </div>
  );
}

/* ---------- one bar a day with a rolling average line; sparse date labels ---------- */

export function DailyBars({ days, values, format, name, avgName = '7-day average', color = 'var(--series-1)', line, lineDays }: {
  /** ISO dates, oldest first. */
  days: string[]; values: number[]; format: (v: number) => string; name: string; avgName?: string; color?: string;
  /** A line to draw over the bars instead of the 7-day average, e.g. the period before (with its own dates for the tooltip). */
  line?: number[]; lineDays?: string[];
}) {
  const [box, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const avg = line ?? values.map((_, i) => { const w = values.slice(Math.max(0, i - 6), i + 1); return w.reduce((s, v) => s + v, 0) / w.length; });
  const max = niceMax(Math.max(0, ...values, ...avg));
  const H = W < 480 ? 180 : 210, L = 36, R = 6, B = 24, T = 8;
  const plotH = H - B - T, base = T + plotH;
  const band = (W - L - R) / Math.max(1, days.length);
  const barW = Math.max(1.5, Math.min(14, band - (band > 6 ? 2 : 1)));
  const y = (v: number) => base - (Math.max(0, v) / max) * plotH;
  const cx = (i: number) => L + band * i + band / 2;
  const every = Math.max(1, Math.ceil(days.length / (W < 480 ? 5 : 9)));
  const label = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return (
    <div ref={box} className="relative">
      <svg width={W} height={H} className="block" role="img" aria-label={`${name} each day, ${days.length} days. Use the Table button for exact figures.`} onMouseLeave={() => setHover(null)}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y(f * max)} y2={y(f * max)} className="stroke-border" strokeDasharray={f === 0 ? undefined : '2 3'} />
            <text x={L - 6} y={y(f * max)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px]">{compact(f * max)}</text>
          </g>
        ))}
        {values.map((v, i) => (
          <path key={i} className="anim-bar" style={{ ['--i' as string]: Math.round(i / 2) }} d={barPath(cx(i) - barW / 2, y(v), barW, base)} fill={color} opacity={hover === null || hover === i ? 1 : 0.45} />
        ))}
        <polyline className="anim-line" pathLength={1} points={avg.map((v, i) => `${cx(i)},${y(v)}`).join(' ')} fill="none" stroke="var(--series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={line ? '4 3' : undefined} />
        {days.map((d, i) => (i % every === 0 || i === days.length - 1) && (days.length - 1 - i >= every / 2 || i === days.length - 1) ? (
          <text key={d} x={cx(i)} y={H - 6} textAnchor={i === days.length - 1 ? 'end' : 'middle'} className="fill-muted-foreground text-[10px]">{label(d)}</text>
        ) : null)}
        {days.map((d, i) => (
          <rect key={d} x={L + band * i} y={T} width={band} height={plotH} fill="transparent"
            onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} aria-label={`${label(d)}: ${format(values[i] ?? 0)}`} />
        ))}
      </svg>
      {hover !== null && (
        <div className={cn(tooltipCls, 'w-48')} style={{ left: `clamp(0px, ${cx(hover)}px - 6rem, calc(100% - 12rem))` }}>
          <div className="mb-1 font-bold">{label(days[hover] ?? '')}</div>
          <div className="flex justify-between gap-2"><span className="flex items-center gap-1.5"><span className="size-2 rounded-[3px]" style={{ background: color }} />{name}</span><span className="tabular font-semibold">{format(values[hover] ?? 0)}</span></div>
          <div className="flex justify-between gap-2"><span className="flex items-center gap-1.5"><span className="h-0.5 w-2.5 rounded bg-[var(--series-2)]" />{avgName}{lineDays?.[hover] ? ` (${label(lineDays[hover]!)})` : ''}</span><span className="tabular font-semibold">{format(avg[hover] ?? 0)}</span></div>
        </div>
      )}
    </div>
  );
}


/* ---------- when things happen: weekday × hour, one hue light to dark ---------- */

const RAMP = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** counts[weekday 0=Mon][hour 0–23]. Hours with nothing at all in any day are trimmed from the ends. */
export function WeekHeatmap({ counts, noun = 'sales' }: { counts: number[][]; noun?: string }) {
  const [hover, setHover] = useState<[number, number] | null>(null);
  const max = Math.max(0, ...counts.flat());
  const used = Array.from({ length: 24 }, (_, h) => counts.some((d) => (d[h] ?? 0) > 0));
  const first = Math.max(0, Math.min(used.indexOf(true), 8)), last = Math.max(used.lastIndexOf(true), 20);
  const hours = Array.from({ length: last - first + 1 }, (_, k) => first + k);
  const hr = (h: number) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);
  const step = (v: number) => (v <= 0 || max <= 0 ? -1 : Math.min(4, Math.floor((v / max) * 5 - 1e-9)));
  return (
    <div className="relative">
      <div className="overflow-x-auto">
        <div className="grid min-w-[520px] gap-[3px]" style={{ gridTemplateColumns: `2.5rem repeat(${hours.length}, minmax(0, 1fr))` }} role="img" aria-label={`${noun} by weekday and hour; use the Table button for exact figures`} onMouseLeave={() => setHover(null)}>
          <span />
          {hours.map((h) => <span key={h} className="text-center text-[10px] text-muted-foreground">{h % 3 === 0 ? hr(h) : ''}</span>)}
          {WEEK.map((w, d) => (
            <div key={w} className="contents">
              <span className="self-center text-[11px] font-semibold text-muted-foreground">{w}</span>
              {hours.map((h) => {
                const v = counts[d]?.[h] ?? 0, k = step(v);
                return <span key={h} onMouseEnter={() => setHover([d, h])} className={cn('aspect-square rounded-[5px] transition-[outline]', k < 0 && 'bg-foreground/[0.05]', hover?.[0] === d && hover?.[1] === h && 'outline outline-2 outline-foreground/60')}
                  style={k >= 0 ? { background: RAMP[k] } : undefined} />;
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <span className="min-h-4">{hover ? <><b className="font-bold text-foreground">{WEEK[hover[0]]} {hr(hover[1])}–{hr((hover[1] + 1) % 24)}</b>: {counts[hover[0]]?.[hover[1]] ?? 0} {noun}</> : 'Hover a square for the count'}</span>
        <span className="flex items-center gap-1">Fewer {RAMP.map((c) => <span key={c} className="size-3 rounded-[3px]" style={{ background: c }} />)} More</span>
      </div>
    </div>
  );
}
