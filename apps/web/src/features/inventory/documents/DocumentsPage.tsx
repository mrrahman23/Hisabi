import { FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { DOC_TYPE_LABELS, DOC_TYPES, type DocStatus, type DocType, ENTERED_DOC_TYPES } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Button, Card, DataTable, DataToolbar, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, EmptyState, ErrorState, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { fmtDate, money } from '@/features/accounting/shared';
import { useDocuments, useWarehouses } from '../api';
import { DocStatusBadge, docLabel, StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

const PAGE = 50;

export function DocumentsPage() {
  return <WithInventory><Documents /></WithInventory>;
}

function Documents() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const canCreate = useCan('inventory.document:create');
  const stores = useWarehouses();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const docType = (params.get('type') || undefined) as DocType | undefined;
  const status = (params.get('status') || undefined) as DocStatus | undefined;
  const [page, setPage] = useState(0);
  const set = (k: string, v: string | undefined) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); setPage(0); };
  const [store, setStore] = useScopedStore(params.get('store'), stores.data, (v) => set('store', v));
  const q = useDocuments({ docType, status, ...storeScope(store), search: search || undefined, limit: PAGE, offset: page * PAGE });
  return (
    <>
      <PageHeader title="Stock documents" description="Every stock in, stock out, transfer, adjustment and production."
        actions={canCreate && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button><Plus /> New</Button></DropdownMenuTrigger>
            <DropdownMenuContent>
              {ENTERED_DOC_TYPES.map((t) => <DropdownMenuItem key={t} onSelect={() => navigate(`/inventory/new/${t}`)}>{DOC_TYPE_LABELS[t]}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        )} />
      <Card>
        <DataToolbar search={search} onSearch={(v) => { setSearch(v); setPage(0); }} placeholder="Number, item, batch, serial, party…">
          <Select value={docType ?? '_'} onValueChange={(v) => set('type', v === '_' ? undefined : v)} className="w-full sm:w-44"
            options={[{ value: '_', label: 'All types' }, ...DOC_TYPES.map((t) => ({ value: t, label: DOC_TYPE_LABELS[t] }))]} />
          <Select value={status ?? '_'} onValueChange={(v) => set('status', v === '_' ? undefined : v)} className="w-full sm:w-36"
            options={[{ value: '_', label: 'Any status' }, { value: 'draft', label: 'Drafts' }, { value: 'in_transit', label: 'In transit' }, { value: 'posted', label: 'Posted' }, { value: 'cancelled', label: 'Cancelled' }]} />
          <StoreFilter stores={stores.data} value={store} onChange={setStore} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`/inventory/documents/${r.id}`)}
              empty={<EmptyState icon={<FileText />} title="No documents" description={search || docType || status ? 'Nothing matches these filters.' : 'Stock in, out and production entries appear here.'} />}
              columns={[
                { key: 'no', header: 'Document', cell: (r) => <div><div className="font-medium">{r.number ?? 'Draft'}</div><div className="text-xs text-muted-foreground">{docLabel(r.docType, r.purpose)}</div></div> },
                { key: 'date', header: 'Date', cell: (r) => fmtDate(r.date) },
                { key: 'store', header: 'Store', hideOnMobile: true, cell: (r) => (r.toWarehouseName ? `${r.warehouseName} → ${r.toWarehouseName}` : r.warehouseName) },
                { key: 'items', header: 'Items', cell: (r) => <span className="line-clamp-1 text-sm">{r.items}{r.partyName ? <span className="text-muted-foreground"> · {r.partyName}</span> : null}</span> },
                { key: 'value', header: 'Value', numeric: true, cell: (r) => <span className="tabular">{money(Number(r.valueIn) ? r.valueIn : r.valueOut, { zeroAsDash: true })}</span> },
                { key: 'status', header: 'Status', cell: (r) => <DocStatusBadge status={r.status} /> },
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
