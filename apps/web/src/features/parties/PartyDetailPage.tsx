import { Pencil } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useParams } from 'react-router';
import { AGEING_BUCKETS, AGEING_LABELS } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, DataToolbar, EmptyState, ErrorState, Field, ListSkeleton, PageHeader } from '@/components/ui';
import { useBooks, usePartyBalances, usePartyStatement } from '@/features/accounting/api';
import { DateInput, fmtDate, JournalStatusBadge, money, Stat } from '@/features/accounting/shared';
import { useDocuments } from '@/features/inventory/api';
import { DocStatusBadge, docLabel } from '@/features/inventory/shared';
import { roleLabel, useParty } from './api';
import { Terms } from './PartiesPage';
import { PartyDialog } from './PartyDialog';

export function PartyDetailPage() {
  const { id } = useParams();
  const q = useParty(id);
  const canManage = useCan('parties.party:manage');
  const canBooks = useCan('accounting.report:read');
  const canStock = useCan('inventory.document:read');
  const [editing, setEditing] = useState(false);
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const p = q.data;
  const facts: [string, ReactNode][] = [
    ['Contact', p.contactName], ['Phone', p.phone], ['Email', p.email], ['Address', [p.address, p.city].filter(Boolean).join(', ') || null],
    ['BIN / tax number', p.taxId], ['VAT code', p.vatCode], ...(p.isSupplier ? [['VDS withheld', p.vdsCode ?? 'None'], ['TDS withheld', p.tdsCode ?? 'None']] as [string, string][] : []), ['Notes', p.notes],
  ];
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{p.name} {!p.isActive && <Badge tone="outline">Inactive</Badge>}</span>}
        description={[p.code, roleLabel(p), p.nameLocal].filter(Boolean).join(' · ')}
        actions={canManage && <Button variant="outline" onClick={() => setEditing(true)}><Pencil /> Edit</Button>}
      />
      <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
        <Card className="h-fit">
          <CardHeader title="Details" />
          <CardBody>
            <dl className="space-y-3 text-sm">
              {p.isCustomer && <div><dt className="text-muted-foreground">Customer group</dt><dd>{p.customerGroupName}</dd></div>}
              {p.isSupplier && <div><dt className="text-muted-foreground">Supplier group</dt><dd>{p.supplierGroupName}</dd></div>}
              <div><dt className="text-muted-foreground">Terms</dt><dd><Terms p={p} /></dd></div>
              {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-muted-foreground">{k}</dt><dd className="whitespace-pre-line break-words">{v}</dd></div>)}
            </dl>
          </CardBody>
        </Card>
        <div className="min-w-0 space-y-4">
          {canBooks && <Books partyId={p.id} isCustomer={p.isCustomer} isSupplier={p.isSupplier} />}
          {canStock && <StockDocs partyId={p.id} />}
        </div>
      </div>
      {editing && <PartyDialog party={p} onClose={() => setEditing(false)} />}
    </>
  );
}

function Books({ partyId, isCustomer, isSupplier }: { partyId: string; isCustomer: boolean; isSupplier: boolean }) {
  const books = useBooks();
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const st = usePartyStatement(partyId, { from, to });
  const recv = usePartyBalances({ kind: 'customer', partyId }, isCustomer);
  const pay = usePartyBalances({ kind: 'supplier', partyId }, isSupplier);
  if (books.data && !books.data.length) return null;
  const ageing = (isCustomer ? recv : pay).data?.rows[0];
  const s = st.data;
  return (
    <Card>
      <CardHeader title="Statement" description={s ? `${fmtDate(s.from)} to ${fmtDate(s.to)} · ${s.currency} · in the books of the company picked in the top bar` : undefined} />
      <DataToolbar>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
          <Field label="From"><DateInput value={from ?? s?.from} onChange={setFrom} /></Field>
          <Field label="To"><DateInput value={to ?? s?.to} onChange={setTo} /></Field>
        </div>
      </DataToolbar>
      {st.isPending ? <ListSkeleton /> : st.isError ? <ErrorState error={st.error} onRetry={() => void st.refetch()} /> : s && (
        <>
          <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-4">
            <Stat label="Opening" value={money(s.openingBalance)} />
            <Stat label="Debits" value={money(s.totalDebit)} />
            <Stat label="Credits" value={money(s.totalCredit)} />
            <Stat label={s.balanceSide === 'debit' ? 'Owes us' : 'We owe'} value={money(s.closingBalance)} tone={Number(s.closingBalance) < 0 ? 'danger' : undefined} />
          </div>
          {ageing && Number(ageing.balance) > 0 && (
            <div className="flex flex-wrap gap-2 px-3 pb-3 text-sm">
              {AGEING_BUCKETS.filter((b) => Number(ageing.ageing[b]) !== 0).map((b) => (
                <Badge key={b} tone={b === 'notDue' ? 'outline' : b === 'd1_30' ? 'warning' : 'danger'}>{AGEING_LABELS[b]}: {money(ageing.ageing[b])}</Badge>
              ))}
              {ageing.overLimit && <Badge tone="danger">Over credit limit</Badge>}
            </div>
          )}
          {s.entries.length === 0 ? <EmptyState title="No entries in this period" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-y bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-2.5">Date</th><th className="px-4 py-2.5">Entry</th><th className="px-4 py-2.5">Particulars</th>
                    <th className="px-4 py-2.5 text-right">Debit</th><th className="px-4 py-2.5 text-right">Credit</th><th className="px-4 py-2.5 text-right">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b text-muted-foreground"><td className="px-4 py-2" colSpan={5}>Opening balance</td><td className="px-4 py-2 text-right tabular">{money(s.openingBalance)}</td></tr>
                  {s.entries.map((e, i) => (
                    <tr key={`${e.journalId}-${i}`} className="border-b">
                      <td className="whitespace-nowrap px-4 py-2">{fmtDate(e.date)}</td>
                      <td className="whitespace-nowrap px-4 py-2">
                        <Link to={`/accounting/journals/${e.journalId}`} className="tabular text-primary hover:underline">{e.number}</Link>
                        {e.status === 'reversed' && <span className="ml-2"><JournalStatusBadge status="reversed" /></span>}
                      </td>
                      <td className="max-w-xs px-4 py-2">
                        <div className="truncate">{e.description || e.memo || '—'}</div>
                        <div className="truncate text-xs text-muted-foreground">{[e.reference, `${e.accountCode} ${e.accountName}`].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className="px-4 py-2 text-right tabular">{money(e.debit, { zeroAsDash: true })}</td>
                      <td className="px-4 py-2 text-right tabular">{money(e.credit, { zeroAsDash: true })}</td>
                      <td className="px-4 py-2 text-right font-medium tabular">{money(e.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {s.truncated && <p className="px-4 py-3 text-sm text-muted-foreground">Showing the first {s.entries.length} entries. Narrow the dates to see the rest.</p>}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function StockDocs({ partyId }: { partyId: string }) {
  const q = useDocuments({ partyId, limit: 20 });
  return (
    <Card>
      <CardHeader title="Stock documents" description="Goods received from or delivered to this party" />
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data.rows.length ? (
        <EmptyState title="None yet" description="Pick this party on a stock in or stock out to see it here." />
      ) : (
        <ul className="divide-y">
          {q.data.rows.map((d) => (
            <li key={d.id}>
              <Link to={`/inventory/documents/${d.id}`} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-muted/50">
                <span className="w-24 shrink-0 text-muted-foreground">{fmtDate(d.date)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium tabular">{d.number ?? 'Draft'} <span className="font-normal text-muted-foreground">· {docLabel(d.docType, d.purpose)}</span></span>
                  <span className="block truncate text-xs text-muted-foreground">{d.items}</span>
                </span>
                <DocStatusBadge status={d.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
