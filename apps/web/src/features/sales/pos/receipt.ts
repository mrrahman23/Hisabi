import { formatMoney } from '@/lib/money';

export interface ReceiptData {
  kind: 'sale' | 'return';
  number: string;
  soldAt: string;
  registerName: string;
  header: string | null;
  footer: string | null;
  cashier?: string | null;
  customerName?: string | null;
  returnOfNumber?: string | null;
  lines: { name: string; qty: string; unit: string; price: string; discount?: string; total: string }[];
  gross: string;
  discount: string;
  serviceCharge: string;
  vat: string;
  pricesIncludeVat: boolean;
  rounding: string;
  due: string;
  payments: { label: string; amount: string }[];
  change: string;
  /** Not sent to the server yet. */
  offline?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const m = (v: string) => formatMoney(v);
const nz = (v: string) => Number(v) !== 0;
const row = (l: string, r: string, cls = '') => `<tr class="${cls}"><td>${l}</td><td class="r">${r}</td></tr>`;

/** The receipt as a page for an 80 mm roll printer (also fine on A4 and as a PDF). */
export function receiptHtml(r: ReceiptData): string {
  const lines = r.lines.map((l) => `
    <tr><td colspan="2">${esc(l.name)}</td></tr>
    ${row(`&nbsp;&nbsp;${esc(l.qty)} ${esc(l.unit)} × ${m(l.price)}${l.discount && nz(l.discount) ? ` − ${m(l.discount)}` : ''}`, m(l.total))}`).join('');
  const when = new Date(r.soldAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(r.number)}</title><style>
    @page { size: 80mm auto; margin: 0 }
    body { width: 72mm; margin: 4mm; font: 12px/1.35 ui-monospace, Menlo, Consolas, monospace; color: #000 }
    h1 { font-size: 14px; text-align: center; margin: 0 0 2px }
    .c { text-align: center; white-space: pre-line } .r { text-align: right; white-space: nowrap } .b { font-weight: 700 }
    table { width: 100%; border-collapse: collapse } td { vertical-align: top; padding: 0 }
    hr { border: 0; border-top: 1px dashed #000; margin: 4px 0 } .big td { font-size: 15px; font-weight: 700 }
  </style></head><body>
    ${r.header ? `<div class="c">${esc(r.header)}</div>` : ''}
    <h1>${r.kind === 'return' ? 'REFUND' : esc(r.registerName)}</h1>
    <table>${row(`No ${esc(r.number)}`, when)}${r.returnOfNumber ? row(`For ${esc(r.returnOfNumber)}`, '') : ''}${r.customerName ? row(esc(r.customerName), '') : ''}</table>
    <hr><table>${lines}</table><hr>
    <table>
      ${nz(r.discount) ? row('Subtotal', m(r.gross)) + row('Discount', `−${m(r.discount)}`) : ''}
      ${nz(r.serviceCharge) ? row('Service charge', m(r.serviceCharge)) : ''}
      ${nz(r.vat) ? row(r.pricesIncludeVat ? 'VAT included' : 'VAT', m(r.vat)) : ''}
      ${nz(r.rounding) ? row('Rounding', m(r.rounding)) : ''}
      ${row(r.kind === 'return' ? 'REFUNDED' : 'TOTAL', m(r.due), 'big')}
      ${r.payments.map((p) => row(esc(p.label), m(p.amount))).join('')}
      ${nz(r.change) ? row('Change', m(r.change), 'b') : ''}
    </table><hr>
    ${r.cashier ? `<div class="c">Served by ${esc(r.cashier)}</div>` : ''}
    ${r.footer ? `<div class="c">${esc(r.footer)}</div>` : ''}
    ${r.offline ? '<div class="c">(issued offline)</div>' : ''}
  </body></html>`;
}

/** Print without leaving the till: a hidden frame holds the receipt while the browser prints it. */
export function printHtml(html: string) {
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true');
  Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(f);
  const doc = f.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  const go = () => {
    f.contentWindow?.focus();
    f.contentWindow?.print();
    setTimeout(() => f.remove(), 1000);
  };
  if (doc.readyState === 'complete') setTimeout(go, 50);
  else f.onload = go;
}

export const printReceipt = (r: ReceiptData) => printHtml(receiptHtml(r));
