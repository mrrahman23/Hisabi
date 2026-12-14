import Decimal from 'decimal.js';

const toDecimal = (v: string) => new Decimal(v || 0);

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen',
  'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n: number): string {
  if (n < 20) return ONES[n]!;
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}
function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', r ? below100(r) : ''].filter(Boolean).join(' ');
}

/** 12,34,56,789 -> "Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine" (Indian/Bangladeshi system). */
export function integerInWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${crore >= 100 ? integerInWords(crore) : below100(crore)} Crore`);
  n %= 1e7;
  const lakh = Math.floor(n / 1e5);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  n %= 1e5;
  const thousand = Math.floor(n / 1000);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  n %= 1000;
  if (n) parts.push(below1000(n));
  return parts.join(' ');
}

/** "Taka Twelve Thousand Five Hundred and Paisa Fifty Only" */
export function amountInWords(value: string, currency = 'BDT'): string {
  const d = toDecimal(value).abs().toDecimalPlaces(2);
  const taka = d.floor().toNumber();
  const paisa = d.minus(d.floor()).times(100).round().toNumber();
  const [major, minor] = currency === 'BDT' ? ['Taka', 'Paisa'] : [currency, 'Cents'];
  return `${major} ${integerInWords(taka)}${paisa ? ` and ${minor} ${below100(paisa)}` : ''} Only`;
}

/** Printed title of a journal by its number series / type. */
export function voucherTitle(series: string | null, journalType: string): string {
  const bySeries: Record<string, string> = { CP: 'Cash Payment Voucher', BP: 'Bank Payment Voucher', CR: 'Cash Receipt Voucher', BR: 'Bank Receipt Voucher' };
  const byType: Record<string, string> = {
    payment: 'Payment Voucher', receipt: 'Receipt Voucher', sales: 'Sales Voucher', purchase: 'Purchase Voucher', contra: 'Contra Voucher',
    opening: 'Opening Balance Voucher', adjustment: 'Adjustment Voucher',
  };
  return (series && bySeries[series]) || byType[journalType] || 'Journal Voucher';
}
