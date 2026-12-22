import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Button, Card, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Textarea } from '@/components/ui';
import { DateInput } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { type Item, type StockRequest, useCreateRequest, useItems, useRequest, useStock, useUpdateRequest, useWarehouses, type Warehouse } from '../api';
import { ItemPicker, qty, storeOptions, useDefaultStoreId, WithInventory } from '../shared';

/** Router state from the reorder page: request these for that store. */
export interface RequestPrefill { prefill?: { warehouseId: string; lines: { itemId: string; unitId: string; qty: string | null }[] } }

const today = () => new Date().toISOString().slice(0, 10);
let seq = 1;
interface Line { key: number; itemId: string; unitId: string; qty: string; notes: string }
const blank = (): Line => ({ key: seq++, itemId: '', unitId: '', qty: '', notes: '' });

export function RequestEditorPage() {
  return <WithInventory><Loader /></WithInventory>;
}

function Loader() {
  const { id } = useParams();
  const req = useRequest(id);
  const items = useItems();
  const stores = useWarehouses();
  if ((id && req.isPending) || items.isPending || stores.isPending) return <Card><ListSkeleton /></Card>;
  if (req.isError || items.isError || stores.isError) return <Card><ErrorState error={req.error ?? items.error ?? stores.error} /></Card>;
  if (req.data && req.data.status !== 'draft') return <Card><EmptyState title="Only drafts can be edited" /></Card>;
  const active = stores.data.filter((s) => s.isActive);
  if (active.length < 2) return <Card><EmptyState title="Only one store" description="Requests go from one store to another. Add a second location that holds stock under Administration › Organization." /></Card>;
  return <Editor draft={req.data} items={items.data} stores={active} />;
}

function Editor({ draft, items, stores }: { draft: StockRequest | undefined; items: Item[]; stores: Warehouse[] }) {
  const navigate = useNavigate();
  const prefill = (useLocation().state as RequestPrefill | null)?.prefill;
  const create = useCreateRequest();
  const update = useUpdateRequest();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const def = stores.find((s) => s.isDefault) ?? stores[0]!;
  const scopedDef = useDefaultStoreId(stores);
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? prefill?.warehouseId ?? (scopedDef !== def.id ? scopedDef : stores.find((s) => s.id !== def.id)?.id) ?? '');
  // ask the default (central) store unless that is the asking store
  const [fromId, setFromId] = useState(draft?.fromWarehouseId ?? (def.id !== warehouseId ? def.id : stores.find((s) => s.id !== warehouseId)?.id ?? ''));
  const [date, setDate] = useState(draft?.date ?? today());
  const [neededBy, setNeededBy] = useState(draft?.neededBy ?? '');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => draft?.lines.map((l) => ({ key: seq++, itemId: l.itemId, unitId: l.unitId, qty: l.qty, notes: l.notes ?? '' }))
    ?? prefill?.lines.map((l) => ({ key: seq++, itemId: l.itemId, unitId: l.unitId, qty: l.qty ?? '', notes: '' }))
    ?? [blank()]);
  const theirs = useStock({ warehouseId: fromId });
  const mine = useStock({ warehouseId });
  const have = (rows: { itemId: string; qty: string }[] | undefined) => new Map((rows ?? []).map((r) => [r.itemId, r.qty]));
  const there = have(theirs.data?.rows);
  const here = have(mine.data?.rows);
  const setLine = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const filled = lines.filter((l) => l.itemId && Number(l.qty) > 0);
  const save = (submit: boolean) => {
    const body = { date, neededBy: neededBy || null, warehouseId, fromWarehouseId: fromId, notes: notes || null, submit, lines: filled.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, notes: l.notes || null })) };
    const done = (r: StockRequest) => navigate(`/inventory/requests/${r.id}`, { replace: true });
    if (draft) update.mutate({ id: draft.id, ...body }, { onSuccess: done });
    else create.mutate(body, { onSuccess: done });
  };
  const opts = storeOptions(stores);
  return (
    <>
      <PageHeader title={draft ? 'Edit request' : 'Request stock'} description="Ask another store for what you need. They send it with a transfer; you receive it when it arrives." />
      <Card className="p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Store that needs it" required><Select value={warehouseId} onValueChange={(v) => { setWarehouseId(v); if (v === fromId) setFromId(stores.find((s) => s.id !== v)?.id ?? ''); }} options={opts} /></Field>
          <Field label="Ask" required><Select value={fromId} onValueChange={setFromId} options={opts.filter((o) => o.value !== warehouseId)} /></Field>
          <Field label="Date" required><DateInput value={date} onChange={setDate} /></Field>
          <Field label="Needed by"><DateInput value={neededBy} onChange={setNeededBy} /></Field>
        </div>
      </Card>
      <Card className="mt-4">
        <ul className="divide-y">
          {lines.map((l, n) => {
            const item = byId.get(l.itemId);
            return (
              <li key={l.key} className="grid grid-cols-[minmax(0,1fr)_7rem_2.25rem] items-start gap-2 px-4 py-3 sm:px-5 md:grid-cols-[1.5rem_minmax(0,1fr)_8rem_8rem_2rem]">
                <span className="hidden pt-2.5 text-sm text-muted-foreground md:block">{n + 1}</span>
                <div className="col-span-3 min-w-0 md:col-span-1">
                  <ItemPicker items={items} value={l.itemId} onChange={(i) => setLine(l.key, { itemId: i.id, unitId: i.purchaseUnitId ?? i.baseUnitId })} />
                  {item && (
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
                      <span>Here: <span className="tabular">{qty(here.get(item.id) ?? 0)} {item.baseUnitCode}</span></span>
                      <span>At {stores.find((s) => s.id === fromId)?.name}: <span className={cn('tabular', Number(there.get(item.id) ?? 0) <= 0 && 'text-destructive')}>{qty(there.get(item.id) ?? 0)} {item.baseUnitCode}</span></span>
                    </div>
                  )}
                </div>
                <Input inputMode="decimal" placeholder="Qty" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-label="Quantity" className="tabular" />
                <Select value={l.unitId} onValueChange={(v) => setLine(l.key, { unitId: v })} placeholder="unit" aria-label="Unit"
                  options={(item?.units ?? []).map((u) => ({ value: u.unitId, label: u.code }))} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove line" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blank()]))}><Trash2 /></Button>
              </li>
            );
          })}
        </ul>
        <div className="border-t px-4 py-3 sm:px-5"><Button type="button" variant="ghost" onClick={() => setLines((ls) => [...ls, blank()])}><Plus /> Add item</Button></div>
      </Card>
      <Card className="mt-4 flex flex-col gap-4 p-4 sm:flex-row sm:items-end sm:justify-between sm:p-5">
        <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="sm:w-96" /></Field>
        <div className="flex gap-2">
          <Button variant="outline" disabled={!filled.length || !fromId || create.isPending || update.isPending} onClick={() => save(false)}>Save draft</Button>
          <Button disabled={!filled.length || !fromId} loading={create.isPending || update.isPending} onClick={() => save(true)}>Send request</Button>
        </div>
      </Card>
    </>
  );
}
