import { LayoutGrid } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Card, Checkbox, DataToolbar, EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { DateInput, money } from '@/features/accounting/shared';
import { useStockMatrix, useWarehouses } from '../api';
import { qty, StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

export function MatrixPage() {
  return <WithInventory><Matrix /></WithInventory>;
}

function Matrix() {
  const stores = useWarehouses();
  const [raw, setRaw] = useState<string | undefined>();
  const [store, setStore] = useScopedStore(raw, stores.data, setRaw);
  const [search, setSearch] = useState('');
  const [asOf, setAsOf] = useState('');
  const [zero, setZero] = useState(false);
  const q = useStockMatrix({ ...storeScope(store), search: search || undefined, asOf: asOf || undefined, includeZero: zero });
  const info = useMemo(() => new Map((stores.data ?? []).map((s) => [s.id, s])), [stores.data]);

  // columns grouped by company › branch
  const groups = useMemo(() => {
    const cols = q.data?.stores ?? [];
    const multiCompany = new Set(cols.map((c) => c.companyId)).size > 1;
    const map = new Map<string, { key: string; label: string; stores: typeof cols }>();
    for (const c of cols) {
      const w = info.get(c.id);
      const label = [multiCompany ? w?.companyName : null, w?.branchName ?? 'No branch'].filter(Boolean).join(' › ');
      const key = c.branchId ?? '_';
      map.set(key, { key, label, stores: [...(map.get(key)?.stores ?? []), c] });
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [q.data, info]);
  const columns = groups.flatMap((g) => g.stores);
  const total = (q.data?.rows ?? []).reduce((s, r) => s + Number(r.totalValue), 0);

  return (
    <>
      <PageHeader title="Stock by location" description="Every item in every store, grouped by branch. Stock on its way to a store is shown under it." />
      <Card>
        <DataToolbar search={search} onSearch={setSearch} placeholder="Search items…">
          <StoreFilter stores={stores.data} value={store} onChange={setStore} />
          <DateInput value={asOf} onChange={setAsOf} aria-label="As at date" />
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={zero} onCheckedChange={(v) => setZero(v === true)} /> Show zero</label>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !q.data.rows.length ? (
          <EmptyState icon={<LayoutGrid />} title="No stock" description={search ? 'Nothing matches.' : 'Stock appears here once it is received.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="sticky left-0 z-10 bg-muted px-4 py-2" />
                  {groups.map((g) => <th key={g.key} colSpan={g.stores.length} className="border-l px-3 py-2 text-center font-medium">{g.label}</th>)}
                  <th className="border-l px-3 py-2" colSpan={2} />
                </tr>
                <tr className="border-b bg-muted/50 text-xs text-muted-foreground">
                  <th className="sticky left-0 z-10 bg-muted px-4 py-2 text-left font-medium uppercase tracking-wide">Item</th>
                  {columns.map((c) => <th key={c.id} className="border-l px-3 py-2 text-right font-medium whitespace-nowrap">{c.name}</th>)}
                  <th className="border-l px-3 py-2 text-right font-medium uppercase tracking-wide">Total</th>
                  <th className="px-3 py-2 text-right font-medium uppercase tracking-wide">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {q.data.rows.map((r) => (
                  <tr key={r.itemId}>
                    <td className="sticky left-0 z-10 bg-card px-4 py-2">
                      <div className="font-medium whitespace-nowrap">{r.name}</div>
                      <div className="text-xs text-muted-foreground">{r.code} · {r.baseUnitCode}</div>
                    </td>
                    {columns.map((c) => {
                      const cell = r.cells[c.id];
                      return (
                        <td key={c.id} className="border-l px-3 py-2 text-right tabular whitespace-nowrap">
                          {cell && Number(cell.qty) ? qty(cell.qty) : <span className="text-muted-foreground">—</span>}
                          {cell && Number(cell.inTransit) > 0 && <div className="text-xs text-muted-foreground">+{qty(cell.inTransit)} coming</div>}
                        </td>
                      );
                    })}
                    <td className="border-l px-3 py-2 text-right font-medium tabular whitespace-nowrap">{qty(r.total)}</td>
                    <td className="px-3 py-2 text-right tabular whitespace-nowrap">{money(r.totalValue, { zeroAsDash: true })}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t bg-muted/30 font-medium">
                  <td className="sticky left-0 z-10 bg-muted px-4 py-2">Total value</td>
                  <td colSpan={columns.length + 1} />
                  <td className="px-3 py-2 text-right tabular">{money(total.toFixed(2))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
