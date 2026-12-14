import { Decimal } from 'decimal.js';
import type { JournalType, PostingRuleDefinition } from '@erp/accounting-contracts';
import { compile, readPath, renderTemplate } from './expr.js';

export class RuleError extends Error {}

export interface RuleLineOut {
  side: 'debit' | 'credit';
  accountCode: string;
  amount: Decimal;
  description: string | null;
  costCenterCode: string | null;
  branchId: string | null;
  partyId: string | null;
}

export interface RuleOutput {
  journalType: JournalType;
  date: string;
  memo: string;
  reference: string | null;
  lines: RuleLineOut[];
}

function toDecimal(v: unknown): Decimal | null {
  if (typeof v === 'number' && Number.isFinite(v)) return new Decimal(v);
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return new Decimal(v.trim());
  return null;
}
const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

/**
 * Apply a posting rule to an event payload. Pure: account codes are resolved to ids by the caller.
 * Negative amounts flip the side (e.g. a negative discount line), zero lines are skipped.
 */
export function applyRule(def: PostingRuleDefinition, payload: Record<string, unknown>, occurredAt: string): RuleOutput {
  let date = occurredAt;
  if (def.date) {
    const d = readPath(def.date, payload);
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(d)) throw new RuleError(`Date field ${def.date} must be YYYY-MM-DD`);
    date = d.slice(0, 10);
  }

  const lines: RuleLineOut[] = [];
  def.lines.forEach((rl, idx) => {
    const amountExpr = compile(rl.amount);
    let items: unknown[] = [undefined];
    if (rl.forEach) {
      const arr = readPath(rl.forEach, payload);
      if (!Array.isArray(arr)) throw new RuleError(`Line ${idx + 1}: ${rl.forEach} is not a list`);
      items = arr;
    }
    for (const item of items) {
      const missing: string[] = [];
      const amount = amountExpr.evaluate((ref) => {
        const v = toDecimal(readPath(ref, payload, item));
        if (v === null) missing.push(ref);
        return v;
      });
      if (amount === null) {
        throw new RuleError(`Line ${idx + 1}: amount "${rl.amount}" could not be computed${missing.length ? ` (missing or non-numeric: ${missing.join(', ')})` : ''}`);
      }
      const rounded = amount.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
      if (rounded.isZero()) continue;
      const accountCode = renderTemplate(rl.account, payload, item).trim();
      if (!accountCode) throw new RuleError(`Line ${idx + 1}: account "${rl.account}" resolved to nothing`);
      const flip = rounded.isNegative();
      lines.push({
        side: flip ? (rl.side === 'debit' ? 'credit' : 'debit') : rl.side,
        accountCode,
        amount: rounded.abs(),
        description: rl.description ? blankToNull(renderTemplate(rl.description, payload, item)) : null,
        costCenterCode: rl.costCenter ? blankToNull(renderTemplate(rl.costCenter, payload, item)) : null,
        branchId: rl.branchId ? blankToNull(renderTemplate(rl.branchId, payload, item)) : null,
        partyId: rl.partyId ? blankToNull(renderTemplate(rl.partyId, payload, item)) : null,
      });
    }
  });

  if (lines.length < 2) throw new RuleError('The rule produced fewer than two non-zero lines');
  const dr = lines.filter((l) => l.side === 'debit').reduce((s, l) => s.plus(l.amount), new Decimal(0));
  const cr = lines.filter((l) => l.side === 'credit').reduce((s, l) => s.plus(l.amount), new Decimal(0));
  if (!dr.eq(cr)) throw new RuleError(`The rule produced an unbalanced journal: debit ${dr.toFixed(2)}, credit ${cr.toFixed(2)}`);

  return {
    journalType: def.journalType,
    date,
    memo: renderTemplate(def.memo, payload).slice(0, 500),
    reference: def.reference ? blankToNull(renderTemplate(def.reference, payload))?.slice(0, 100) ?? null : null,
    lines,
  };
}
