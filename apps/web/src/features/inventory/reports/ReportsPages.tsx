import { CalendarClock, History, PackageSearch, ScanLine } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Badge, Card, CardHeader, DataTable, DataToolbar, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { DateInput, fmtDate, money } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { useItemLedger, useItems, useLots, useSerial, useWarehouses } from '../api';
import { docLabel, ItemPicker, qty, StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

/* ------------------------------ stock card ------------------------------ */

export function ItemLedgerPage() {
  return <WithInventory><ItemLedger /></WithInventory>;
}

function ItemLedger() {
  const [params, setParams] = useSearchParams();
  const items = useItems();
  const stores = useWarehouses();
  const itemId = params.get('item') ?? undefined;
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const set = (k: string, v: string | undefined) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const [store, setStore] = useScopedStore(params.get('store'), stores.data, (v) => set('store', v));
  const q = useItemLedger({ itemId, ...storeScope(store), from, to });
  const u = q.data?.item.baseUnitCode ?? '';
  return (
    <>
      <PageHeader title="Stock card" description="Every movement of one item with a running balance. Cancelled documents are left out." />
      <Card className="mb-4 p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_12rem_auto_auto]">
          <Field label="Item"><ItemPicker items={items.data ?? []} value={itemId} onChange={(i) => set('item', i.id)} /></Field>
          <Field label="Store"><StoreFilter stores={stores.data} value={store} onChange={setStore} className="w-full" /></Field>
          <Field label="From"><DateInput value={from} onChange={(v) => set('from', v || undefined)} /></Field>
          <Field label="To"><DateInput value={to} onChange={(v) => set('to', v || undefined)} /></Field>
        </div>
      </Card>
      {!itemId ? <Card><EmptyState icon={<History />} title="Choose an item" /></Card> : q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : (
        <Card>
          <CardHeader title={`${q.data.item.name}`} description={`Opening ${qty(q.data.openingQty)} ${u} (${money(q.data.openingValue)}) · Closing ${qty(q.data.closingQty)} ${u} (${money(q.data.closingValue)})`} />
          <DataTable
            rows={q.data.rows}
            rowKey={(r) => `${r.documentId}-${r.number}-${r.warehouseName}-${r.qtyIn}-${r.qtyOut}-${r.balanceQty}`}
            empty={<EmptyState title="No movements in this period" />}
            columns={[
              { key: 'doc', header: 'Document', cell: (r) => <div><Link to={`/inventory/documents/${r.documentId}`} className="font-medium hover:underline">{r.number}</Link><div className="text-xs text-muted-foreground">{fmtDate(r.date)} · {docLabel(r.docType, r.purpose)}</div></div> },
              { key: 'who', header: 'Details', hideOnMobile: true, cell: (r) => <span className="text-sm">{[r.partyName, r.warehouseName, r.batches && `batch ${r.batches}`, r.serialCount ? `${r.serialCount} serial${r.serialCount === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}</span> },
              { key: 'in', header: `In (${u})`, numeric: true, cell: (r) => <span className="tabular text-success">{Number(r.qtyIn) ? qty(r.qtyIn) : ''}</span> },
              { key: 'out', header: `Out (${u})`, numeric: true, cell: (r) => <span className="tabular text-destructive">{Number(r.qtyOut) ? qty(r.qtyOut) : ''}</span> },
              { key: 'bal', header: 'Balance', numeric: true, cell: (r) => <div className="tabular"><div className="font-medium">{qty(r.balanceQty)}</div><div className="text-xs text-muted-foreground">{money(r.balanceValue)}</div></div> },
            ]}
          />
        </Card>
      )}
    </>
  );
}

/* ------------------------------ batches & expiry ------------------------------ */

export function BatchesPage() {
  return <WithInventory><Batches /></WithInventory>;
}

function Batches() {
  const [params, setParams] = useSearchParams();
  const stores = useWarehouses();
  const [search, setSearch] = useState(params.get('search') ?? '');
  const days = params.get('days') ?? '';
  const set = (k: string, v: string | undefined) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const [store, setStore] = useScopedStore(params.get('store'), stores.data, (v) => set('store', v));
  const q = useLots({ ...storeScope(store), search: search || undefined, expiringWithinDays: days ? Number(days) : undefined });
  return (
    <>
      <PageHeader title="Batches & expiry" description="Stock by batch, lot or serial number, soonest to expire first." />
      <Card>
        <DataToolbar search={search} onSearch={setSearch} placeholder="Item, batch or serial…">
          <Select value={days || '_'} onValueChange={(v) => set('days', v === '_' ? undefined : v)} className="w-full sm:w-48"
            options={[{ value: '_', label: 'All batches' }, { value: '0', label: 'Expired' }, { value: '7', label: 'Expiring in 7 days' }, { value: '30', label: 'Expiring in 30 days' }, { value: '90', label: 'Expiring in 90 days' }]} />
          <StoreFilter stores={stores.data} value={store} onChange={setStore} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data}
            rowKey={(r) => r.id}
            empty={<EmptyState icon={<CalendarClock />} title={days ? 'Nothing expiring in that time' : 'No batches in stock'} />}
            columns={[
              { key: 'item', header: 'Item', cell: (r) => <div><div className="font-medium">{r.itemName}</div><div className="text-xs text-muted-foreground">{r.itemCode} · {r.warehouseName}</div></div> },
              { key: 'batch', header: 'Batch / serial', cell: (r) => <span className={cn(r.serialNo && 'font-mono text-sm')}>{r.serialNo ?? r.batchNo ?? '—'}</span> },
              { key: 'exp', header: 'Expiry', cell: (r) => r.expiryDate ? (
                <span className="flex flex-wrap items-center gap-1">{fmtDate(r.expiryDate)}
                  {r.daysLeft !== null && <Badge tone={r.daysLeft < 0 ? 'danger' : r.daysLeft <= 30 ? 'warning' : 'outline'}>{r.daysLeft < 0 ? `expired ${-r.daysLeft}d ago` : r.daysLeft === 0 ? 'today' : `${r.daysLeft}d left`}</Badge>}
                </span>
              ) : '—' },
              { key: 'qty', header: 'Quantity', numeric: true, cell: (r) => <span className="tabular">{qty(r.qtyLeft)} {r.baseUnitCode}</span> },
              { key: 'value', header: 'Value', numeric: true, hideOnMobile: true, cell: (r) => <span className="tabular">{money(r.value)}</span> },
              { key: 'from', header: 'Received', hideOnMobile: true, cell: (r) => <span className="text-sm">{fmtDate(r.receivedDate)} · <Link to={`/inventory/documents/${r.documentId}`} className="hover:underline">{r.documentNumber}</Link></span> },
            ]}
          />
        )}
      </Card>
    </>
  );
}

/* ------------------------------ serial lookup ------------------------------ */

export function SerialPage() {
  return <WithInventory><Serial /></WithInventory>;
}

function Serial() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get('serial') ?? '');
  const serial = params.get('serial') ?? '';
  const q = useSerial(serial);
  return (
    <>
      <PageHeader title="Serial number lookup" description="Where a piece is now, who it was sold to, and its whole history." />
      <Card className="mb-4 p-4 sm:p-5">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setParams(text.trim() ? { serial: text.trim() } : {}, { replace: true }); }}>
          <div className="relative flex-1 sm:max-w-md">
            <ScanLine className="absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Scan or type a serial number" className="pl-9 font-mono" autoFocus />
          </div>
        </form>
      </Card>
      {!serial ? null : q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : q.data.length === 0 ? (
        <Card><EmptyState icon={<PackageSearch />} title={`No serial number ${serial}`} /></Card>
      ) : q.data.map((s) => (
        <Card key={s.itemId} className="mb-4">
          <CardHeader
            title={<span className="flex flex-wrap items-center gap-2"><span className="font-mono">{s.serialNo}</span> {s.inStock ? <Badge tone="success">In stock · {s.warehouseName}</Badge> : <Badge tone="danger">Gone out</Badge>}</span>}
            description={<>{s.itemName} ({s.itemCode}){s.expiryDate ? ` · expires ${fmtDate(s.expiryDate)}` : ''}{s.lastOut ? ` · ${docLabel(s.lastOut.docType, s.lastOut.purpose)} on ${fmtDate(s.lastOut.date)}${s.lastOut.partyName ? ` to ${s.lastOut.partyName}` : ''} (${s.lastOut.number})` : ''}</>}
          />
          <ol className="divide-y">
            {s.history.map((h, i) => (
              <li key={i} className={cn('flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm sm:px-5', h.isReversal && 'text-muted-foreground line-through')}>
                <span><Link to={`/inventory/documents/${h.documentId}`} className="font-medium hover:underline">{h.number}</Link> · {docLabel(h.docType, h.purpose)}{h.partyName ? ` · ${h.partyName}` : ''}</span>
                <span className="text-muted-foreground">{h.direction === 'in' ? 'into' : 'out of'} {h.warehouseName} · {fmtDate(h.date)}</span>
              </li>
            ))}
          </ol>
        </Card>
      ))}
    </>
  );
}
