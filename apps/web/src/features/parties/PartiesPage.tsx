import { Plus, Search, Tags, Truck, Users } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { PARTY_KIND_LABELS, type PartyKind } from '@erp/parties-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, Checkbox, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select,
  TabsContent, TabsList, TabsRoot, TabsTrigger,
} from '@/components/ui';
import { usePartyBalances } from '@/features/accounting/api';
import { money } from '@/features/accounting/shared';
import { type Party, type PartyGroup, useCreatePartyGroup, useParties, usePartyGroups, useUpdatePartyGroup } from './api';
import { PartyDialog } from './PartyDialog';

type Tab = 'customer' | 'supplier' | 'groups';
const TABS: Tab[] = ['customer', 'supplier', 'groups'];

export function PartiesPage() {
  const [tab, setTab] = useState<Tab>(() => (TABS.find((t) => location.hash === `#${t}`) ?? 'customer'));
  const canManage = useCan('parties.party:manage');
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader
        title="Customers & suppliers"
        description="One list for everyone you sell to or buy from. A party can be both. Its group decides its control account in each company's books."
        actions={canManage && tab !== 'groups' && <Button onClick={() => setAdding(true)}><Plus /> New {tab === 'supplier' ? 'supplier' : 'customer'}</Button>}
      />
      <TabsRoot value={tab} onValueChange={(v) => { setTab(v as Tab); history.replaceState(null, '', `#${v}`); }}>
        <TabsList className="mb-3">
          <TabsTrigger value="customer"><Users className="size-4" /> Customers</TabsTrigger>
          <TabsTrigger value="supplier"><Truck className="size-4" /> Suppliers</TabsTrigger>
          <TabsTrigger value="groups"><Tags className="size-4" /> Groups</TabsTrigger>
        </TabsList>
        <TabsContent value="customer"><PartyList kind="customer" /></TabsContent>
        <TabsContent value="supplier"><PartyList kind="supplier" /></TabsContent>
        <TabsContent value="groups"><GroupList /></TabsContent>
      </TabsRoot>
      {adding && <PartyDialog party={null} kind={tab === 'supplier' ? 'supplier' : 'customer'} onClose={() => setAdding(false)} />}
    </>
  );
}

function PartyList({ kind }: { kind: PartyKind }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [inactive, setInactive] = useState(false);
  const canBalances = useCan('accounting.report:read');
  const groups = usePartyGroups();
  const q = useParties({ kind, search: search || undefined, groupId: groupId || undefined, status: inactive ? 'all' : 'active', limit: 500 });
  // balances come from the books of the company picked in the top bar
  const bal = usePartyBalances({ kind, groupId: groupId || undefined }, canBalances);
  const balance = new Map((bal.data?.rows ?? []).map((r) => [r.partyId, r]));
  const owes = kind === 'customer' ? 'Owes us' : 'We owe';
  return (
    <Card>
      <DataToolbar>
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, code, phone, BIN…" className="pl-9" aria-label="Search" />
        </div>
        <div className="w-full sm:w-56">
          <Select value={groupId || '_'} onValueChange={(v) => setGroupId(v === '_' ? '' : v)} aria-label="Group"
            options={[{ value: '_', label: 'All groups' }, ...(groups.data ?? []).filter((g) => g.kind === kind).map((g) => ({ value: g.id, label: g.name }))]} />
        </div>
        <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={inactive} onCheckedChange={(v) => setInactive(v === true)} /> Show inactive</label>
      </DataToolbar>
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <DataTable
          rows={q.data.items}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/parties/${r.id}`)}
          empty={<EmptyState icon={kind === 'customer' ? <Users /> : <Truck />} title={search || groupId ? `No ${kind}s match` : `No ${kind}s yet`} description={search || groupId ? undefined : `Add the ${kind}s you deal with on account. Cash buyers need no record.`} />}
          columns={[
            { key: 'name', header: PARTY_KIND_LABELS[kind], cell: (r) => (
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium">
                  <span className="truncate">{r.name}</span>
                  {r.isCustomer && r.isSupplier && <Badge tone="outline">Both</Badge>}
                  {!r.isActive && <Badge tone="outline">Inactive</Badge>}
                </div>
                <div className="truncate text-xs text-muted-foreground">{[r.code, r.city].filter(Boolean).join(' · ')}</div>
              </div>
            ) },
            { key: 'group', header: 'Group', hideOnMobile: true, cell: (r) => (kind === 'customer' ? r.customerGroupName : r.supplierGroupName) ?? '—' },
            { key: 'contact', header: 'Contact', hideOnMobile: true, cell: (r) => <Contact p={r} /> },
            { key: 'terms', header: 'Terms', hideOnMobile: true, cell: (r) => <Terms p={r} /> },
            ...(canBalances ? [{
              key: 'balance', header: owes, numeric: true, cell: (r: Party) => {
                const b = balance.get(r.id);
                if (!b || Number(b.balance) === 0) return <span className="text-muted-foreground">—</span>;
                const overdue = Number(b.ageing.d1_30) + Number(b.ageing.d31_60) + Number(b.ageing.d61_90) + Number(b.ageing.d90plus);
                return (
                  <div className="tabular">
                    <div className="font-medium">{money(b.balance)}</div>
                    {overdue > 0 && <div className="text-xs text-destructive">{money(String(overdue))} overdue</div>}
                    {b.overLimit && <div className="text-xs text-destructive">Over limit</div>}
                  </div>
                );
              },
            }] : []),
          ]}
        />
      )}
    </Card>
  );
}

function Contact({ p }: { p: Party }) {
  if (!p.contactName && !p.phone) return <span className="text-muted-foreground">—</span>;
  return <div className="min-w-0 text-sm"><div className="truncate">{p.contactName ?? p.phone}</div>{p.contactName && p.phone && <div className="text-xs text-muted-foreground">{p.phone}</div>}</div>;
}

export function Terms({ p }: { p: Pick<Party, 'creditDays' | 'creditLimit'> }) {
  return (
    <div className="text-sm">
      <div>{p.creditDays ? `${p.creditDays} days` : 'Cash / on receipt'}</div>
      {p.creditLimit && <div className="text-xs text-muted-foreground">Limit {money(p.creditLimit)}</div>}
    </div>
  );
}

/* ------------------------------ groups ------------------------------ */

function GroupList() {
  const q = usePartyGroups();
  const canManage = useCan('parties.group:manage');
  const canMap = useCan('accounting.book:read');
  const [editing, setEditing] = useState<PartyGroup | 'new' | null>(null);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <p className="text-sm text-muted-foreground">
          Each group has one control account per company book{canMap ? <> (<Link className="text-primary underline-offset-4 hover:underline" to="/accounting/settings/party-accounts">Accounting › Settings › Customer & supplier accounts</Link>)</> : null}.
        </p>
        {canManage && <Button onClick={() => setEditing('new')}><Plus /> New group</Button>}
      </div>
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <DataTable
          rows={q.data}
          rowKey={(r) => r.id}
          onRowClick={canManage ? (r) => setEditing(r) : undefined}
          columns={[
            { key: 'name', header: 'Group', cell: (r) => (
              <div className="min-w-0">
                <div className="font-medium">{r.name} {!r.isActive && <Badge tone="outline">Inactive</Badge>}</div>
                <div className="text-xs text-muted-foreground">{r.code}{r.description ? ` · ${r.description}` : ''}</div>
              </div>
            ) },
            { key: 'kind', header: 'For', cell: (r) => <Badge tone={r.kind === 'customer' ? 'primary' : 'outline'}>{PARTY_KIND_LABELS[r.kind]}s</Badge> },
            { key: 'n', header: 'Parties', numeric: true, cell: (r) => <span className="tabular">{r.partyCount || '—'}</span> },
          ]}
        />
      )}
      {editing && <GroupDialog group={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function GroupDialog({ group, onClose }: { group: PartyGroup | null; onClose: () => void }) {
  const create = useCreatePartyGroup();
  const update = useUpdatePartyGroup();
  const [code, setCode] = useState(group?.code ?? '');
  const [name, setName] = useState(group?.name ?? '');
  const [kind, setKind] = useState<PartyKind>(group?.kind ?? 'customer');
  const [description, setDescription] = useState(group?.description ?? '');
  const [sort, setSort] = useState(String(group?.sort ?? 0));
  const [isActive, setIsActive] = useState(group?.isActive ?? true);
  const [tried, setTried] = useState(false);
  const codeErr = !group && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(code) ? 'Letters, digits, dot, dash or underscore' : undefined;
  const submit = () => {
    setTried(true);
    if (codeErr || !name.trim()) return;
    const body = { name: name.trim(), description: description.trim() || null, sort: Number(sort) || 0 };
    if (group) update.mutate({ id: group.id, ...body, isActive }, { onSuccess: onClose });
    else create.mutate({ code: code.trim(), kind, ...body }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={group ? `Edit ${group.name}` : 'New group'} description="Parties in one group share a control account in the books, e.g. Distributors, Institutional customers, Medicine suppliers.">
        <div className="grid gap-4">
          <div className="grid grid-cols-[8rem_1fr] gap-3">
            <Field label="Code" required error={tried ? codeErr : undefined}><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!group} placeholder="DIST" autoFocus={!group} /></Field>
            <Field label="Name" required error={tried && !name.trim() ? 'Required' : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Distributors" /></Field>
          </div>
          <Field label="For" hint={group ? 'Fixed once the group exists.' : undefined}>
            <Select value={kind} onValueChange={(v) => setKind(v as PartyKind)} disabled={!!group} options={[{ value: 'customer', label: 'Customers' }, { value: 'supplier', label: 'Suppliers' }]} />
          </Field>
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" /></Field>
            <Field label="Order"><Input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} /></Field>
          </div>
          {group && <label className="flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active</label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending}>{group ? 'Save' : 'Add group'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

