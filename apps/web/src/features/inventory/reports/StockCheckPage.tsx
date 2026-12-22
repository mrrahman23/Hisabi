import { Check, Minus, PackageSearch, X } from 'lucide-react';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { ScanInput } from '@/components/scanner';
import { Badge, Card, CardBody, CardHeader, EmptyState, ErrorState, Field, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type StockCheck, useStockCheck, useWarehouses } from '../api';
import { fmtDate } from '@/features/accounting/shared';
import { qty, storeOptions, useDefaultStoreId, WithInventory } from '../shared';

export function StockCheckPage() {
  return <WithInventory><StockChecker /></WithInventory>;
}

/**
 * Scan an item (USB scanner, camera or typing) to see what this store has, what the other stores
 * have, and, for a size or colour, the other sizes and colours of the same product.
 */
function StockChecker() {
  const [params, setParams] = useSearchParams();
  const stores = useWarehouses();
  const fallback = useDefaultStoreId(stores.data, 'inventory.report:read');
  const warehouseId = params.get('store') ?? fallback;
  const code = params.get('code') ?? undefined;
  const itemId = params.get('item') ?? undefined;
  const q = useStockCheck({ code: itemId ? undefined : code, itemId, warehouseId: warehouseId || undefined });
  const go = (p: { code?: string; item?: string; store?: string }) => {
    const next = new URLSearchParams();
    const store = p.store ?? params.get('store');
    if (store) next.set('store', store);
    if (p.code) next.set('code', p.code);
    if (p.item) next.set('item', p.item);
    if (!p.code && !p.item && (code || itemId) && p.store) { if (code) next.set('code', code); if (itemId) next.set('item', itemId); }
    setParams(next, { replace: !p.code && !p.item });
  };

  return (
    <>
      <PageHeader title="Stock checker" description="Scan an item to see its stock here and in other stores, with its other sizes and colours." />
      <Card className="mb-4">
        <CardBody className="grid gap-3 sm:grid-cols-[1fr_16rem] sm:items-end">
          <Field label="Item"><ScanInput onCode={(c) => go({ code: c })} keepFocus /></Field>
          <Field label="I am in">
            <Select value={warehouseId} onValueChange={(v) => go({ store: v })} options={storeOptions((stores.data ?? []).filter((s) => s.isActive))} placeholder="Store" />
          </Field>
        </CardBody>
      </Card>
      {!code && !itemId ? (
        <Card><EmptyState icon={<PackageSearch />} title="Scan or type a barcode" description="Works with a USB or Bluetooth scanner, the camera on a phone, or the item code." /></Card>
      ) : q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? (
        <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : <Result data={q.data} onPick={(id) => go({ item: id })} />}
    </>
  );
}

function Result({ data, onPick }: { data: StockCheck; onPick: (itemId: string) => void }) {
  const { item, product, stores, lots } = data;
  const here = stores.find((s) => s.here);
  const hereQty = here && typeof here.qty[item.id] === 'string' ? (here.qty[item.id] as string) : null;
  const unit = item.baseUnitCode;
  const storeName = new Map(stores.map((s) => [s.warehouseId, s.name]));
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-4">
        <Card>
          <CardBody className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-lg font-semibold">{item.name}</div>
              <div className="text-sm text-muted-foreground">{item.code}{item.barcode ? ` · ${item.barcode}` : ''}{data.scanned.qty ? ` · scanned code means ${qty(data.scanned.qty)} pack` : ''}</div>
              {item.salePrice && <div className="mt-1 text-sm">Price <b className="tabular">{formatMoney(item.salePrice, { grouping: 'lakh' })}</b></div>}
            </div>
            {!item.isProduct && (
              <div className="text-right">
                <div className="text-xs uppercase tracking-wide text-muted-foreground">{here ? `In ${here.name}` : 'Here'}</div>
                <div className={cn('text-3xl font-semibold tabular', hereQty !== null && Number(hereQty) <= 0 && 'text-destructive')}>{hereQty === null ? '—' : `${qty(hereQty)} ${unit}`}</div>
              </div>
            )}
          </CardBody>
        </Card>
        {product && <VariantGrid data={data} onPick={onPick} />}
        <Card>
          <CardHeader title={product ? 'By store, every size and colour' : 'By store'} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2">Store</th>
                  {!item.isProduct && <th className="px-3 py-2 text-right">{product ? 'This one' : 'In stock'}</th>}
                  {product && <th className="px-3 py-2 text-right">All sizes / colours</th>}
                  <th className="px-4 py-2 text-right">On its way</th>
                </tr>
              </thead>
              <tbody>
                {stores.map((s) => {
                  const all = Object.values(s.qty);
                  const total = s.visible ? all.reduce<number>((n, v) => n + Number(v), 0) : null;
                  return (
                    <tr key={s.warehouseId} className={cn('border-b', s.here && 'bg-primary/5')}>
                      <td className="px-4 py-2">
                        <div className="font-medium">{s.name} {s.here && <Badge tone="primary">Here</Badge>}</div>
                        <div className="text-xs text-muted-foreground">{[s.companyName, s.branchName].filter(Boolean).join(' › ')}</div>
                      </td>
                      {!item.isProduct && <td className="px-3 py-2 text-right"><Amount v={s.qty[item.id]} unit={unit} /></td>}
                      {product && <td className="px-3 py-2 text-right">{total === null ? <Amount v={all.some((v) => v === true)} unit={unit} /> : <span className="tabular">{qty(total)} {unit}</span>}</td>}
                      <td className="px-4 py-2 text-right text-muted-foreground tabular">{s.incoming && Number(s.incoming) > 0 ? `${qty(s.incoming)} ${unit}` : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {stores.some((s) => !s.visible) && <p className="px-4 py-2 text-xs text-muted-foreground">Stores outside your access show only whether they have it.</p>}
        </Card>
      </div>
      {lots.length > 0 && (
        <Card className="self-start">
          <CardHeader title={item.tracking === 'serial' ? 'Serial numbers' : 'Batches'} />
          <ul className="divide-y text-sm">
            {lots.map((l, i) => (
              <li key={i} className="flex items-center justify-between gap-3 px-4 py-2">
                <div className="min-w-0">
                  <div className="font-medium">{l.serialNo ?? l.batchNo ?? 'No batch'}</div>
                  <div className="text-xs text-muted-foreground">{storeName.get(l.warehouseId)}{l.expiryDate ? ` · expires ${fmtDate(l.expiryDate)}` : ''}</div>
                </div>
                {l.expired ? <Badge tone="danger">Expired</Badge> : <span className="tabular">{qty(l.qty)} {unit}</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Amount({ v, unit }: { v: string | boolean | undefined; unit: string }) {
  if (v === true) return <span className="inline-flex items-center gap-1 text-success"><Check className="size-4" /> In stock</span>;
  if (v === false || v === undefined) return <span className="inline-flex items-center gap-1 text-muted-foreground"><X className="size-4" /> None</span>;
  return <span className={cn('tabular', Number(v) <= 0 && 'text-muted-foreground')}>{qty(v)} {unit}</span>;
}

/**
 * Sizes × colours: each cell is one variant with what this store has (large) and what the stores you
 * can see have together (small). A third option splits the grid into one per value.
 */
function VariantGrid({ data, onPick }: { data: StockCheck; onPick: (itemId: string) => void }) {
  const { product, variants, item } = data;
  const options = product!.options;
  const [rowOpt, colOpt, splitOpt] = options;
  const byKey = useMemo(() => new Map(variants.map((v) => [options.map((o) => v.values?.[o.name] ?? '').join('\u0001'), v])), [variants, options]);
  const groups = splitOpt ? splitOpt.values : [null];
  const hasHere = variants.some((v) => v.here !== null);
  return (
    <Card>
      <CardHeader title={`${product!.name}: other ${options.map((o) => o.name.toLowerCase()).join(' and ')}`} description={hasHere ? 'Large: this store. Small: all the stores you can see.' : 'All the stores you can see.'} />
      <div className="space-y-4 overflow-x-auto p-4">
        {groups.map((g) => (
          <div key={g ?? '_'}>
            {g && <div className="mb-1 text-sm font-medium">{splitOpt!.name}: {g}</div>}
            <table className="text-sm">
              {colOpt && (
                <thead>
                  <tr>
                    <th className="px-2 py-1 text-left text-xs text-muted-foreground">{rowOpt!.name} \ {colOpt.name}</th>
                    {colOpt.values.map((c) => <th key={c} className="px-2 py-1 text-center text-xs font-medium">{c}</th>)}
                  </tr>
                </thead>
              )}
              <tbody>
                {rowOpt!.values.map((r) => (
                  <tr key={r}>
                    <th className="px-2 py-1 text-left text-xs font-medium">{r}</th>
                    {(colOpt ? colOpt.values : [null]).map((c) => {
                      const key = [r, ...(colOpt ? [c] : []), ...(g ? [g] : [])].join('\u0001');
                      const v = byKey.get(key);
                      if (!v) return <td key={c ?? '_'} className="p-1"><div className="flex h-16 w-20 items-center justify-center rounded-md border border-dashed text-muted-foreground"><Minus className="size-4" /></div></td>;
                      const mine = v.here === null ? Number(v.total) : Number(v.here);
                      const tone = mine > 0 ? 'border-success/40 bg-success/10' : Number(v.total) > 0 || v.elsewhere ? 'border-warning/50 bg-warning/10' : 'bg-muted/40';
                      return (
                        <td key={c ?? '_'} className="p-1">
                          <button type="button" onClick={() => onPick(v.itemId)} title={`${v.name} (${v.code})`}
                            className={cn('flex h-16 w-20 flex-col items-center justify-center rounded-md border text-center transition hover:ring-2 hover:ring-primary/40', tone, v.itemId === item.id && 'ring-2 ring-primary', !v.isActive && 'opacity-50')}>
                            <span className="text-base font-semibold tabular">{qty(mine)}</span>
                            {v.here !== null && <span className="text-[11px] text-muted-foreground tabular">all {qty(v.total)}{v.elsewhere ? '+' : ''}</span>}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Amber: none here, but another store has it{variants.some((v) => v.elsewhere) ? ' (+ means stores outside your access have some too)' : ''}. Tap a cell to check that one.</p>
      </div>
    </Card>
  );
}
