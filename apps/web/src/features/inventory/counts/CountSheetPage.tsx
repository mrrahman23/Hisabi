import { Decimal } from 'decimal.js';
import { ClipboardCheck, ListPlus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { SHORTAGE_AS, SHORTAGE_AS_LABELS, type ShortageAs } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { DateInput, fmtDate, money } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { type Item, type ItemUnit, type StockCount, useCount, useCreateCount, useDeleteCount, useItems, useStock, useUpdateCount, useWarehouses } from '../api';
import { docLabel, ItemPicker, qty, storeOptions, useDefaultStoreId, WithInventory } from '../shared';

const D = (v: Decimal.Value) => new Decimal(v || 0);
const today = () => new Date().toISOString().slice(0, 10);

export function CountSheetPage() {
  return <WithInventory><CountSheet /></WithInventory>;
}

function CountSheet() {
  const { id } = useParams();
  const count = useCount(id);
  if (id && count.isPending) return <Card><ListSkeleton /></Card>;
  if (id && count.isError) return <Card><ErrorState error={count.error} onRetry={() => void count.refetch()} /></Card>;
  if (count.data && count.data.status !== 'draft') return <CountResult count={count.data} />;
  return <Sheet key={count.data?.id ?? 'new'} draft={count.data} />;
}

/**
 * Units to count in: up to two of the item's own packs (case, bottle), biggest first, then the
 * smallest unit for the opened one (ml). Plain measures like l only fill in when there are no packs.
 */
function countUnits(item: Item): ItemUnit[] {
  const us = [...item.units].sort((a, b) => D(b.factor).cmp(D(a.factor)));
  if (us.length <= 3) return us;
  const smallest = us[us.length - 1]!;
  const packs = new Set(item.conversions.map((c) => c.unitId));
  const rest = us.slice(0, -1);
  const top = [...rest.filter((u) => packs.has(u.unitId)), ...rest.filter((u) => !packs.has(u.unitId))].slice(0, 2)
    .sort((a, b) => D(b.factor).cmp(D(a.factor)));
  return [...top, smallest];
}

interface Line { itemId: string; values: Record<string, string> }

function Sheet({ draft }: { draft: StockCount | undefined }) {
  const navigate = useNavigate();
  const stores = useWarehouses();
  const items = useItems();
  const canPost = useCan('inventory.count:post');
  const create = useCreateCount();
  const update = useUpdateCount();
  const del = useDeleteCount();
  const active = (stores.data ?? []).filter((s) => s.isActive);
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? '');
  const def = useDefaultStoreId(active);
  const store = warehouseId || def;
  const [date, setDate] = useState(draft?.date ?? today());
  const [shortageAs, setShortageAs] = useState<ShortageAs>(draft?.shortageAs ?? 'loss');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [category, setCategory] = useState<string | undefined>();
  const [lines, setLines] = useState<Line[]>(() =>
    (draft?.lines ?? []).map((l) => ({ itemId: l.itemId, values: Object.fromEntries(l.entries.map((e) => [e.unitId, D(e.qty).toString()])) })));
  const stock = useStock({ warehouseId: store || undefined, asOf: date || undefined, includeZero: true });
  const byItem = useMemo(() => new Map((items.data ?? []).map((i) => [i.id, i])), [items.data]);
  const stockOf = useMemo(() => new Map((stock.data?.rows ?? []).map((r) => [r.itemId, r])), [stock.data]);
  const draftExpected = useMemo(() => new Map((draft?.lines ?? []).map((l) => [l.itemId, l.expectedQty])), [draft]);
  const countable = (items.data ?? []).filter((i) => i.isActive && i.stockMode === 'stocked' && i.tracking !== 'serial');
  const categories = [...new Set(countable.map((i) => i.category).filter(Boolean))] as string[];

  const calc = (l: Line) => {
    const item = byItem.get(l.itemId);
    const filled = Object.values(l.values).some((v) => v.trim() !== '');
    const counted = item ? Object.entries(l.values).reduce((s, [u, v]) => s.plus(D(v.trim() || 0).times(item.units.find((x) => x.unitId === u)?.factor ?? 0)), D(0)) : D(0);
    const row = stockOf.get(l.itemId);
    const expected = D(row?.qty ?? draftExpected.get(l.itemId) ?? 0);
    const diff = counted.minus(expected);
    return { item, filled, counted, expected, diff, value: diff.times(row?.avgCost ?? 0) };
  };
  const calcs = lines.map(calc);
  const short = calcs.filter((c) => c.filled && c.diff.lt(0)).reduce((s, c) => s.plus(c.value.neg()), D(0));
  const excess = calcs.filter((c) => c.filled && c.diff.gt(0)).reduce((s, c) => s.plus(c.value), D(0));
  const filledCount = calcs.filter((c) => c.filled).length;

  const loadAll = () => {
    const have = new Set(lines.map((l) => l.itemId));
    const add = countable.filter((i) => !have.has(i.id) && (!category || i.category === category))
      .sort((a, b) => a.name.localeCompare(b.name)).map((i) => ({ itemId: i.id, values: {} }));
    setLines([...lines, ...add]);
  };
  const setVal = (idx: number, unitId: string, v: string) => setLines(lines.map((l, i) => (i === idx ? { ...l, values: { ...l.values, [unitId]: v } } : l)));

  const body = (post: boolean) => ({
    date, warehouseId: store, shortageAs, notes: notes || null, post,
    lines: lines.filter((_, i) => calcs[i]!.filled).map((l) => ({
      itemId: l.itemId,
      notes: null,
      entries: Object.entries(l.values).filter(([, v]) => v.trim() !== '').map(([unitId, v]) => ({ unitId, qty: v.trim() })),
    })),
  });
  const save = async (post: boolean) => {
    const r = draft ? await update.mutateAsync({ id: draft.id, ...body(post) }) : await create.mutateAsync(body(post));
    if (!draft || post) navigate(`/inventory/counts/${r.id}`, { replace: !draft });
  };
  const busy = create.isPending || update.isPending;

  if (items.isPending || stores.isPending) return <Card><ListSkeleton /></Card>;
  return (
    <>
      <PageHeader title={draft ? 'Count (draft)' : 'New stock count'} description="Enter what is on the shelf in any units. The difference with the books is posted when you post the count." />
      <Card className="mb-4">
        <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Store" required><Select value={store} onValueChange={setWarehouseId} options={storeOptions(active)} /></Field>
          <Field label="Date" required><DateInput value={date} onChange={setDate} /></Field>
          <Field label="Shortage counts as" hint="Bar daily register: sold. Kitchen: used. Otherwise: loss.">
            <Select value={shortageAs} onValueChange={(v) => setShortageAs(v as ShortageAs)} options={SHORTAGE_AS.map((s) => ({ value: s, label: SHORTAGE_AS_LABELS[s] }))} />
          </Field>
          <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Items" description={`${filledCount} of ${lines.length} counted. Leave an item blank to skip it; enter 0 if there is none.`}
          actions={
            <div className="flex flex-wrap gap-2">
              {categories.length > 0 && <Select value={category ?? '_'} onValueChange={(v) => setCategory(v === '_' ? undefined : v)} className="w-40" options={[{ value: '_', label: 'All categories' }, ...categories.map((c) => ({ value: c, label: c }))]} />}
              <Button variant="outline" size="sm" onClick={loadAll}><ListPlus /> Load items</Button>
            </div>
          } />
        {lines.length === 0 ? (
          <EmptyState icon={<ClipboardCheck />} title="No items on this count" description="Load every item of the store, or add them one by one below." />
        ) : (
          <ul className="divide-y">
            {lines.map((l, idx) => {
              const c = calcs[idx]!;
              if (!c.item) return null;
              const us = countUnits(c.item);
              return (
                <li key={l.itemId} className="grid gap-3 px-4 py-3 sm:px-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_10rem_auto] lg:items-center">
                  <div className="min-w-0">
                    <div className="font-medium">{c.item.name}</div>
                    <div className="text-xs text-muted-foreground">{c.item.code} · books: {qty(c.expected)} {c.item.baseUnitCode}</div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {us.map((u) => (
                      <label key={u.unitId} className="relative">
                        <Input inputMode="decimal" value={l.values[u.unitId] ?? ''} onChange={(e) => setVal(idx, u.unitId, e.target.value)} className="pr-12 text-right tabular" aria-label={`${c.item!.name} in ${u.code}`} />
                        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{u.code}</span>
                      </label>
                    ))}
                  </div>
                  <div className="text-sm tabular lg:text-right">
                    {c.filled ? (
                      <>
                        <div>{qty(c.counted)} {c.item.baseUnitCode}</div>
                        <div className={cn('text-xs', c.diff.lt(0) ? 'text-destructive' : c.diff.gt(0) ? 'text-success' : 'text-muted-foreground')}>
                          {c.diff.isZero() ? 'matches' : `${c.diff.gt(0) ? '+' : ''}${qty(c.diff)} ${c.item.baseUnitCode} · ${money(c.value.toFixed(2))}`}
                        </div>
                      </>
                    ) : <span className="text-xs text-muted-foreground">not counted</span>}
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${c.item.name}`} onClick={() => setLines(lines.filter((_, i) => i !== idx))}><Trash2 /></Button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="border-t px-4 py-3 sm:px-5">
          <ItemPicker items={countable.filter((i) => !lines.some((l) => l.itemId === i.id))} value={undefined} placeholder="Add an item…" className="w-full sm:w-80"
            onChange={(i) => setLines([...lines, { itemId: i.id, values: {} }])} />
          {(items.data ?? []).some((i) => i.tracking === 'serial') && <p className="mt-2 text-xs text-muted-foreground">Serial-numbered items are checked with the serial lookup, not counted here.</p>}
        </div>
      </Card>
      <Card className="mt-4">
        <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            Shortage <span className="font-medium tabular text-destructive">{money(short.toFixed(2))}</span>
            <span className="mx-2 text-muted-foreground">·</span>
            Excess <span className="font-medium tabular">{money(excess.toFixed(2))}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {draft && (
              <ConfirmDialog trigger={<Button variant="ghost">Delete draft</Button>} title="Delete this draft count?" confirmLabel="Delete" destructive
                onConfirm={async () => { await del.mutateAsync(draft.id); navigate('/inventory/counts'); }} />
            )}
            <Button variant="outline" loading={busy} disabled={!filledCount || !store} onClick={() => void save(false)}>Save draft</Button>
            {canPost && (
              <ConfirmDialog trigger={<Button disabled={!filledCount || !store || busy}>Save & post</Button>} title="Post this count?"
                description={`Shortage ${money(short.toFixed(2))} goes out as ${SHORTAGE_AS_LABELS[shortageAs].toLowerCase()}; excess ${money(excess.toFixed(2))} comes in as an adjustment. Values are estimates until posted.`}
                confirmLabel="Post" onConfirm={() => save(true)} />
            )}
          </div>
        </CardBody>
      </Card>
    </>
  );
}

function CountResult({ count }: { count: StockCount }) {
  return (
    <>
      <PageHeader title={count.number ?? 'Count'} description={`${count.warehouseName} · ${fmtDate(count.date)} · shortage as ${SHORTAGE_AS_LABELS[count.shortageAs].toLowerCase()}`}
        actions={<Badge tone={count.status === 'posted' ? 'success' : 'danger'}>{count.status === 'posted' ? 'Posted' : 'Cancelled'}</Badge>} />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4"><div className="text-xs text-muted-foreground">Shortage value</div><div className="text-xl font-semibold tabular text-destructive">{money(count.valueShort)}</div></Card>
        <Card className="p-4"><div className="text-xs text-muted-foreground">Excess value</div><div className="text-xl font-semibold tabular">{money(count.valueExcess)}</div></Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Documents</div>
          {count.documents.length ? count.documents.map((d) => (
            <Link key={d.id} to={`/inventory/documents/${d.id}`} className="block text-sm font-medium text-primary hover:underline">{d.number} · {docLabel(d.docType, d.purpose)}</Link>
          )) : <div className="text-sm">Nothing to post: everything matched</div>}
        </Card>
      </div>
      {count.notes && <p className="mb-4 text-sm text-muted-foreground">{count.notes}</p>}
      <Card>
        <div className="hidden border-b bg-muted/30 px-5 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_10rem_10rem_10rem]">
          <span>Item</span><span className="text-right">Books</span><span className="text-right">Counted</span><span className="text-right">Difference</span>
        </div>
        <ul className="divide-y">
          {count.lines.map((l) => {
            const diff = D(l.difference);
            return (
              <li key={l.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_10rem_10rem_10rem] sm:items-center sm:px-5">
                <div className="min-w-0">
                  <div className="font-medium">{l.itemName}</div>
                  <div className="text-xs text-muted-foreground">{l.itemCode} · counted {l.entries.length ? l.entries.map((e) => `${qty(e.qty)} ${e.unitCode}`).join(' + ') : '0'}</div>
                </div>
                <div className="text-sm tabular sm:text-right"><span className="text-xs text-muted-foreground sm:hidden">Books </span>{qty(l.expectedQty)} {l.baseUnitCode}</div>
                <div className="text-sm tabular sm:text-right"><span className="text-xs text-muted-foreground sm:hidden">Counted </span>{qty(l.countedQty)} {l.baseUnitCode}</div>
                <div className={cn('text-sm tabular sm:text-right', diff.lt(0) ? 'text-destructive' : diff.gt(0) ? 'text-success' : 'text-muted-foreground')}>
                  {diff.isZero() ? 'matches' : `${diff.gt(0) ? '+' : ''}${qty(diff)} ${l.baseUnitCode} · ${money(l.differenceValue)}`}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
