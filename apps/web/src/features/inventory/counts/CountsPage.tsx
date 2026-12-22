import { ClipboardCheck, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { SHORTAGE_AS_LABELS } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, DataTable, DataToolbar, EmptyState, ErrorState, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { fmtDate, money } from '@/features/accounting/shared';
import { useCounts, useWarehouses } from '../api';
import { StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

const PAGE = 50;

export function CountsPage() {
  return <WithInventory><Counts /></WithInventory>;
}

function Counts() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const canCreate = useCan('inventory.count:create');
  const stores = useWarehouses();
  const status = params.get('status') || undefined;
  const [page, setPage] = useState(0);
  const set = (k: string, v: string | undefined) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); setPage(0); };
  const [store, setStore] = useScopedStore(params.get('store'), stores.data, (v) => set('store', v));
  const q = useCounts({ ...storeScope(store), status, limit: PAGE, offset: page * PAGE });
  return (
    <>
      <PageHeader title="Stock counts" description="Count what is on the shelf; the difference is posted as loss, use or sales."
        actions={canCreate && <Button onClick={() => navigate('/inventory/counts/new')}><Plus /> New count</Button>} />
      <Card>
        <DataToolbar>
          <Select value={status ?? '_'} onValueChange={(v) => set('status', v === '_' ? undefined : v)} className="w-full sm:w-36"
            options={[{ value: '_', label: 'Any status' }, { value: 'draft', label: 'Drafts' }, { value: 'posted', label: 'Posted' }]} />
          <StoreFilter stores={stores.data} value={store} onChange={setStore} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`/inventory/counts/${r.id}`)}
              empty={<EmptyState icon={<ClipboardCheck />} title="No counts" description="Count a store at the end of the day or month to keep stock true."
                action={canCreate ? <Button onClick={() => navigate('/inventory/counts/new')}>Start a count</Button> : undefined} />}
              columns={[
                { key: 'no', header: 'Count', cell: (r) => <div><div className="font-medium">{r.number ?? 'Draft'}</div><div className="text-xs text-muted-foreground">{SHORTAGE_AS_LABELS[r.shortageAs]}</div></div> },
                { key: 'date', header: 'Date', cell: (r) => fmtDate(r.date) },
                { key: 'store', header: 'Store', cell: (r) => r.warehouseName },
                { key: 'items', header: 'Items', numeric: true, hideOnMobile: true, cell: (r) => <span className="tabular">{r.lineCount}</span> },
                { key: 'short', header: 'Shortage', numeric: true, cell: (r) => <span className="tabular text-destructive">{money(r.valueShort, { zeroAsDash: true })}</span> },
                { key: 'excess', header: 'Excess', numeric: true, cell: (r) => <span className="tabular">{money(r.valueExcess, { zeroAsDash: true })}</span> },
                { key: 'status', header: 'Status', cell: (r) => <Badge tone={r.status === 'posted' ? 'success' : r.status === 'draft' ? 'neutral' : 'danger'}>{r.status === 'posted' ? 'Posted' : r.status === 'draft' ? 'Draft' : 'Cancelled'}</Badge> },
              ]}
            />
            {q.data.total > PAGE && (
              <div className="flex items-center justify-between border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">
                <span>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, q.data.total)} of {q.data.total}</span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
                  <Button variant="outline" size="sm" disabled={(page + 1) * PAGE >= q.data.total} onClick={() => setPage((p) => p + 1)}>Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
