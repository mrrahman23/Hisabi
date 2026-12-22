import { Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { PartySide } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { type Account, type Book, useAccounts, useFillPartyAccounts, usePartyAccounts, useSavePartyAccounts } from '../api';
import { AccountPicker, WithBook } from '../shared';

export function PartyAccountsPage() {
  return <WithBook>{(book) => <PartyAccounts key={book.id} book={book} />}</WithBook>;
}

const SUBTYPE: Record<PartySide, string> = { customer: 'receivable', supplier: 'payable' };
const key = (kind: PartySide, g: string | null) => `${kind}|${g ?? ''}`;

function PartyAccounts({ book }: { book: Book }) {
  const canManage = useCan('accounting.book:manage');
  const q = usePartyAccounts();
  const accounts = useAccounts();
  const save = useSavePartyAccounts();
  const fill = useFillPartyAccounts();
  const saved = useMemo(() => new Map((q.data?.cells ?? []).map((c) => [key(c.kind, c.groupId), c.accountId])), [q.data]);
  const [cells, setCells] = useState<Map<string, string | null>>(new Map());
  useEffect(() => setCells(new Map()), [q.data]);
  const value = (k: PartySide, g: string | null) => (cells.has(key(k, g)) ? cells.get(key(k, g)) ?? undefined : saved.get(key(k, g)));
  const set = (k: PartySide, g: string | null, id: string | null) => setCells((m) => new Map(m).set(key(k, g), id));
  const dirty = [...cells.entries()].filter(([k, v]) => (saved.get(k) ?? null) !== v);
  const byId = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const usable = (k: PartySide) => (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive && a.subtype === SUBTYPE[k]);
  const label = (a: Account | undefined) => (a ? `${a.code} ${a.name}` : 'the standard account');

  const submit = () => save.mutate({
    bookId: book.id,
    cells: dirty.map(([k, v]) => { const [kind, g] = k.split('|') as [PartySide, string]; return { kind, groupId: g || null, accountId: v }; }),
  });

  const picker = (k: PartySide, g: string | null) => {
    const v = value(k, g);
    const fallback = g ? value(k, null) : undefined;
    return (
      <div className="flex min-w-0 items-center gap-1">
        <AccountPicker accounts={usable(k)} value={v} onChange={(id) => set(k, g, id)} disabled={!canManage}
          placeholder={g ? `As default: ${label(fallback ? byId.get(fallback) : undefined)}` : `Standard ${SUBTYPE[k]} account (${k === 'customer' ? '1130' : '2110'})`} />
        {v && canManage && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => set(k, g, null)}><X /></Button>}
      </div>
    );
  };

  if (q.isPending || accounts.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const groups = q.data.groups.filter((g) => g.isActive || saved.has(key(g.kind, g.id)));
  const section = (k: PartySide) => (
    <Card key={k}>
      <CardHeader
        title={k === 'customer' ? 'Customers (receivables)' : 'Suppliers (payables)'}
        description={k === 'customer' ? 'What customers owe sits here, one account per group. Statements and ageing come from the party on each line.' : 'What we owe suppliers sits here, one account per group.'}
      />
      <CardBody>
        <div className="divide-y">
          <div className="grid items-center gap-2 py-3 sm:grid-cols-[16rem_1fr]">
            <div><div className="text-sm font-medium">Book default</div><div className="text-xs text-muted-foreground">Groups left blank use this</div></div>
            {picker(k, null)}
          </div>
          {groups.filter((g) => g.kind === k).map((g) => (
            <div key={g.id} className="grid items-center gap-2 py-3 sm:grid-cols-[16rem_1fr]">
              <div className="flex flex-wrap items-center gap-2 text-sm">{g.name} <Badge tone="outline">{g.code}</Badge>{!g.isActive && <Badge tone="outline">Inactive</Badge>}</div>
              {picker(k, g.id)}
            </div>
          ))}
        </div>
      </CardBody>
    </Card>
  );
  return (
    <>
      <PageHeader
        title="Customer & supplier accounts"
        description={`Control accounts in ${book.companyName ?? book.name}. A line on a control account must name the customer or supplier; a line naming only the party finds its account here.`}
        actions={canManage && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => fill.mutate()} loading={fill.isPending}><Sparkles /> Fill standard accounts</Button>
            <Button onClick={submit} disabled={!dirty.length} loading={save.isPending}>Save{dirty.length ? ` (${dirty.length})` : ''}</Button>
          </div>
        )}
      />
      <div className="space-y-4">
        {section('customer')}
        {section('supplier')}
        <p className="text-sm text-muted-foreground">
          Groups are kept with the parties: <Link className="text-primary underline-offset-4 hover:underline" to="/parties#groups">Customers & suppliers › Groups</Link>. Only receivable accounts can hold customers and payable accounts suppliers; add one under the chart of accounts if a group needs its own.
        </p>
      </div>
    </>
  );
}
