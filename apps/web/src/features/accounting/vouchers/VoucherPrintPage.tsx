import { ArrowLeft, Printer } from 'lucide-react';
import { Link, useParams } from 'react-router';
import { Button, Card, ErrorState, ListSkeleton } from '@/components/ui';
import { formatDateTime } from '@/lib/utils';
import { type Book, type Journal, useBranchNames, useJournal } from '../api';
import { fmtDate, Letterhead, money, WithBook } from '../shared';
import { amountInWords, voucherTitle } from '../words';

/** Printable voucher (A4/A5 portrait). The app's menus are hidden when printing. */
export function VoucherPrintPage() {
  const { id } = useParams();
  const q = useJournal(id);
  return (
    <WithBook>
      {(book) => q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : (
        <>
          <div className="mb-4 flex justify-between gap-2 print:hidden">
            <Button variant="outline" asChild><Link to={`/accounting/journals/${q.data.id}`}><ArrowLeft /> Back</Link></Button>
            <Button onClick={() => window.print()}><Printer /> Print</Button>
          </div>
          <VoucherSheet j={q.data} book={book} />
        </>
      )}
    </WithBook>
  );
}

function VoucherSheet({ j, book }: { j: Journal; book: Book }) {
  const branchName = useBranchNames();
  const pay = j.journalType === 'payment';
  // cash/bank vouchers (series CP, BP, CR, BR) keep their cash/bank account on line 1 and print
  // the particulars as "Amount"; other journals print debit and credit
  const isVoucher = !!j.series && ['CP', 'BP', 'CR', 'BR'].includes(j.series);
  const cashLine = isVoucher ? j.lines[0] ?? null : null;
  return (
    <article className="mx-auto max-w-3xl bg-white p-8 text-[13px] text-black shadow-sm print:max-w-none print:p-0 print:shadow-none">
      <Letterhead book={book} className="border-b-2 border-black pb-3">
        <h2 className="mt-2 inline-block border border-black px-4 py-0.5 text-sm font-semibold uppercase">{voucherTitle(j.series, j.journalType)}</h2>
      </Letterhead>

      <dl className="mt-4 grid grid-cols-2 gap-x-8 gap-y-1">
        <div className="flex gap-2"><dt className="w-24 font-semibold">Voucher no.</dt><dd className="tabular">{j.number ?? 'DRAFT (not posted)'}</dd></div>
        <div className="flex justify-end gap-2"><dt className="font-semibold">Date</dt><dd>{fmtDate(j.date)}</dd></div>
        {j.branchId && (book.branches.length > 1 || !book.allBranches) && <div className="flex gap-2"><dt className="w-24 font-semibold">Branch</dt><dd>{branchName(j.branchId)}</dd></div>}
        {cashLine && <div className="flex gap-2"><dt className="w-24 font-semibold">{pay ? 'Paid from' : 'Received in'}</dt><dd>{cashLine.accountCode} {cashLine.accountName}</dd></div>}
        {j.reference && <div className="flex justify-end gap-2"><dt className="font-semibold">Reference</dt><dd>{j.reference}</dd></div>}
      </dl>

      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr className="border-y-2 border-black text-left">
            <th className="w-8 py-1.5">#</th>
            <th className="py-1.5">Particulars</th>
            {cashLine ? <th className="w-36 py-1.5 text-right">Amount</th> : <><th className="w-32 py-1.5 text-right">Debit</th><th className="w-32 py-1.5 text-right">Credit</th></>}
          </tr>
        </thead>
        <tbody>
          {j.lines.filter((l) => l.id !== cashLine?.id).map((l, i) => (
            <tr key={l.id} className="border-b border-black/20 align-top">
              <td className="py-1.5 tabular">{i + 1}</td>
              <td className="py-1.5">
                <div className="font-medium">{l.accountCode} {l.accountName}</div>
                {l.description && <div className="text-[12px]">{l.description}</div>}
              </td>
              {cashLine
                ? <td className="py-1.5 text-right tabular">{money(Number(l.debit) > 0 ? l.debit : l.credit)}{(pay ? Number(l.credit) : Number(l.debit)) > 0 && ' (less)'}</td>
                : <><td className="py-1.5 text-right tabular">{money(l.debit, { zeroAsDash: true })}</td><td className="py-1.5 text-right tabular">{money(l.credit, { zeroAsDash: true })}</td></>}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-y-2 border-black font-bold">
            <td />
            <td className="py-1.5">{cashLine ? (pay ? 'Total paid' : 'Total received') : 'Total'}</td>
            {cashLine
              ? <td className="py-1.5 text-right tabular">{money(pay ? cashLine.credit : cashLine.debit)}</td>
              : <><td className="py-1.5 text-right tabular">{money(j.totalDebit)}</td><td className="py-1.5 text-right tabular">{money(j.totalCredit)}</td></>}
          </tr>
        </tfoot>
      </table>

      <p className="mt-3"><span className="font-semibold">In words: </span>{amountInWords(cashLine ? (pay ? cashLine.credit : cashLine.debit) : j.total, j.currency)}</p>
      {j.memo && <p className="mt-1"><span className="font-semibold">Narration: </span>{j.memo}</p>}

      <footer className="mt-20 grid grid-cols-4 gap-6 text-center text-[12px]">
        {['Prepared by', 'Checked by', 'Approved by', pay ? 'Received by' : 'Paid by'].map((s) => (
          <div key={s} className="border-t border-black pt-1">{s}</div>
        ))}
      </footer>
      <p className="mt-6 text-right text-[10px] text-black/60">Printed {formatDateTime(new Date())}{j.status !== 'posted' && ` · status: ${j.status.replace('_', ' ')}`}</p>
    </article>
  );
}
