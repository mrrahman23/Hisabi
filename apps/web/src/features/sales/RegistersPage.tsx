import { MonitorSmartphone, Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { PAYMENT_KIND_LABELS, PAYMENT_KINDS, type PaymentKind } from '@erp/sales-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Switch, Textarea } from '@/components/ui';
import { useQuery } from '@tanstack/react-query';
import { type Account, useBooks } from '@/features/accounting/api';
import { AccountPicker } from '@/features/accounting/shared';
import { useCategories, useWarehouses } from '@/features/inventory/api';
import { api } from '@/lib/api';
import { type RegisterRow, useCreateRegister, useRegisters, useUpdateRegister } from './api';

export function RegistersPage() {
  const q = useRegisters();
  const canManage = useCan('sales.register:manage');
  const [editing, setEditing] = useState<RegisterRow | 'new' | null>(null);
  return (
    <>
      <PageHeader
        title="Registers"
        description="Each till sells from one store, with its own payment methods, receipt text and cash drawer. Cashiers sell on the registers of the shop or branch their role is given for."
        actions={<>
          <Button asChild variant="outline"><Link to="/pos"><MonitorSmartphone /> Open the till</Link></Button>
          {canManage && <Button onClick={() => setEditing('new')}><Plus /> New register</Button>}
        </>}
      />
      <Card>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data}
            rowKey={(r) => r.id}
            onRowClick={canManage ? (r) => setEditing(r) : undefined}
            empty={<EmptyState icon={<MonitorSmartphone />} title="No registers yet" description="Add a register for each till: a shop counter, a restaurant, a bar." />}
            columns={[
              { key: 'name', header: 'Register', cell: (r) => <div><div className="font-medium">{r.name}</div><div className="text-xs text-muted-foreground">{r.code}</div></div> },
              { key: 'store', header: 'Store', cell: (r) => r.warehouseName },
              { key: 'pay', header: 'Payments', cell: (r) => r.paymentMethods.map((m) => m.label).join(', '), hideOnMobile: true },
              { key: 'vat', header: 'Prices', cell: (r) => (r.pricesIncludeVat ? 'Include VAT' : 'VAT added'), hideOnMobile: true },
              { key: 'shift', header: 'Shift', cell: (r) => (!r.isActive ? <Badge>Inactive</Badge> : r.openShift ? <Badge tone="success">Open · {r.openShift.number}</Badge> : <Badge tone="outline">Closed</Badge>) },
            ]}
          />
        )}
      </Card>
      {editing && <RegisterDialog register={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

interface MethodRow { code: string; label: string; kind: PaymentKind; accountId: string | null }

function RegisterDialog({ register, onClose }: { register: RegisterRow | null; onClose: () => void }) {
  const stores = useWarehouses();
  const books = useBooks();
  const create = useCreateRegister();
  const update = useUpdateRegister();
  const [code, setCode] = useState(register?.code ?? '');
  const [name, setName] = useState(register?.name ?? '');
  const [warehouseId, setWarehouseId] = useState(register?.warehouseId ?? '');
  const [pricesIncludeVat, setPricesIncludeVat] = useState(register?.pricesIncludeVat ?? true);
  const [cashAccountId, setCashAccountId] = useState<string | null>(register?.cashAccountId ?? null);
  const [methods, setMethods] = useState<MethodRow[]>(register?.paymentMethods.map((m) => ({ ...m, accountId: m.accountId ?? null })) ?? [
    { code: 'cash', label: 'Cash', kind: 'cash', accountId: null },
  ]);
  const [reasons, setReasons] = useState(register?.cashReasons ?? []);
  const [roundTo, setRoundTo] = useState(register?.roundTo ?? '0');
  const [serviceChargePct, setService] = useState(register?.serviceChargePct ?? '0');
  const [maxDiscountPct, setMaxDisc] = useState(register?.maxDiscountPct ?? '100');
  const [receiptHeader, setHeader] = useState(register?.receiptHeader ?? '');
  const [receiptFooter, setFooter] = useState(register?.receiptFooter ?? '');
  const [isActive, setActive] = useState(register?.isActive ?? true);
  const [categoryIds, setCategoryIds] = useState<string[]>(register?.categoryIds ?? []);
  const cats = useCategories();
  // accounts come from the books of the company the register's store belongs to
  const company = (stores.data ?? []).find((w) => w.id === warehouseId)?.companyId ?? null;
  const book = (books.data ?? []).find((b) => b.companyId === company) ?? (books.data ?? []).find((b) => b.isDefault);
  const accounts = useQuery({
    queryKey: ['accounting', 'accounts', { bookId: book?.id }],
    queryFn: () => api<Account[]>('/v1/accounting/accounts', { query: { bookId: book!.id } }),
    enabled: !!book,
  });
  const list = accounts.data ?? [];
  const money = list.filter((a) => !a.isGroup && (a.subtype === 'cash' || a.subtype === 'bank'));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = {
      name, warehouseId, pricesIncludeVat, cashAccountId, roundTo, serviceChargePct, maxDiscountPct, receiptHeader: receiptHeader || null, receiptFooter: receiptFooter || null,
      paymentMethods: methods.map((m) => ({ ...m, accountId: m.kind === 'cash' || m.kind === 'account' ? null : m.accountId })), cashReasons: reasons, categoryIds,
    };
    if (register) await update.mutateAsync({ id: register.id, ...body, isActive });
    else await create.mutateAsync({ code, ...body });
    onClose();
  };
  const setMethod = (i: number, patch: Partial<MethodRow>) => setMethods((ms) => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={register ? `Register ${register.code}` : 'New register'} wide>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Code" required hint="On receipt numbers, e.g. GUL1"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} disabled={!!register} required /></Field>
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required /></Field>
            <Field label="Sells from store" required hint={register?.openShift ? 'Close the open shift to change it' : undefined}>
              <Select value={warehouseId} onValueChange={setWarehouseId} disabled={!!register?.openShift}
                options={(stores.data ?? []).filter((w) => w.isActive).map((w) => ({ value: w.id, label: w.name, hint: w.branchName ?? undefined }))} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Shelf prices"><Select value={pricesIncludeVat ? 'in' : 'out'} onValueChange={(v) => setPricesIncludeVat(v === 'in')} options={[{ value: 'in', label: 'Include VAT (shops)' }, { value: 'out', label: 'VAT added (restaurants)' }]} /></Field>
            <Field label="Round the bill to" hint="1 for whole taka; 0 for none"><Input inputMode="decimal" value={roundTo} onChange={(e) => setRoundTo(e.target.value)} /></Field>
            <Field label="Service charge %"><Input inputMode="decimal" value={serviceChargePct} onChange={(e) => setService(e.target.value)} /></Field>
            <Field label="Discount limit %" hint="Above it needs a manager"><Input inputMode="decimal" value={maxDiscountPct} onChange={(e) => setMaxDisc(e.target.value)} /></Field>
          </div>
          <Field label="Cash drawer account" hint={`Blank: the first cash account in ${book?.name ?? 'the books'}`}>
            <AccountPicker accounts={money} value={cashAccountId ?? undefined} onChange={setCashAccountId} placeholder="First cash account" />
          </Field>

          <fieldset>
            <legend className="text-sm font-medium">Sold here</legend>
            <p className="mb-2 text-xs text-muted-foreground">The categories on the till's screen, with everything under them. None chosen: every item with a price. A scan finds any item.</p>
            <div className="flex flex-wrap gap-2">
              {(cats.data ?? []).filter((c) => !c.parentId && c.isActive).map((c) => {
                const on = categoryIds.includes(c.id);
                return (
                  <button key={c.id} type="button" onClick={() => setCategoryIds((ids) => (on ? ids.filter((x) => x !== c.id) : [...ids, c.id]))}
                    className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${on ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted'}`}>
                    {c.effective?.color && <span className="size-2.5 rounded-full" style={{ background: c.effective.color }} />}{c.name}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Payment methods</legend>
            {methods.map((m, i) => (
              <div key={i} className="grid grid-cols-[6rem_1fr_10rem_1fr_auto] items-center gap-2">
                <Input value={m.code} onChange={(e) => setMethod(i, { code: e.target.value })} aria-label="Code" maxLength={20} />
                <Input value={m.label} onChange={(e) => setMethod(i, { label: e.target.value })} aria-label="Label" maxLength={40} />
                <Select value={m.kind} onValueChange={(v) => setMethod(i, { kind: v as PaymentKind })} options={PAYMENT_KINDS.map((k) => ({ value: k, label: PAYMENT_KIND_LABELS[k] }))} aria-label="Kind" />
                {m.kind === 'cash' ? <span className="text-xs text-muted-foreground">Into the cash drawer</span>
                  : m.kind === 'account' ? <span className="text-xs text-muted-foreground">To the customer's account</span>
                  : <AccountPicker accounts={money} value={m.accountId ?? undefined} onChange={(id) => setMethod(i, { accountId: id })} placeholder="Money goes to…" />}
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => setMethods((ms) => ms.filter((_, j) => j !== i))}><Trash2 /></Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setMethods((ms) => [...ms, { code: `m${ms.length + 1}`, label: '', kind: 'card', accountId: null }])}><Plus /> Payment method</Button>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Reasons for cash in or out</legend>
            {reasons.map((r, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                <Input value={r.label} placeholder="e.g. Petty expense" onChange={(e) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Reason" maxLength={40} />
                <AccountPicker accounts={list} value={r.accountId || undefined} onChange={(id) => setReasons((rs) => rs.map((x, j) => (j === i ? { ...x, accountId: id } : x)))} placeholder="Account on the other side" />
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => setReasons((rs) => rs.filter((_, j) => j !== i))}><Trash2 /></Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setReasons((rs) => [...rs, { label: '', accountId: '' }])}><Plus /> Reason</Button>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Receipt header" hint="Shop name, address, BIN"><Textarea rows={3} value={receiptHeader} onChange={(e) => setHeader(e.target.value)} maxLength={500} /></Field>
            <Field label="Receipt footer" hint="Thank-you line, return policy"><Textarea rows={3} value={receiptFooter} onChange={(e) => setFooter(e.target.value)} maxLength={500} /></Field>
          </div>
          {register && <label className="flex items-center gap-2 text-sm"><Switch checked={isActive} onCheckedChange={setActive} /> In use</label>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || update.isPending || !name || !warehouseId || (!register && !code)}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
