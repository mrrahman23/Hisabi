import { ListChecks } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Card, DataToolbar, EmptyState, ErrorState, Field, ListSkeleton, PageHeader } from '@/components/ui';
import { useAccounts, useLedger } from '../api';
import { AccountPicker, DateInput, fmtDate, JournalStatusBadge, money, Stat, WithBook } from '../shared';

export function LedgerPage() {
  return <WithBook>{() => <LedgerView />}</WithBook>;
}

function LedgerView() {
  const [params, setParams] = useSearchParams();
  const accountId = params.get('accountId') ?? undefined;
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const accounts = useAccounts();
  const q = useLedger({ accountId, from, to });

  const set = (k: string, v: string | undefined) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  };

  return (
    <>
      <PageHeader title={q.data ? `${q.data.account.code} ${q.data.account.name}` : 'Account ledger'} description={q.data ? `${fmtDate(q.data.from)} to ${fmtDate(q.data.to)} · ${q.data.currency}` : 'Choose an account to see its entries.'} />
      <Card>
        <DataToolbar>
          <div className="w-full sm:w-80"><Field label="Account"><AccountPicker accounts={accounts.data ?? []} allowGroups value={accountId} onChange={(id) => set('accountId', id)} /></Field></div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            <Field label="From"><DateInput value={from ?? q.data?.from ?? undefined} onChange={(v) => set('from', v)} /></Field>
            <Field label="To"><DateInput value={to ?? q.data?.to ?? undefined} onChange={(v) => set('to', v)} /></Field>
          </div>
        </DataToolbar>
        {!accountId ? <EmptyState icon={<ListChecks />} title="Choose an account" description="Pick a posting account, or a group to see all its sub-accounts together." /> :
          q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
            <>
              <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-4">
                <Stat label="Opening balance" value={money(q.data.openingBalance)} />
                <Stat label="Debits" value={money(q.data.totalDebit)} />
                <Stat label="Credits" value={money(q.data.totalCredit)} />
                <Stat label="Closing balance" value={money(q.data.closingBalance)} />
              </div>
              {q.data.entries.length === 0 ? <EmptyState title="No entries in this period" /> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[40rem] text-sm">
                    <thead>
                      <tr className="border-y bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <th className="px-4 py-2.5">Date</th>
                        <th className="px-4 py-2.5">Journal</th>
                        <th className="px-4 py-2.5">Particulars</th>
                        <th className="px-4 py-2.5 text-right">Debit</th>
                        <th className="px-4 py-2.5 text-right">Credit</th>
                        <th className="px-4 py-2.5 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b text-muted-foreground">
                        <td className="px-4 py-2" colSpan={5}>Opening balance</td>
                        <td className="px-4 py-2 text-right tabular">{money(q.data.openingBalance)}</td>
                      </tr>
                      {q.data.entries.map((e, i) => (
                        <tr key={`${e.journalId}-${i}`} className="border-b">
                          <td className="whitespace-nowrap px-4 py-2">{fmtDate(e.date)}</td>
                          <td className="whitespace-nowrap px-4 py-2">
                            <Link to={`/accounting/journals/${e.journalId}`} className="tabular text-primary hover:underline">{e.number}</Link>
                            {e.status === 'reversed' && <span className="ml-2"><JournalStatusBadge status="reversed" /></span>}
                          </td>
                          <td className="max-w-xs px-4 py-2">
                            <div className="truncate">{e.description || e.memo || '—'}</div>
                            {q.data.account.isGroup && <div className="text-xs text-muted-foreground">{e.accountCode} {e.accountName}</div>}
                          </td>
                          <td className="px-4 py-2 text-right tabular">{money(e.debit, { zeroAsDash: true })}</td>
                          <td className="px-4 py-2 text-right tabular">{money(e.credit, { zeroAsDash: true })}</td>
                          <td className="px-4 py-2 text-right font-medium tabular">{money(e.balance)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {q.data.truncated && <p className="px-4 py-3 text-sm text-muted-foreground">Showing the first {q.data.entries.length} entries. Narrow the dates to see the rest.</p>}
                </div>
              )}
            </>
          )}
      </Card>
    </>
  );
}
