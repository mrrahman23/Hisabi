import { Decimal } from 'decimal.js';
import type { AccountSelector, ReportDefinition, ReportResultRow, ReportRow } from '@erp/accounting-contracts';
import { compile, ExprError } from './expr.js';

export interface AccountInfo {
  id: string;
  code: string;
  name: string;
  type: string;
  subtype: string | null;
  parentId: string | null;
  isGroup: boolean;
  path: string;
  depth: number;
}

export interface Movement { opening: Decimal; debit: Decimal; credit: Decimal }
export type Balances = Map<string, Movement>;

/** A period column after presets are resolved; the service fetches `balances` for it. */
export interface ResolvedPeriodColumn { kind: 'period'; key: string; label: string; from: string | null; to: string; balances: Balances }
export interface ResolvedFormulaColumn { kind: 'formula'; key: string; label: string; formula: string; format: 'amount' | 'percent' }
export type ResolvedColumn = ResolvedPeriodColumn | ResolvedFormulaColumn;

const ZERO = new Decimal(0);

export function validateDefinition(def: ReportDefinition): void {
  const rowKeys = new Set<string>();
  for (const r of def.rows) {
    if (rowKeys.has(r.key)) throw new ExprError(`Duplicate row key "${r.key}"`);
    if (r.kind === 'formula') {
      for (const ref of compile(r.formula).refs) {
        if (!rowKeys.has(ref)) throw new ExprError(`Row "${r.key}": "${ref}" must be a row defined above it`);
      }
    }
    rowKeys.add(r.key);
  }
  const colKeys = new Set<string>();
  for (const c of def.columns) {
    if (colKeys.has(c.key)) throw new ExprError(`Duplicate column key "${c.key}"`);
    if (c.kind === 'formula') {
      for (const ref of compile(c.formula).refs) {
        if (!colKeys.has(ref)) throw new ExprError(`Column "${c.key}": "${ref}" must be a column defined before it`);
      }
    }
    colKeys.add(c.key);
  }
}

/** Posting accounts selected by a row. Choosing a group by id selects everything below it. */
export function selectAccounts(accounts: AccountInfo[], sel: AccountSelector): AccountInfo[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const pickedPaths = (sel.accountIds ?? []).map((id) => byId.get(id)?.path).filter((p): p is string => !!p);
  return accounts.filter((a) => {
    if (a.isGroup) return false;
    if (sel.types?.length && !sel.types.includes(a.type as never)) return false;
    if (sel.subtypes?.length && !(a.subtype && sel.subtypes.includes(a.subtype as never))) return false;
    if (sel.excludeSubtypes?.length && a.subtype && sel.excludeSubtypes.includes(a.subtype as never)) return false;
    if (sel.codeFrom && a.code < sel.codeFrom) return false;
    if (sel.codeTo && a.code > sel.codeTo) return false;
    if (sel.accountIds?.length && !pickedPaths.some((p) => a.path.startsWith(p))) return false;
    return true;
  });
}

function measureOf(m: Movement | undefined, measure: string, sign: 'debit' | 'credit'): Decimal {
  const mv = m ?? { opening: ZERO, debit: ZERO, credit: ZERO };
  let v: Decimal;
  switch (measure) {
    case 'opening': v = mv.opening; break;
    case 'debit': return mv.debit;
    case 'credit': return mv.credit;
    case 'movement': v = mv.debit.minus(mv.credit); break;
    default: v = mv.opening.plus(mv.debit).minus(mv.credit);
  }
  return sign === 'credit' ? v.neg() : v;
}

const fmt = (d: Decimal | null, format: 'amount' | 'percent') =>
  d === null ? null : (format === 'percent' ? d.times(100) : d).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

/**
 * Evaluate a report: account rows sum their selected posting accounts per period column, formula
 * rows combine earlier rows, formula columns combine earlier columns. Optional expansion
 * shows the second-level groups ('top') or every posting account ('leaf') beneath a row.
 */
export function evaluateReport(def: ReportDefinition, accounts: AccountInfo[], columns: ResolvedColumn[]): ReportResultRow[] {
  validateDefinition(def);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const periodCols = columns.filter((c): c is ResolvedPeriodColumn => c.kind === 'period');
  const formulaCols = columns.filter((c): c is ResolvedFormulaColumn => c.kind === 'formula');
  const rowTotals = new Map<string, Map<string, Decimal | null>>(); // rowKey -> colKey -> value
  const out: ReportResultRow[] = [];

  const withFormulaCols = (vals: Map<string, Decimal | null>) => {
    for (const fc of formulaCols) {
      vals.set(fc.key, compile(fc.formula).evaluate((ref) => vals.get(ref) ?? null));
    }
    return vals;
  };
  const toValues = (vals: Map<string, Decimal | null>) => {
    const o: Record<string, string | null> = {};
    for (const c of columns) o[c.key] = fmt(vals.get(c.key) ?? null, c.kind === 'formula' ? c.format : 'amount');
    return o;
  };
  const sumFor = (accs: AccountInfo[], row: Extract<ReportRow, { kind: 'accounts' }>) => {
    const vals = new Map<string, Decimal | null>();
    for (const pc of periodCols) {
      vals.set(pc.key, accs.reduce((s, a) => s.plus(measureOf(pc.balances.get(a.id), row.measure, row.sign)), ZERO));
    }
    return withFormulaCols(vals);
  };
  const isZero = (vals: Map<string, Decimal | null>) => periodCols.every((pc) => (vals.get(pc.key) ?? ZERO).isZero());

  for (const row of def.rows) {
    if (row.kind === 'header') {
      out.push({ key: row.key, label: row.label, kind: 'header', level: 0, format: 'amount', values: {} });
      continue;
    }
    if (row.kind === 'formula') {
      const vals = new Map<string, Decimal | null>();
      for (const pc of periodCols) {
        vals.set(pc.key, compile(row.formula).evaluate((ref) => rowTotals.get(ref)?.get(pc.key) ?? null));
      }
      withFormulaCols(vals);
      rowTotals.set(row.key, vals);
      const o: Record<string, string | null> = {};
      for (const c of columns) {
        const f = row.format === 'percent' ? 'percent' : c.kind === 'formula' ? c.format : 'amount';
        o[c.key] = fmt(vals.get(c.key) ?? null, f);
      }
      out.push({
        key: row.key, label: row.label, kind: 'formula', level: 0, format: row.format, emphasis: row.emphasis, values: o,
        ...(row.drillTo ? { drill: { type: 'report', code: row.drillTo } as const } : {}),
      });
      continue;
    }

    const leaves = selectAccounts(accounts, row.select);
    const totals = sumFor(leaves, row);
    rowTotals.set(row.key, totals);
    out.push({
      key: row.key, label: row.label, kind: 'accounts', level: 0, format: 'amount', values: toValues(totals),
      drill: row.drillTo ? { type: 'report', code: row.drillTo } : { type: 'accounts', select: row.select },
    });

    if (row.expand === 'none') continue;
    const leafRow = (a: AccountInfo, level: number): ReportResultRow | null => {
      const v = sumFor([a], row);
      if (row.hideZero && isZero(v)) return null;
      return {
        key: `${row.key}:${a.id}`, label: a.name, kind: 'account', level, accountId: a.id, accountCode: a.code, format: 'amount', values: toValues(v),
        drill: { type: 'ledger', accountId: a.id },
      };
    };
    if (row.expand === 'leaf') {
      for (const a of [...leaves].sort((x, y) => x.code.localeCompare(y.code))) {
        const r = leafRow(a, 1);
        if (r) out.push(r);
      }
      continue;
    }
    // 'top': group leaves by their second-level ancestor (e.g. Current Assets), then list the leaves
    const groups = new Map<string, AccountInfo[]>();
    for (const a of leaves) {
      const ids = a.path.split('/').filter(Boolean);
      const gid = ids.length > 2 ? ids[1]! : a.id;
      groups.set(gid, [...(groups.get(gid) ?? []), a]);
    }
    const ordered = [...groups.entries()].sort(([a], [b]) => (byId.get(a)?.code ?? '').localeCompare(byId.get(b)?.code ?? ''));
    for (const [gid, accs] of ordered) {
      const g = byId.get(gid)!;
      if (accs.length === 1 && accs[0]!.id === gid) {
        const r = leafRow(g, 1);
        if (r) out.push(r);
        continue;
      }
      const gv = sumFor(accs, row);
      if (row.hideZero && isZero(gv)) continue;
      out.push({
        key: `${row.key}:${gid}`, label: g.name, kind: 'account', level: 1, accountId: g.id, accountCode: g.code, format: 'amount', values: toValues(gv),
        // the group's accounts, still limited by the row's own selection
        drill: { type: 'accounts', select: { ...row.select, accountIds: [gid] } },
      });
      for (const a of accs.sort((x, y) => x.code.localeCompare(y.code))) {
        const r = leafRow(a, 2);
        if (r) out.push(r);
      }
    }
  }
  return out;
}
