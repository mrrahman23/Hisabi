import { BILL_KIND_LABELS, type BillKind, type BillStatus, ORDER_STATUS_LABELS, type OrderStatus } from '@erp/purchase-contracts';
import { Badge } from '@/components/ui';
import { printHtml } from '@/features/sales/pos/receipt';
import { formatMoney } from '@/lib/money';
import type { Certificate, Order } from './api';

const ORDER_TONE: Record<OrderStatus, 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'outline'> = {
  draft: 'neutral', pending_approval: 'warning', open: 'primary', partly_received: 'primary', received: 'success', closed: 'outline', cancelled: 'danger',
};
export const OrderStatusBadge = ({ status }: { status: OrderStatus }) => <Badge tone={ORDER_TONE[status]}>{ORDER_STATUS_LABELS[status]}</Badge>;

const BILL_TONE: Record<BillStatus, 'neutral' | 'success' | 'danger'> = { draft: 'neutral', posted: 'success', cancelled: 'danger' };
export const BillStatusBadge = ({ status }: { status: BillStatus }) => <Badge tone={BILL_TONE[status]}>{status === 'draft' ? 'Draft' : status === 'posted' ? 'Posted' : 'Cancelled'}</Badge>;
export const billTitle = (kind: BillKind) => BILL_KIND_LABELS[kind];

const esc = (s: string | null | undefined) => (s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const m = (v: string | number) => formatMoney(String(v));
const n = (v: string) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 });
const day = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

const A4 = `
  @page { size: A4; margin: 16mm }
  body { font: 12px/1.45 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #111; margin: 0 }
  h1 { font-size: 18px; margin: 0 0 2px } h2 { font-size: 13px; margin: 0; font-weight: 600 }
  .muted { color: #555 } .r { text-align: right } .c { text-align: center }
  table { width: 100%; border-collapse: collapse; margin-top: 12px }
  th, td { border: 1px solid #999; padding: 5px 6px; vertical-align: top }
  th { background: #f2f2f2; font-weight: 600; font-size: 11px }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; margin-top: 12px }
  .box { border: 1px solid #999; padding: 8px 10px }
  .sign { margin-top: 48px; display: grid; grid-template-columns: 1fr 1fr; gap: 48px }
  .sign div { border-top: 1px solid #333; padding-top: 4px }
`;

/** A purchase order for the supplier (A4). */
export function printOrder(o: Order, company: string) {
  const rows = o.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td>${esc(l.itemName)}<div class="muted">${esc(l.itemCode)}</div></td>
    <td class="r">${n(l.qty)} ${esc(l.unitCode)}</td><td class="r">${m(l.rate)}</td><td class="r">${Number(l.discountPct) ? `${n(l.discountPct)}%` : ''}</td>
    <td class="r">${m(l.net)}</td><td class="r">${l.vatCode ? `${esc(l.vatCode)}<div class="muted">${m(l.vat)}</div>` : ''}</td></tr>`).join('');
  printHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(o.number)}</title><style>${A4}</style></head><body>
    <div style="display:flex;justify-content:space-between;align-items:flex-start">
      <div><h1>${esc(company)}</h1><div class="muted">Purchase order</div></div>
      <div class="r"><h2>${esc(o.number)}</h2><div>Date: ${day(o.date)}</div>${o.expectedDate ? `<div>Deliver by: ${day(o.expectedDate)}</div>` : ''}</div>
    </div>
    <div class="grid">
      <div class="box"><div class="muted">To</div><b>${esc(o.supplierName)}</b>${o.supplierTaxId ? `<div>BIN ${esc(o.supplierTaxId)}</div>` : ''}</div>
      <div class="box"><div class="muted">Deliver to</div><b>${esc(o.warehouseName)}</b>${o.reference ? `<div>Ref. ${esc(o.reference)}</div>` : ''}</div>
    </div>
    <table><thead><tr><th>#</th><th>Item</th><th class="r">Quantity</th><th class="r">Rate</th><th class="r">Disc.</th><th class="r">Amount</th><th class="r">VAT</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td colspan="5" class="r">Total before VAT</td><td class="r">${m(o.net)}</td><td></td></tr>
      <tr><td colspan="5" class="r">VAT</td><td class="r">${m(o.vat)}</td><td></td></tr>
      <tr><td colspan="5" class="r"><b>Total</b></td><td class="r"><b>${m(o.total)}</b></td><td></td></tr></tfoot></table>
    ${o.terms ? `<div style="margin-top:12px;white-space:pre-wrap"><b>Terms</b><br>${esc(o.terms)}</div>` : ''}
    ${o.notes ? `<div style="margin-top:8px;white-space:pre-wrap" class="muted">${esc(o.notes)}</div>` : ''}
    <div class="sign"><div>Prepared by</div><div>Authorised signature</div></div>
  </body></html>`);
}

/**
 * Withholding certificate. VDS follows the layout of Mushak 6.6 (certificate of VAT deduction at source,
 * VAT & SD Rules 2016, rule 40); TDS is a certificate of tax deducted at source under the Income Tax Act.
 */
export function printCertificate(c: Certificate) {
  const who = c.company;
  const entity = who?.legalName || who?.name || '';
  const vds = c.kind === 'vds';
  const total = (k: 'value' | 'vat' | 'amount' | 'baseAmount') => c.rows.reduce((s, r) => s + Number(r[k]), 0);
  const body = vds
    ? `<table><thead><tr><th>Sl.</th><th>Supplier</th><th>Supplier BIN</th><th>Tax invoice no.</th><th>Invoice date</th><th class="r">Value of supply (Tk)</th><th class="r">VAT (Tk)</th><th class="r">VAT deducted at source (Tk)</th></tr></thead>
       <tbody>${c.rows.map((r, i) => `<tr><td class="c">${i + 1}</td><td>${esc(r.supplierName)}</td><td>${esc(r.supplierTaxId)}</td><td>${esc(c.bill.supplierInvoiceNo)}</td><td>${day(c.bill.supplierInvoiceDate)}</td>
         <td class="r">${m(r.value)}</td><td class="r">${m(r.vat)}</td><td class="r">${m(r.amount)}<div class="muted">${esc(r.code)} · ${n(r.rate)}%</div></td></tr>`).join('')}</tbody>
       <tfoot><tr><td colspan="5" class="r"><b>Total</b></td><td class="r"><b>${m(total('value'))}</b></td><td class="r"><b>${m(total('vat'))}</b></td><td class="r"><b>${m(total('amount'))}</b></td></tr></tfoot></table>`
    : `<table><thead><tr><th>Sl.</th><th>Nature of payment</th><th>Section</th><th>Bill / invoice</th><th class="r">Amount paid or credited (Tk)</th><th class="r">Rate</th><th class="r">Tax deducted (Tk)</th></tr></thead>
       <tbody>${c.rows.map((r, i) => `<tr><td class="c">${i + 1}</td><td>${esc(r.code)}</td><td>${esc(r.section)}</td><td>${esc(c.bill.supplierInvoiceNo ?? c.bill.number)}</td>
         <td class="r">${m(r.baseAmount)}</td><td class="r">${n(r.rate)}%</td><td class="r">${m(r.amount)}</td></tr>`).join('')}</tbody>
       <tfoot><tr><td colspan="4" class="r"><b>Total</b></td><td class="r"><b>${m(total('baseAmount'))}</b></td><td></td><td class="r"><b>${m(total('amount'))}</b></td></tr></tfoot></table>`;
  const challan = c.rows.find((r) => r.challanNo);
  printHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(c.certificateNo)}</title><style>${A4}</style></head><body>
    <div class="c">
      <div>Government of the People's Republic of Bangladesh</div>
      <div>National Board of Revenue</div>
      <h1 style="margin-top:6px">${vds ? 'Certificate of VAT Deduction at Source' : 'Certificate of Tax Deducted at Source'}</h1>
      <div class="muted">${vds ? '[See clause (ga) of sub-rule (1) of rule 40]' : esc(c.rows[0]?.section ?? 'Income Tax Act 2023')}</div>
      ${vds ? '<div style="position:absolute;right:16mm;top:16mm;border:1px solid #333;padding:2px 8px"><b>Mushak-6.6</b></div>' : ''}
    </div>
    <div class="grid">
      <div class="box"><div class="muted">${vds ? 'Withholding entity' : 'Deducted by'}</div><b>${esc(entity)}</b>${who?.address ? `<div>${esc(who.address)}</div>` : ''}${who?.taxId ? `<div>BIN / TIN: ${esc(who.taxId)}</div>` : ''}</div>
      <div class="box"><div>Certificate no.: <b>${esc(c.certificateNo)}</b></div><div>Date of issue: ${day(c.date)}</div><div>Our reference: ${esc(c.bill.number)}</div>
        ${!vds ? `<div>Deductee: <b>${esc(c.bill.supplierName)}</b>${c.bill.supplierTaxId ? ` (${esc(c.bill.supplierTaxId)})` : ''}</div>` : ''}</div>
    </div>
    ${body}
    <p>${vds ? 'This is to certify that VAT has been deducted at source as above and' : 'This is to certify that the tax above has been deducted at source and'} ${challan ? `deposited to the Government treasury by challan no. <b>${esc(challan.challanNo)}</b> dated ${day(challan.challanDate)}.` : 'will be deposited to the Government treasury within the time allowed.'}</p>
    <div class="sign"><div>Name and designation of the authorised person</div><div>Signature and seal</div></div>
  </body></html>`);
}
