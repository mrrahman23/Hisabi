import { describe, expect, it } from 'vitest';
import { amountInWords, integerInWords, voucherTitle } from './words';

describe('amount in words (Bangladeshi system)', () => {
  it('uses crore, lakh and thousand', () => {
    expect(integerInWords(123456789)).toBe('Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine');
    expect(integerInWords(100000)).toBe('One Lakh');
    expect(integerInWords(1005)).toBe('One Thousand Five');
    expect(integerInWords(0)).toBe('Zero');
  });
  it('writes taka and paisa', () => {
    expect(amountInWords('12500.50')).toBe('Taka Twelve Thousand Five Hundred and Paisa Fifty Only');
    expect(amountInWords('9700')).toBe('Taka Nine Thousand Seven Hundred Only');
  });
  it('titles vouchers by series', () => {
    expect(voucherTitle('CP', 'payment')).toBe('Cash Payment Voucher');
    expect(voucherTitle(null, 'general')).toBe('Journal Voucher');
  });
});
