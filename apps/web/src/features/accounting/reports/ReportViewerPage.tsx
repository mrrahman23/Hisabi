import { Download, Pencil, Printer } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Can } from '@/auth/session';
import { Button, Card, DataToolbar, ErrorState, Field, ListSkeleton, PageHeader } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { toast } from 'sonner';
import { downloadReportCsv, useAcScope, useReport, useReportList } from '../api';
import { DateInput, WithBook } from '../shared';
import { ReportTable } from './ReportTable';

export function ReportViewerPage() {
  return <WithBook>{() => <Viewer />}</WithBook>;
}

function Viewer() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asOf = params.get('asOf') ?? undefined;
  const q = useReport(code, { asOf });
  const scope = useAcScope();
  const info = useReportList().data?.find((r) => r.code === code);
  const [downloading, setDownloading] = useState(false);

  const setAsOf = (v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set('asOf', v); else n.delete('asOf');
    setParams(n, { replace: true });
  };

  return (
    <>
      <PageHeader
        title={q.data?.title ?? info?.name ?? 'Report'}
        description={info?.description}
        actions={
          <>
            {info && !info.system && (
              <Can permission="accounting.report:manage">
                <Button variant="outline" onClick={() => navigate(`/accounting/reports/builder?code=${code}`)}><Pencil /> Edit</Button>
              </Can>
            )}
            <Button variant="outline" className="hidden md:inline-flex" onClick={() => window.print()}><Printer /> Print</Button>
            <Button
              variant="outline"
              loading={downloading}
              onClick={async () => {
                setDownloading(true);
                try { await downloadReportCsv(code, { asOf }, scope); } catch (e) { toast.error(errorMessage(e)); } finally { setDownloading(false); }
              }}
            >
              <Download /> CSV
            </Button>
          </>
        }
      />
      <Card>
        <DataToolbar>
          <Field label="Report date"><DateInput value={asOf ?? q.data?.asOf} onChange={setAsOf} /></Field>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <div className={q.isFetching ? 'opacity-60 transition-opacity' : undefined}><ReportTable result={q.data} /></div>
        )}
      </Card>
    </>
  );
}
