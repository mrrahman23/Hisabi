import { Download, FolderOpen, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { type ReceiptsPaymentsResult, type RpGroup, type RpView, rpContinuous, rpSplitTable } from '@erp/accounting-contracts';
import { Button, Card, DataToolbar, EmptyState, ErrorState, Field, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { type Book, downloadReceiptsPaymentsCsv, type RpParams, useAccounts, useAcScope, useCostCenters, useReceiptsPayments } from '../api';
import { groupUrl, ledgerUrl } from '../drill';
import { DateInput, fmtDate, Letterhead, money, WithBook } from '../shared';

/** Receipt & Payment statement: cash and bank in and out for a period, by the other side of each entry. */
export function ReceiptsPaymentsPage() {
  return <WithBook>{(book) => <RP book={book} />}</WithBook>;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
function presets(book: Book) {
  const [y, m] = book.today.split('-').map(Number) as [number, number];
  const month = (yy: number, mm: number) => ({ from: iso(new Date(Date.UTC(yy, mm - 1, 1))), to: iso(new Date(Date.UTC(yy, mm, 0))) });
  const fyStartYear = m >= book.fiscalYearStartMonth ? y : y - 1;
  return [
    { key: 'today', label: 'Today', from: book.today, to: book.today },
    { key: 'month', label: 'This month', ...month(y, m), to: book.today },
    { key: 'last', label: 'Last month', ...month(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1) },
    { key: 'fy', label: 'This fiscal year', from: iso(new Date(Date.UTC(fyStartYear, book.fiscalYearStartMonth - 1, 1))), to: book.today },
  ];
}

const VIEWS: { value: RpView; label: string; hint: string }[] = [
  { value: 'merged', label: 'Merged', hint: 'Receipts beside payments for all the chosen cash and bank accounts' },
  { value: 'split', label: 'Split', hint: 'One column per cash and bank account' },
  { value: 'continuous', label: 'Continuous', hint: 'One list with a running balance' },
];

function RP({ book }: { book: Book }) {
  const [params, setParams] = useSearchParams();
  const ps = presets(book);
  const from = params.get('from') ?? ps[1]!.from;
  const to = params.get('to') ?? book.today;
  const scope = params.get('scope') ?? 'all'; // all | cash | bank | <account id>
  const view = (VIEWS.find((v) => v.value === params.get('view'))?.value ?? 'merged');
  const costCenterId = params.get('cc') ?? undefined;
  const money$ = useAccounts();
  const ccs = useCostCenters();
  const costCenters = (ccs.data ?? []).filter((c) => c.isActive || c.id === costCenterId);
  const moneyAccounts = (money$.data ?? []).filter((a) => !a.isGroup && (a.subtype === 'cash' || a.subtype === 'bank'));
  const p: RpParams = scope === 'all' || scope === 'cash' || scope === 'bank' ? { from, to, mode: scope, costCenterId } : { from, to, mode: 'all', accountIds: [scope], costCenterId };
  const q = useReceiptsPayments(p);
  const acScope = useAcScope();

  const set = (patch: Record<string, string | undefined>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
    setParams(n, { replace: true });
  };
  const active = ps.find((x) => x.from === from && x.to === to)?.key;
  const scopeOptions = [
    { value: 'all', label: 'All cash & bank' },
    { value: 'cash', label: 'Cash only' },
    { value: 'bank', label: 'Bank only' },
    ...moneyAccounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` })),
  ];
  const ccName = costCenters.find((c) => c.id === costCenterId)?.name;
  const scopeLabel = scopeOptions.find((o) => o.value === scope)?.label ?? '';

  return (
    <>
      <div className="print:hidden"><PageHeader
        title="Receipts & payments"
        description={`${fmtDate(from)} to ${fmtDate(to)} · ${scopeLabel}${ccName ? ` · ${ccName}` : ''} · ${book.baseCurrency}`}
        actions={q.data && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void downloadReceiptsPaymentsCsv(p, view, acScope)}><Download /> Excel (CSV)</Button>
            <Button variant="outline" className="hidden sm:inline-flex" onClick={() => window.print()}><Printer /> Print</Button>
          </div>
        )}
      /></div>
      {/* printed heading: the app's header is hidden on paper */}
      <Letterhead book={book} className="mb-4 hidden border-b-2 border-black pb-3 print:block">
        <div className="mt-2 text-base font-semibold">Receipts &amp; Payments Statement</div>
        <div className="text-sm">
          {fmtDate(from)} to {fmtDate(to)} · {scopeLabel}{ccName ? ` · Cost centre: ${ccName}` : ''} · {book.baseCurrency}
        </div>
      </Letterhead>

      <Card className="mb-4 print:hidden">
        <DataToolbar>
          <Field label="View">
            <div role="radiogroup" aria-label="View" className="inline-flex h-10 rounded-md border bg-muted/40 p-1">
              {VIEWS.map((v) => (
                <button
                  key={v.value}
                  role="radio"
                  aria-checked={view === v.value}
                  title={v.hint}
                  onClick={() => set({ view: v.value === 'merged' ? undefined : v.value })}
                  className={cn('rounded px-3 text-sm', view === v.value ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </Field>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            <Field label="From"><DateInput value={from} onChange={(v) => set({ from: v })} /></Field>
            <Field label="To"><DateInput value={to} onChange={(v) => set({ to: v })} /></Field>
          </div>
          <Field label="Cash & bank"><Select className="sm:w-56" value={scope} onValueChange={(v) => set({ scope: v === 'all' ? undefined : v })} options={scopeOptions} /></Field>
          {costCenters.length > 0 && (
            <Field label="Cost centre">
              <Select
                className="sm:w-48"
                value={costCenterId ?? 'all'}
                onValueChange={(v) => set({ cc: v === 'all' ? undefined : v })}
                options={[{ value: 'all', label: 'All cost centres' }, ...costCenters.map((c) => ({ value: c.id, label: `${c.code} ${c.name}` }))]}
              />
            </Field>
          )}
          <div className="flex h-10 flex-wrap items-center gap-1.5">
            {ps.map((x) => (
              <button
                key={x.key}
                onClick={() => set({ from: x.from, to: x.to })}
                className={cn('rounded-full border px-3 py-1 text-xs', active === x.key ? 'border-primary bg-primary/10 font-medium' : 'text-muted-foreground hover:bg-muted')}
              >
                {x.label}
              </button>
            ))}
          </div>
        </DataToolbar>
      </Card>

      {q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card> : (
        !q.data.moneyAccounts.length
          ? <Card><EmptyState icon={<FolderOpen />} title="No cash or bank accounts" description="Mark accounts as Cash or Bank in the chart of accounts to see them here." /></Card>
          : view === 'split' ? <SplitStatement r={q.data} period={{ from, to }} />
          : view === 'continuous' ? <ContinuousStatement r={q.data} period={{ from, to }} />
          : <Statement r={q.data} period={{ from, to }} />
      )}
    </>
  );
}

function Statement({ r, period }: { r: ReceiptsPaymentsResult; period: { from: string; to: string } }) {
  const balances = (label: string, which: 'opening' | 'closing', total: string) => (
    <>
      <Row head label={label} amount={total} />
      {r.moneyAccounts.map((a) => (
        <Row key={a.id} indent label={<><span className="tabular text-muted-foreground">{a.code}</span> {a.name}</>} amount={a[which]} to={ledgerUrl(a.id, period)} />
      ))}
    </>
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2 print:grid-cols-2 print:gap-0">
      <Side title="Receipts" hint="Money in, by who paid or what for" total={r.grandTotal}>
        {balances('Opening balance', 'opening', r.openingTotal)}
        <Groups groups={r.receipts} period={period} empty="No money received in this period." />
      </Side>
      <Side title="Payments" hint="Money out, by who was paid or what for" total={r.grandTotal}>
        <Groups groups={r.payments} period={period} empty="No money paid out in this period." />
        {balances('Closing balance', 'closing', r.closingTotal)}
      </Side>
    </div>
  );
}

function Side({ title, hint, total, children }: { title: string; hint: string; total: string; children: ReactNode }) {
  return (
    <Card className="flex flex-col print:rounded-none print:shadow-none">
      <div className="flex items-baseline justify-between border-b bg-muted/50 px-4 py-2.5">
        <h2 className="font-semibold">{title}</h2>
        <span className="text-xs text-muted-foreground print:hidden">{hint}</span>
      </div>
      <table className="w-full text-sm">
        <tbody>{children}</tbody>
      </table>
      <div className="mt-auto flex justify-between border-t-2 px-4 py-3 font-semibold">
        <span>Total</span><span className="tabular">{money(total)}</span>
      </div>
    </Card>
  );
}

function Groups({ groups, period, empty }: { groups: RpGroup[]; period: { from: string; to: string }; empty: string }) {
  if (!groups.length) return <tr><td colSpan={2} className="px-4 py-3 text-sm text-muted-foreground">{empty}</td></tr>;
  return groups.map((g) => (
    <GroupRows key={g.id ?? 'none'} g={g} period={period} />
  ));
}

function GroupRows({ g, period }: { g: RpGroup; period: { from: string; to: string } }) {
  return (
    <>
      <Row head label={g.name} amount={g.total} to={g.id ? groupUrl({ accountIds: [g.id] }, period, `${g.code} ${g.name}`) : undefined} />
      {g.accounts.map((a) => (
        <Row key={a.id} indent label={<><span className="tabular text-muted-foreground">{a.code}</span> {a.name}</>} amount={a.amount} to={ledgerUrl(a.id, period)} />
      ))}
    </>
  );
}

function Row({ label, amount, to, head, indent }: { label: ReactNode; amount: string; to?: string | undefined; head?: boolean; indent?: boolean }) {
  const text = to ? <Link to={to} className="hover:text-primary hover:underline print:no-underline">{label}</Link> : label;
  return (
    <tr className={cn('border-b last:border-b-0', head && 'bg-muted/30 font-semibold')}>
      <td className={cn('py-2 pr-2', indent ? 'pl-8' : 'pl-4')}>{text}</td>
      <td className="px-4 py-2 text-right tabular">{money(amount)}</td>
    </tr>
  );
}

type Period = { from: string; to: string };
const Code = ({ children }: { children: ReactNode }) => <span className="tabular text-muted-foreground">{children}</span>;
const linkCls = 'hover:text-primary hover:underline print:no-underline';

/** One column per cash/bank account, grouped under Cash and Bank, plus a total column. */
function SplitStatement({ r, period }: { r: ReceiptsPaymentsResult; period: Period }) {
  const t = rpSplitTable(r);
  const cash = t.columns.filter((c) => c.subtype === 'cash');
  const bank = t.columns.filter((c) => c.subtype !== 'cash');
  const width = t.columns.length + 3;
  // account rows dash out empty cells; totals and balances always show a figure
  const amounts = (vals: Record<string, string>, total: string, bold = false) => (
    <>
      {t.columns.map((c) => {
        const v = vals[c.id];
        return <td key={c.id} className={cn('px-3 py-2 text-right tabular', bold && 'font-semibold')}>{bold ? money(v ?? '0') : v && !isZero(v) ? money(v) : '–'}</td>;
      })}
      <td className="border-l px-3 py-2 text-right font-semibold tabular">{money(total)}</td>
    </>
  );
  const totalRow = (label: string, vals: Record<string, string>, total: string, strong?: boolean) => (
    <tr className={cn('border-b', strong ? 'bg-muted/50' : 'bg-muted/30')}>
      <td colSpan={2} className="sticky left-0 bg-inherit px-4 py-2 font-semibold">{label}</td>
      {amounts(vals, total, true)}
    </tr>
  );
  const section = (label: string) => (
    <tr className="border-b"><td colSpan={width} className="px-4 pb-1.5 pt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</td></tr>
  );
  const rows = (list: typeof t.receipts, empty: string) => list.length ? list.map((x) => (
    <tr key={x.id} className="border-b hover:bg-muted/30">
      <td className="w-20 py-2 pl-4 pr-2 align-top"><Code>{x.code}</Code></td>
      <td className="min-w-48 py-2 pr-3"><Link to={ledgerUrl(x.id, period)} className={linkCls}>{x.name}</Link></td>
      {amounts(x.amounts, x.total)}
    </tr>
  )) : <tr className="border-b"><td colSpan={width} className="px-4 py-3 text-muted-foreground">{empty}</td></tr>;
  return (
    <Card className="overflow-hidden print:rounded-none print:shadow-none">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-muted text-xs uppercase tracking-wide text-muted-foreground">
            <tr className="border-b">
              <th rowSpan={2} className="px-4 py-2 text-left font-medium">Code</th>
              <th rowSpan={2} className="py-2 pr-3 text-left font-medium">Particulars</th>
              {cash.length > 0 && <th colSpan={cash.length} className="border-l px-3 py-2 text-center font-medium">Cash</th>}
              {bank.length > 0 && <th colSpan={bank.length} className="border-l px-3 py-2 text-center font-medium">Bank</th>}
              <th rowSpan={2} className="border-l px-3 py-2 text-right font-medium">Total</th>
            </tr>
            <tr className="border-b">
              {t.columns.map((c, i) => (
                <th key={c.id} className={cn('w-32 px-3 py-2 text-right font-medium normal-case tracking-normal', (i === 0 || i === cash.length) && 'border-l')}>
                  <Link to={ledgerUrl(c.id, period)} className={linkCls}>{c.name}</Link>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {totalRow('Opening balance', t.opening, t.openingTotal)}
            {section('Receipts')}
            {rows(t.receipts, 'No money received in this period.')}
            {totalRow('Total receipts', t.receiptsTotals, t.receiptsTotal)}
            {section('Payments')}
            {rows(t.payments, 'No money paid out in this period.')}
            {totalRow('Total payments', t.paymentsTotals, t.paymentsTotal)}
            {totalRow('Closing balance', t.closing, t.closingTotal, true)}
          </tbody>
        </table>
      </div>
      <p className="border-t px-4 py-2 text-xs text-muted-foreground print:hidden">
        Each column is that account on its own, so money moved between two of them shows as a payment in one column and a receipt in the other.
      </p>
    </Card>
  );
}

/** Opening balances, then receipts and payments with a running balance, then closing balances. */
function ContinuousStatement({ r, period }: { r: ReceiptsPaymentsResult; period: Period }) {
  const rows = rpContinuous(r);
  const of = (k: string) => rows.filter((x) => x.kind === k);
  const head = (label: string) => <tr className="border-b"><td colSpan={4} className="px-4 pb-1.5 pt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</td></tr>;
  const total = (label: string, amount: string | null, balance: string | null) => (
    <tr className="border-b bg-muted/30 font-semibold">
      <td colSpan={2} className="px-4 py-2 text-right">{label}</td>
      <td className="px-4 py-2 text-right tabular">{amount === null ? '' : money(amount)}</td>
      <td className="px-4 py-2 text-right tabular">{balance === null ? '' : money(balance)}</td>
    </tr>
  );
  const line = (x: (typeof rows)[number]) => {
    return (
      <tr key={`${x.kind}-${x.id}`} className="border-b hover:bg-muted/30">
        <td className="w-20 py-2 pl-4 pr-2 align-top"><Code>{x.code}</Code></td>
        <td className="py-2 pr-3">
          <Link to={ledgerUrl(x.id, period)} className={linkCls}>{x.name}</Link>
          <div className="text-xs text-muted-foreground">{x.group}</div>
        </td>
        <td className={cn('w-36 px-4 py-2 text-right tabular', x.kind === 'payment' && 'text-muted-foreground')}>{x.kind === 'payment' ? `(${money(x.amount)})` : money(x.amount)}</td>
        <td className="w-36 px-4 py-2 text-right tabular">{x.balance === null ? '' : money(x.balance)}</td>
      </tr>
    );
  };
  return (
    <Card className="overflow-hidden print:rounded-none print:shadow-none">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[32rem] text-sm">
          <thead className="bg-muted text-xs uppercase tracking-wide text-muted-foreground">
            <tr className="border-b">
              <th className="px-4 py-2 text-left font-medium">Code</th>
              <th className="py-2 pr-3 text-left font-medium">Account</th>
              <th className="px-4 py-2 text-right font-medium">Amount</th>
              <th className="px-4 py-2 text-right font-medium">Balance</th>
            </tr>
          </thead>
          <tbody>
            {head('Opening balance')}
            {of('opening').map(line)}
            {total('Opening balance', null, r.openingTotal)}
            {head('Receipts')}
            {of('receipt').length ? of('receipt').map(line) : <tr className="border-b"><td colSpan={4} className="px-4 py-3 text-muted-foreground">No money received in this period.</td></tr>}
            {total('Total receipts', r.receiptsTotal, null)}
            {head('Payments')}
            {of('payment').length ? of('payment').map(line) : <tr className="border-b"><td colSpan={4} className="px-4 py-3 text-muted-foreground">No money paid out in this period.</td></tr>}
            {total('Total payments', r.paymentsTotal, null)}
            {head('Closing balance')}
            {of('closing').map(line)}
            {total('Closing balance', null, r.closingTotal)}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

const isZero = (v: string) => /^-?0+(\.0+)?$/.test(v);
