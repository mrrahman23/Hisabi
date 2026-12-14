import { ArrowLeftRight, BookText, ChevronRight, FilePlus2, Landmark, ListChecks, Pencil, Scale, Sparkles, TrendingUp, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { Can, useCan } from '@/auth/session';
import { Button, Card, CardHeader, ConfirmDialog, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { useDeleteReport, useReportList } from '../api';
import { WithBook } from '../shared';

const ICONS: Record<string, ReactNode> = { income_statement: <TrendingUp />, balance_sheet: <Landmark /> };

export function ReportsPage() {
  return <WithBook>{() => <Hub />}</WithBook>;
}

function Hub() {
  const q = useReportList();
  const navigate = useNavigate();
  const canManage = useCan('accounting.report:manage');
  const del = useDeleteReport();
  const saved = q.data?.filter((r) => !r.system) ?? [];
  const system = q.data?.filter((r) => r.system) ?? [];

  return (
    <>
      <PageHeader
        title="Reports"
        description="Financial statements, books of account, and reports you design yourself."
        actions={<Can permission="accounting.report:manage"><Button onClick={() => navigate('/accounting/reports/builder')}><FilePlus2 /> Build a report</Button></Can>}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Financial statements" />
          <ul className="divide-y">
            {q.isPending ? <ListSkeleton rows={2} /> : q.isError ? <ErrorState error={q.error} /> : system.map((r) => (
              <Item key={r.code} to={`/accounting/reports/view/${r.code}`} icon={ICONS[r.code] ?? <BookText />} title={r.name} description={r.description} />
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Books of account" />
          <ul className="divide-y">
            <Item to="/accounting/reports/receipts-payments" icon={<ArrowLeftRight />} title="Receipts & payments" description="Cash and bank in and out for a period, by who paid or was paid; opening and closing balances." />
            <Item to="/accounting/reports/trial-balance" icon={<Scale />} title="Trial balance" description="Opening, movement and closing balance of every account; proves debits equal credits." />
            <Item to="/accounting/reports/ledger" icon={<ListChecks />} title="Account ledger" description="Every entry in an account (or group) with a running balance." />
          </ul>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title="My reports" description="Built with the report builder: pick accounts, periods and formulas; no code needed." />
          {saved.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-8 text-center text-sm text-muted-foreground">
              <Sparkles className="size-6" />
              No custom reports yet. Try a cash position, expense analysis by month, or a budget-style comparison.
              <Can permission="accounting.report:manage"><Button variant="outline" size="sm" className="mt-1" onClick={() => navigate('/accounting/reports/builder')}>Build a report</Button></Can>
            </div>
          ) : (
            <ul className="divide-y">
              {saved.map((r) => (
                <Item
                  key={r.code}
                  to={`/accounting/reports/view/${r.code}`}
                  icon={<BookText />}
                  title={r.name}
                  description={r.description || r.code}
                  actions={canManage && (
                    <>
                      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${r.name}`} onClick={(e) => { e.preventDefault(); navigate(`/accounting/reports/builder?code=${r.code}`); }}><Pencil /></Button>
                      <span onClick={(e) => e.preventDefault()}>
                        <ConfirmDialog
                          trigger={<Button variant="ghost" size="icon-sm" aria-label={`Delete ${r.name}`}><Trash2 /></Button>}
                          title={`Delete "${r.name}"?`}
                          confirmLabel="Delete"
                          destructive
                          onConfirm={() => del.mutateAsync(r.code)}
                        />
                      </span>
                    </>
                  )}
                />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function Item({ to, icon, title, description, actions }: { to: string; icon: ReactNode; title: string; description?: string; actions?: ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40">
        <span className="rounded-lg bg-accent p-2 text-accent-foreground [&_svg]:size-5">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          {description && <span className="block truncate text-xs text-muted-foreground">{description}</span>}
        </span>
        {actions}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </Link>
    </li>
  );
}
