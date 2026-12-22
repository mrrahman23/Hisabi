import { Plus, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { WITHHOLDING_BASE_LABELS, WITHHOLDING_KIND_LABELS, WITHHOLDING_KINDS, type WithholdingBase, type WithholdingKind } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, Checkbox, DataTable, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { type Book, type WithholdingCode, useAccounts, useCreateWithholdingCode, useSaveWithholdingAccounts, useUpdateWithholdingCode, useWithholdingAccounts, useWithholdingCodes } from '../api';
import { AccountPicker, WithBook } from '../shared';

export function WithholdingCodesPage() {
  return <WithBook>{(book) => <Codes key={book.id} book={book} />}</WithBook>;
}

const SHORT: Record<WithholdingKind, string> = { vds: 'VDS', tds: 'TDS' };
const key = (c: string | null, k: WithholdingKind) => `${c ?? ''}|${k}`;

function Codes({ book }: { book: Book }) {
  const canManage = useCan('accounting.book:manage');
  const codes = useWithholdingCodes();
  const [editing, setEditing] = useState<WithholdingCode | 'new' | null>(null);
  return (
    <>
      <PageHeader
        title="Withholding (VDS & TDS)"
        description="VAT and income tax you deduct from supplier bills and pay to the government. Suppliers carry a default code; bill lines can change it. The starting rates are examples: check them against the current Finance Act and NBR orders."
        actions={canManage && <Button onClick={() => setEditing('new')}><Plus /> New code</Button>}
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
                  <div className="truncate text-xs text-muted-foreground">{[r.section, r.description].filter(Boolean).join(' · ')}</div>
                </div>
              ) },
              { key: 'kind', header: 'Kind', cell: (r) => <Badge tone={r.kind === 'vds' ? 'primary' : 'outline'}>{SHORT[r.kind]}</Badge> },
              { key: 'rate', header: 'Rate', numeric: true, cell: (r) => <span className="tabular">{r.rate}%</span> },
              { key: 'base', header: 'Of', hideOnMobile: true, cell: (r) => <span className="text-sm text-muted-foreground">{WITHHOLDING_BASE_LABELS[r.base]}</span> },
            ]}
          />
        )}
      </Card>
      <Accounts book={book} codes={codes.data ?? []} />
      {editing && <CodeDialog code={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function Accounts({ book, codes }: { book: Book; codes: WithholdingCode[] }) {
  const canManage = useCan('accounting.book:manage');
  const q = useWithholdingAccounts();
  const accounts = useAccounts();
  const save = useSaveWithholdingAccounts();
  const saved = useMemo(() => new Map((q.data?.cells ?? []).map((c) => [key(c.codeId, c.kind), c.accountId])), [q.data]);
  const [cells, setCells] = useState<Map<string, string | null>>(new Map());
  useEffect(() => setCells(new Map()), [q.data]);
  const value = (c: string | null, k: WithholdingKind) => (cells.has(key(c, k)) ? cells.get(key(c, k)) ?? undefined : saved.get(key(c, k)));
  const dirty = [...cells.entries()].filter(([k, v]) => (saved.get(k) ?? null) !== v);
  const usable = (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive && a.type === 'liability');
  const submit = () => save.mutate({ bookId: book.id, cells: dirty.map(([k, v]) => { const [c, kind] = k.split('|') as [string, WithholdingKind]; return { codeId: c || null, kind, accountId: v }; }) });
  const row = (label: React.ReactNode, c: string | null, k: WithholdingKind) => (
    <div key={key(c, k)} className="grid items-center gap-3 py-3 sm:grid-cols-[16rem_1fr]">
      <div className="text-sm">{label}</div>
      <div className="flex min-w-0 items-center gap-1">
        <AccountPicker accounts={usable} value={value(c, k)} onChange={(id) => setCells((m) => new Map(m).set(key(c, k), id))} disabled={!canManage}
          placeholder={c ? 'As the default' : 'Standard (2130 TDS / VDS Payable)'} />
        {value(c, k) && canManage && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => setCells((m) => new Map(m).set(key(c, k), null))}><X /></Button>}
      </div>
    </div>
  );
  return (
    <Card>
      <CardHeader
        title={`Withholding accounts in ${book.companyName ?? book.name}`}
        description="What is withheld is owed to the government until paid with a treasury challan. Give a code its own account only if it is paid or reported apart."
        actions={canManage && <Button size="sm" onClick={submit} disabled={!dirty.length} loading={save.isPending}>Save{dirty.length ? ` (${dirty.length})` : ''}</Button>}
      />
      {q.isPending || accounts.isPending ? <ListSkeleton /> : (
        <CardBody>
          <div className="divide-y">
            {WITHHOLDING_KINDS.flatMap((k) => [
              row(<span className="font-medium">{WITHHOLDING_KIND_LABELS[k]}: default</span>, null, k),
              ...codes.filter((c) => c.kind === k && (c.isActive || saved.has(key(c.id, k)))).map((c) => row(<>{c.name} <span className="text-xs text-muted-foreground">{c.code}</span></>, c.id, k)),
            ])}
          </div>
        </CardBody>
      )}
    </Card>
  );
}

function CodeDialog({ code: w, onClose }: { code: WithholdingCode | null; onClose: () => void }) {
  const create = useCreateWithholdingCode();
  const update = useUpdateWithholdingCode();
  const [code, setCode] = useState(w?.code ?? '');
  const [name, setName] = useState(w?.name ?? '');
  const [kind, setKind] = useState<WithholdingKind>(w?.kind ?? 'tds');
  const [rate, setRate] = useState(w?.rate ?? '');
  const [base, setBase] = useState<WithholdingBase>(w?.base ?? 'net');
  const [section, setSection] = useState(w?.section ?? '');
  const [description, setDescription] = useState(w?.description ?? '');
  const [isActive, setIsActive] = useState(w?.isActive ?? true);
  const [tried, setTried] = useState(false);
  const errors = {
    code: !w && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,19}$/.test(code) ? 'Letters, digits, dot or dash' : undefined,
    name: !name.trim() ? 'Required' : undefined,
    rate: !/^\d{1,3}(\.\d{1,4})?$/.test(rate) || Number(rate) > 100 ? 'A percent, e.g. 5 or 7.5' : undefined,
    base: kind === 'tds' && base === 'vat' ? 'Income tax is withheld from the value' : undefined,
  };
  const submit = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = { name: name.trim(), rate, base, section: section.trim() || null, description: description.trim() || null };
    if (w) update.mutate({ id: w.id, ...body, isActive }, { onSuccess: onClose });
    else create.mutate({ code: code.trim().toUpperCase(), kind, ...body }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={w ? `Edit ${w.code}` : 'New withholding code'} description="VDS is never more than the VAT on the bill line.">
        <div className="grid gap-4">
          <div className="grid grid-cols-[8rem_1fr] gap-3">
            <Field label="Code" required error={tried ? errors.code : undefined}><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!w} placeholder="TDS-SUP" autoFocus={!w} /></Field>
            <Field label="Name" required error={tried ? errors.name : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. TDS on supply 5%" /></Field>
          </div>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <Field label="Kind"><Select value={kind} onValueChange={(v) => setKind(v as WithholdingKind)} disabled={!!w} options={WITHHOLDING_KINDS.map((k) => ({ value: k, label: WITHHOLDING_KIND_LABELS[k] }))} /></Field>
            <Field label="Rate %" error={tried ? errors.rate : undefined}><Input value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" /></Field>
          </div>
          <Field label="Rate applies to" error={tried ? errors.base : undefined}>
            <Select value={base} onValueChange={(v) => setBase(v as WithholdingBase)} options={(Object.keys(WITHHOLDING_BASE_LABELS) as WithholdingBase[]).filter((b) => kind === 'vds' || b !== 'vat').map((b) => ({ value: b, label: WITHHOLDING_BASE_LABELS[b] }))} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Section" hint="Printed on certificates"><Input value={section} onChange={(e) => setSection(e.target.value)} placeholder="ITA 2023 s.89" /></Field>
            <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" /></Field>
          </div>
          {w && <label className="flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active</label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending}>{w ? 'Save' : 'Add code'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
