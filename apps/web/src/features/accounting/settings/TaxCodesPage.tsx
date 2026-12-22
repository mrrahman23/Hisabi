import { Plus, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { TAX_KIND_LABELS, TAX_ROLE_LABELS, TAX_ROLES, type TaxKind, type TaxRole } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, Checkbox, DataTable, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { type Book, type TaxCode, useAccounts, useCreateTaxCode, useFillTaxAccounts, useSaveTaxAccounts, useTaxAccounts, useTaxCodes, useUpdateTaxCode } from '../api';
import { AccountPicker, WithBook } from '../shared';

export function TaxCodesPage() {
  return <WithBook>{(book) => <TaxCodes key={book.id} book={book} />}</WithBook>;
}

const NO_RATE: TaxKind[] = ['zero', 'exempt', 'out_of_scope'];
const key = (t: string | null, r: TaxRole) => `${t ?? ''}|${r}`;

function TaxCodes({ book }: { book: Book }) {
  const canManage = useCan('accounting.book:manage');
  const codes = useTaxCodes();
  const [editing, setEditing] = useState<TaxCode | 'new' | null>(null);
  return (
    <>
      <PageHeader
        title="VAT codes"
        description="The rates sales and purchases are taxed at. Categories, items and customers pick a code; each code posts to the VAT accounts below."
        actions={canManage && <Button onClick={() => setEditing('new')}><Plus /> New VAT code</Button>}
      />
      <Card className="mb-4">
        {codes.isPending ? <ListSkeleton /> : codes.isError ? <ErrorState error={codes.error} onRetry={() => void codes.refetch()} /> : (
          <DataTable
            rows={codes.data}
            rowKey={(r) => r.id}
            onRowClick={canManage ? (r) => setEditing(r) : undefined}
            columns={[
              { key: 'code', header: 'Code', cell: (r) => <span className="font-medium tabular">{r.code}</span> },
              { key: 'name', header: 'Name', cell: (r) => (
                <div className="min-w-0">
                  <div>{r.name} {!r.isActive && <Badge tone="outline">Inactive</Badge>}</div>
                  {r.description && <div className="truncate text-xs text-muted-foreground">{r.description}</div>}
                </div>
              ) },
              { key: 'kind', header: 'Kind', hideOnMobile: true, cell: (r) => <Badge tone={r.kind === 'standard' ? 'primary' : 'outline'}>{TAX_KIND_LABELS[r.kind]}</Badge> },
              { key: 'rate', header: 'Rate', numeric: true, cell: (r) => <span className="tabular">{r.rate}%</span> },
            ]}
          />
        )}
      </Card>
      <TaxAccounts book={book} codes={codes.data ?? []} />
      {editing && <TaxDialog tax={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function TaxAccounts({ book, codes }: { book: Book; codes: TaxCode[] }) {
  const canManage = useCan('accounting.book:manage');
  const q = useTaxAccounts();
  const accounts = useAccounts();
  const save = useSaveTaxAccounts();
  const fill = useFillTaxAccounts();
  const saved = useMemo(() => new Map((q.data?.cells ?? []).map((c) => [key(c.taxCodeId, c.role), c.accountId])), [q.data]);
  const [cells, setCells] = useState<Map<string, string | null>>(new Map());
  useEffect(() => setCells(new Map()), [q.data]);
  const value = (t: string | null, r: TaxRole) => (cells.has(key(t, r)) ? cells.get(key(t, r)) ?? undefined : saved.get(key(t, r)));
  const set = (t: string | null, r: TaxRole, id: string | null) => setCells((m) => new Map(m).set(key(t, r), id));
  const dirty = [...cells.entries()].filter(([k, v]) => (saved.get(k) ?? null) !== v);
  const byId = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const usable = (r: TaxRole) => (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive && a.type === (r === 'output' ? 'liability' : 'asset'));
  const submit = () => save.mutate({ bookId: book.id, cells: dirty.map(([k, v]) => { const [t, r] = k.split('|') as [string, TaxRole]; return { taxCodeId: t || null, role: r, accountId: v }; }) });
  const picker = (t: string | null, r: TaxRole) => {
    const v = value(t, r);
    const fb = t ? value(null, r) : undefined;
    const fbAcc = fb ? byId.get(fb) : undefined;
    return (
      <div className="flex min-w-0 items-center gap-1">
        <AccountPicker accounts={usable(r)} value={v} onChange={(id) => set(t, r, id)} disabled={!canManage}
          placeholder={t ? `As default${fbAcc ? `: ${fbAcc.code} ${fbAcc.name}` : ''}` : `Standard (${r === 'output' ? '2120' : '1160'})`} />
        {v && canManage && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => set(t, r, null)}><X /></Button>}
      </div>
    );
  };
  const taxed = codes.filter((c) => !NO_RATE.includes(c.kind) && (c.isActive || TAX_ROLES.some((r) => saved.has(key(c.id, r)))));
  return (
    <Card>
      <CardHeader
        title={`VAT accounts in ${book.companyName ?? book.name}`}
        description="Output VAT on sales and input VAT on purchases. A code left blank uses the book default; set a code's own account only if it is reported separately."
        actions={canManage && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => fill.mutate()} loading={fill.isPending}><Sparkles /> Fill standard</Button>
            <Button size="sm" onClick={submit} disabled={!dirty.length} loading={save.isPending}>Save{dirty.length ? ` (${dirty.length})` : ''}</Button>
          </div>
        )}
      />
      {q.isPending || accounts.isPending ? <ListSkeleton /> : (
        <CardBody>
          <div className="divide-y">
            <div className="hidden gap-3 pb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground sm:grid sm:grid-cols-[12rem_1fr_1fr]">
              <span /> {TAX_ROLES.map((r) => <span key={r}>{TAX_ROLE_LABELS[r]}</span>)}
            </div>
            {[null, ...taxed].map((c) => (
              <div key={c?.id ?? 'default'} className="grid items-center gap-3 py-3 sm:grid-cols-[12rem_1fr_1fr]">
                <div className="text-sm">{c ? <>{c.name} <span className="text-xs text-muted-foreground">{c.code}</span></> : <span className="font-medium">Book default</span>}</div>
                {TAX_ROLES.map((r) => <div key={r}><div className="mb-1 text-xs text-muted-foreground sm:hidden">{TAX_ROLE_LABELS[r]}</div>{picker(c?.id ?? null, r)}</div>)}
              </div>
            ))}
          </div>
        </CardBody>
      )}
    </Card>
  );
}

function TaxDialog({ tax, onClose }: { tax: TaxCode | null; onClose: () => void }) {
  const create = useCreateTaxCode();
  const update = useUpdateTaxCode();
  const [code, setCode] = useState(tax?.code ?? '');
  const [name, setName] = useState(tax?.name ?? '');
  const [kind, setKind] = useState<TaxKind>(tax?.kind ?? 'standard');
  const [rate, setRate] = useState(tax?.rate ?? '15');
  const [description, setDescription] = useState(tax?.description ?? '');
  const [sort, setSort] = useState(String(tax?.sort ?? 0));
  const [isActive, setIsActive] = useState(tax?.isActive ?? true);
  const [tried, setTried] = useState(false);
  const noRate = NO_RATE.includes(kind);
  const errors = {
    code: !tax && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/.test(code) ? 'Letters, digits, dot or dash' : undefined,
    name: !name.trim() ? 'Required' : undefined,
    rate: !noRate && !/^\d{1,2}(\.\d{1,4})?$/.test(rate) ? 'A percent, e.g. 15 or 7.5' : undefined,
  };
  const submit = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = { name: name.trim(), kind, rate: noRate ? '0' : rate, description: description.trim() || null, sort: Number(sort) || 0 };
    if (tax) update.mutate({ id: tax.id, ...body, isActive }, { onSuccess: onClose });
    else create.mutate({ code: code.trim().toUpperCase(), ...body }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tax ? `Edit ${tax.code}` : 'New VAT code'} description="A rate and how it is reported. Zero-rated, exempt and outside-VAT codes carry no VAT.">
        <div className="grid gap-4">
          <div className="grid grid-cols-[8rem_1fr] gap-3">
            <Field label="Code" required error={tried ? errors.code : undefined}><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!tax} placeholder="STD15" autoFocus={!tax} /></Field>
            <Field label="Name" required error={tried ? errors.name : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Standard 15%" /></Field>
          </div>
          <div className="grid grid-cols-[1fr_8rem] gap-3">
            <Field label="Kind"><Select value={kind} onValueChange={(v) => setKind(v as TaxKind)} options={(Object.keys(TAX_KIND_LABELS) as TaxKind[]).map((k) => ({ value: k, label: TAX_KIND_LABELS[k] }))} /></Field>
            <Field label="Rate %" error={tried ? errors.rate : undefined}><Input value={noRate ? '0' : rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" disabled={noRate} /></Field>
          </div>
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" /></Field>
            <Field label="Order"><Input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} /></Field>
          </div>
          {tax && <label className="flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active</label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending}>{tax ? 'Save' : 'Add code'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
