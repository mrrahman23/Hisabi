import { ClipboardList, Plus } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router';
import type { RequestStatus } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, DataTable, DataToolbar, EmptyState, ErrorState, ListSkeleton, PageHeader, Select, TabsList, TabsRoot, TabsTrigger } from '@/components/ui';
import { fmtDate } from '@/features/accounting/shared';
import { useRequests, useWarehouses } from '../api';
import { StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

const STATUS: Record<RequestStatus, { label: string; tone: 'neutral' | 'warning' | 'success' | 'danger' }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  open: { label: 'Open', tone: 'warning' },
  closed: { label: 'Closed', tone: 'success' },
  rejected: { label: 'Refused', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};
export const RequestStatusBadge = ({ status }: { status: RequestStatus }) => <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>;

export function RequestsPage() {
  return <WithInventory><Requests /></WithInventory>;
}

function Requests() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const canCreate = useCan('inventory.request:create');
  const side = (params.get('side') as 'asking' | 'supplying' | null) ?? 'supplying';
  const status = (params.get('status') ?? 'open') as RequestStatus | 'all';
  const stores = useWarehouses();
  const set = (k: string, v: string | undefined) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const [store, setStore] = useScopedStore(params.get('store'), stores.data, (v) => set('store', v));
  const q = useRequests({ side, status: status === 'all' ? undefined : status, ...storeScope(store), limit: 100 });
  return (
    <>
      <PageHeader
        title="Stock requests"
        description="A shop, kitchen or branch asks a warehouse for stock; the warehouse sends it with a transfer. A request closes when everything has been sent."
        actions={canCreate && <Button onClick={() => navigate('/inventory/requests/new')}><Plus /> New request</Button>}
      />
      <TabsRoot value={side} onValueChange={(v) => set('side', v)}>
        <TabsList className="mb-4">
          <TabsTrigger value="supplying">Asked of my stores</TabsTrigger>
          <TabsTrigger value="asking">Asked by my stores</TabsTrigger>
        </TabsList>
      </TabsRoot>
      <Card>
        <DataToolbar>
          <Select value={status} onValueChange={(v) => set('status', v)} className="w-full sm:w-44" aria-label="Status"
            options={[{ value: 'open', label: 'Open' }, { value: 'draft', label: 'Drafts' }, { value: 'closed', label: 'Closed' }, { value: 'rejected', label: 'Refused' }, { value: 'all', label: 'All' }]} />
          <StoreFilter stores={stores.data} value={store} onChange={setStore} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data.rows}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/inventory/requests/${r.id}`)}
            empty={<EmptyState icon={<ClipboardList />} title={side === 'supplying' ? 'Nothing asked of your stores' : 'Your stores have not asked for anything'} description={status === 'open' ? 'Open requests show here.' : undefined} />}
            columns={[
              { key: 'no', header: 'Request', cell: (r) => <div><div className="font-medium">{r.number ?? 'Draft'}</div><div className="text-xs text-muted-foreground">{fmtDate(r.date)}</div></div> },
              { key: 'who', header: 'From → asks', cell: (r) => <span className="text-sm">{r.warehouseName} <span className="text-muted-foreground">asks</span> {r.fromWarehouseName}</span> },
              { key: 'need', header: 'Needed by', hideOnMobile: true, cell: (r) => (r.neededBy ? fmtDate(r.neededBy) : '—') },
              { key: 'lines', header: 'Items', numeric: true, hideOnMobile: true, cell: (r) => r.lineCount },
              {
                key: 'filled', header: 'Sent', cell: (r) => (
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: `${Math.min(r.filled, 100)}%` }} /></div>
                    <span className="text-xs tabular text-muted-foreground">{r.filled}%</span>
                  </div>
                ),
              },
              { key: 'status', header: 'Status', cell: (r) => <RequestStatusBadge status={r.status} /> },
            ]}
          />
        )}
      </Card>
    </>
  );
}
