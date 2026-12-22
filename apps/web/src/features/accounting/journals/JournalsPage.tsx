import { BookOpen, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { JOURNAL_TYPES, type JournalStatus, type JournalType } from '@erp/accounting-contracts';
import { Can } from '@/auth/session';
import { Button, Card, DataTable, DataToolbar, EmptyState, ErrorState, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { type JournalHeader, useJournals } from '../api';
import { DateInput, fmtDate, JOURNAL_TYPE_LABELS, JournalStatusBadge, money, WithBook, UnpostedNotice } from '../shared';

const PAGE = 50;
const TABS: { value: JournalStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: 'Drafts' },
  { value: 'pending_approval', label: 'Awaiting approval' },
  { value: 'posted', label: 'Posted' },
  { value: 'reversed', label: 'Reversed' },
];

export function JournalsPage() {
  return <WithBook>{() => <JournalsList />}</WithBook>;
}

function JournalsList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? 'all') as JournalStatus | 'all';
  const journalType = (params.get('type') ?? 'all') as JournalType | 'all';
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [from, setFrom] = useState<string>();
  const [to, setTo] = useState<string>();
  const [offset, setOffset] = useState(0);

  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v === 'all' || !v) n.delete(k); else n.set(k, v);
    setParams(n, { replace: true });
    setOffset(0);
  };

  const q = useJournals({
    status: status === 'all' ? undefined : status,
    journalType: journalType === 'all' ? undefined : journalType,
    search: search || undefined, from, to, limit: PAGE, offset,
  });

  return (
    <>
      <PageHeader
        title="Journals"
        description="Every accounting entry. Posted journals are final; correct them with a reversal."
        actions={<Can permission="accounting.journal:create"><Button className="hidden md:inline-flex" onClick={() => navigate('/accounting/journals/new')}><Plus /> New journal</Button></Can>}
      />
      <UnpostedNotice />
      <div className="-mx-1 mb-3 flex gap-1 overflow-x-auto px-1 pb-1" role="tablist" aria-label="Status">
        {TABS.map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={status === t.value}
            onClick={() => set('status', t.value)}
            className={cn('whitespace-nowrap rounded-full border px-3 py-1.5 text-sm', status === t.value ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted')}
          >
            {t.label}
          </button>
        ))}
      </div>
      <Card>
        <DataToolbar search={search} onSearch={(v) => { setSearch(v); setOffset(0); }} placeholder="Number, memo or reference…">
          <Select
            className="w-36"
            value={journalType}
            onValueChange={(v) => set('type', v)}
            options={[{ value: 'all', label: 'All types' }, ...JOURNAL_TYPES.map((t) => ({ value: t, label: JOURNAL_TYPE_LABELS[t] ?? t }))]}
          />
          <DateInput value={from} onChange={(v) => { setFrom(v || undefined); setOffset(0); }} aria-label="From date" />
          <DateInput value={to} onChange={(v) => { setTo(v || undefined); setOffset(0); }} aria-label="To date" />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable<JournalHeader>
              rows={q.data.items}
              rowKey={(j) => j.id}
              onRowClick={(j) => navigate(`/accounting/journals/${j.id}`)}
              empty={
                <EmptyState
                  icon={<BookOpen />}
                  title="No journals found"
                  description={status === 'all' && !search ? 'Record your first entry, or connect another system to send entries automatically.' : 'Try a different filter.'}
                  action={<Can permission="accounting.journal:create"><Button onClick={() => navigate('/accounting/journals/new')}><Plus /> New journal</Button></Can>}
                />
              }
              columns={[
                {
                  key: 'memo',
                  header: 'Journal',
                  cell: (j) => (
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={j.number ? 'whitespace-nowrap font-medium tabular' : 'text-muted-foreground'}>{j.number ?? 'Not numbered yet'}</span>
                        <span className="md:hidden"><JournalStatusBadge status={j.status} /></span>
                      </div>
                      <div className="max-w-md truncate text-xs text-muted-foreground">{j.memo || j.reference || '—'}</div>
                    </div>
                  ),
                },
                { key: 'date', header: 'Date', cell: (j) => <span className="whitespace-nowrap">{fmtDate(j.date)}</span> },
                { key: 'type', header: 'Type', hideOnMobile: true, cell: (j) => JOURNAL_TYPE_LABELS[j.journalType] },
                { key: 'source', header: 'Source', hideOnMobile: true, cell: (j) => <span className="text-muted-foreground">{j.sourceModule ?? 'Manual'}</span> },
                { key: 'status', header: 'Status', hideOnMobile: true, cell: (j) => <JournalStatusBadge status={j.status} /> },
                { key: 'total', header: 'Amount', numeric: true, cell: (j) => money(j.total) },
              ]}
            />
            {q.data.total > PAGE && (
              <div className="flex items-center justify-between border-t px-4 py-3 text-sm">
                <span className="text-muted-foreground">{offset + 1}–{Math.min(offset + PAGE, q.data.total)} of {q.data.total}</span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
                  <Button size="sm" variant="outline" disabled={offset + PAGE >= q.data.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
      <Can permission="accounting.journal:create">
        <div className="fixed inset-x-0 bottom-16 z-20 border-t bg-background/95 p-3 backdrop-blur md:hidden">
          <Button className="w-full" onClick={() => navigate('/accounting/journals/new')}><Plus /> New journal</Button>
        </div>
        <div className="h-16 md:hidden" />
      </Can>
    </>
  );
}
