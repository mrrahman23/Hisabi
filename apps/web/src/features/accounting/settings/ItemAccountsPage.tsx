import { Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ITEM_ACCOUNT_ROLE_INFO, ITEM_ACCOUNT_ROLES, type ItemAccountRole } from '@erp/accounting-contracts';
import type { AccountType } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { type AccountGroup, useAccountGroups } from '@/features/inventory/api';
import { type Account, type Book, type ItemAccountCell, useAccounts, useFillItemAccounts, useItemAccounts, useSaveItemAccounts } from '../api';
import { AccountPicker, WithBook } from '../shared';

export function ItemAccountsPage() {
  return <WithBook>{(book) => <ItemAccounts key={book.id} book={book} />}</WithBook>;
}

/** Which kinds of account make sense for a role. */
const ROLE_TYPES: Record<ItemAccountRole, AccountType[]> = {
  inventory: ['asset'], cogs: ['expense'], sales: ['income'], sales_return: ['income', 'expense'], purchase: ['expense', 'asset'],
  consumption: ['expense'], damage: ['expense'], adjustment: ['expense', 'income'], grni: ['liability'], transit_loss: ['expense'],
  production_absorbed: ['expense', 'income'], opening: ['equity'],
};
const GROUP_ROLES = ITEM_ACCOUNT_ROLES.filter((r) => ITEM_ACCOUNT_ROLE_INFO[r].perGroup);
const BOOK_ROLES = ITEM_ACCOUNT_ROLES.filter((r) => !ITEM_ACCOUNT_ROLE_INFO[r].perGroup);
const SERVICE_ROLES: ItemAccountRole[] = ['sales', 'sales_return', 'purchase'];
const key = (g: string | null, r: ItemAccountRole) => `${g ?? ''}|${r}`;

function ItemAccounts({ book }: { book: Book }) {
  const canManage = useCan('accounting.book:manage');
  const canSeeGroups = useCan('inventory.item:read');
  const q = useItemAccounts();
  const accounts = useAccounts();
  const groups = useAccountGroups(canSeeGroups);
  const save = useSaveItemAccounts();
  const fill = useFillItemAccounts();
  const saved = useMemo(() => new Map((q.data?.cells ?? []).map((c) => [key(c.accountGroupId, c.role), c.accountId])), [q.data]);
  const [cells, setCells] = useState<Map<string, string | null>>(new Map());
  useEffect(() => setCells(new Map()), [q.data]);
  const value = (g: string | null, r: ItemAccountRole) => (cells.has(key(g, r)) ? cells.get(key(g, r)) ?? undefined : saved.get(key(g, r)));
  const set = (g: string | null, r: ItemAccountRole, id: string | null) => setCells((m) => new Map(m).set(key(g, r), id));
  const dirty = [...cells.entries()].filter(([k, v]) => (saved.get(k) ?? null) !== v);
  const accs = (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive);
  const byId = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const forRole = (r: ItemAccountRole) => accs.filter((a) => ROLE_TYPES[r].includes(a.type));
  const label = (a: Account | undefined) => (a ? `${a.code} ${a.name}` : 'created when first needed');

  const submit = () => {
    const out: ItemAccountCell[] | { accountGroupId: string | null; role: ItemAccountRole; accountId: string | null }[] = dirty.map(([k, v]) => {
      const [g, r] = k.split('|') as [string, ItemAccountRole];
      return { accountGroupId: g || null, role: r, accountId: v };
    });
    save.mutate({ bookId: book.id, cells: out });
  };

  const picker = (g: string | null, r: ItemAccountRole) => {
    const v = value(g, r);
    const fallback = g ? value(null, r) : undefined;
    return (
      <div className="flex min-w-0 items-center gap-1">
        <AccountPicker accounts={forRole(r)} value={v} onChange={(id) => set(g, r, id)} disabled={!canManage}
          placeholder={g ? `As default: ${label(fallback ? byId.get(fallback) : undefined)}` : 'Standard account (created when first needed)'} />
        {v && canManage && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Clear ${ITEM_ACCOUNT_ROLE_INFO[r].label}`} onClick={() => set(g, r, null)}><X /></Button>
        )}
      </div>
    );
  };

  const role = (r: ItemAccountRole, g: string | null) => (
    <div key={r} className="min-w-0">
      <div className="mb-1 text-sm font-medium">{ITEM_ACCOUNT_ROLE_INFO[r].label}</div>
      {picker(g, r)}
      {!g && <div className="mt-1 text-xs text-muted-foreground">{ITEM_ACCOUNT_ROLE_INFO[r].hint}</div>}
    </div>
  );

  if (q.isPending || accounts.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;

  const groupList = (groups.data ?? []).filter((g) => g.isActive || GROUP_ROLES.some((r) => saved.has(key(g.id, r))));
  return (
    <>
      <PageHeader
        title="Item accounts"
        description={`Where stock documents book in ${book.companyName ?? book.name}. Every stock in, stock out, transfer, count and production is booked as it is posted (stock journals, SJ). Blank cells take the book's default.`}
        actions={canManage && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => fill.mutate()} loading={fill.isPending}><Sparkles /> Fill standard accounts</Button>
            <Button onClick={submit} disabled={!dirty.length} loading={save.isPending}>Save{dirty.length ? ` (${dirty.length})` : ''}</Button>
          </div>
        )}
      />
      <Card className="mb-4">
        <CardHeader title="Book defaults" description="Used by every item without an account group, and by groups that leave a cell blank." />
        <CardBody>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{GROUP_ROLES.map((r) => role(r, null))}</div>
          <div className="mt-5 border-t pt-4">
            <div className="mb-3 text-sm text-muted-foreground">Set once for the book</div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{BOOK_ROLES.map((r) => role(r, null))}</div>
          </div>
        </CardBody>
      </Card>
      {!canSeeGroups ? (
        <Card><EmptyState title="Account groups are kept in Inventory" description="You need access to inventory items to see them here." /></Card>
      ) : groups.isPending ? <Card><ListSkeleton /></Card> : !groupList.length ? (
        <Card><EmptyState title="No account groups yet" description="Every item books to the defaults above. Add groups (Medicines, Liquor, Finished goods…) to send them to their own accounts." action={<Link className="text-sm font-medium text-primary underline-offset-4 hover:underline" to="/inventory/categories#groups">Add account groups</Link>} /></Card>
      ) : (
        <div className="space-y-4">
          {groupList.map((g) => <GroupCard key={g.id} g={g} body={(g.nature === 'service' ? SERVICE_ROLES : GROUP_ROLES).map((r) => role(r, g.id))} overrides={GROUP_ROLES.filter((r) => value(g.id, r)).length} />)}
        </div>
      )}
    </>
  );
}

function GroupCard({ g, body, overrides }: { g: AccountGroup; body: React.ReactNode; overrides: number }) {
  return (
    <Card>
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{g.name} <Badge tone="outline">{g.code}</Badge>{g.nature === 'service' && <Badge tone="primary">Services</Badge>}{!g.isActive && <Badge tone="outline">Inactive</Badge>}</span>}
        description={`${g.itemCount} item${g.itemCount === 1 ? '' : 's'} · ${overrides ? `${overrides} own account${overrides === 1 ? '' : 's'}` : 'all as default'}`}
      />
      <CardBody><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{body}</div></CardBody>
    </Card>
  );
}
