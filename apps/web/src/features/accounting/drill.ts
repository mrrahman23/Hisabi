import type { AccountSelector, ReportDrill } from '@erp/accounting-contracts';

/** The period a click carries along: a report column's dates. */
export interface DrillPeriod { from?: string | null | undefined; to?: string | null | undefined }

const qs = (o: Record<string, string | string[] | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    p.set(k, Array.isArray(v) ? v.join(',') : v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Selector <-> URL (the same parameters the trial-balance API accepts). */
export const selectorParams = (s: AccountSelector) => ({
  types: s.types, subtypes: s.subtypes, excludeSubtypes: s.excludeSubtypes, accountIds: s.accountIds, codeFrom: s.codeFrom, codeTo: s.codeTo,
});
export function selectorFromSearch(p: URLSearchParams): AccountSelector {
  const list = (k: string) => p.get(k)?.split(',').filter(Boolean);
  const sel: Record<string, unknown> = {
    types: list('types'), subtypes: list('subtypes'), excludeSubtypes: list('excludeSubtypes'), accountIds: list('accountIds'),
    codeFrom: p.get('codeFrom') ?? undefined, codeTo: p.get('codeTo') ?? undefined,
  };
  for (const k of Object.keys(sel)) if (sel[k] === undefined) delete sel[k];
  return sel as AccountSelector;
}

export const ledgerUrl = (accountId: string, p: DrillPeriod = {}) => `/accounting/reports/ledger${qs({ accountId, from: p.from, to: p.to })}`;
export const groupUrl = (select: AccountSelector, p: DrillPeriod = {}, title?: string) =>
  `/accounting/reports/group${qs({ ...selectorParams(select), from: p.from, to: p.to, title })}`;
export const reportUrl = (code: string, p: DrillPeriod = {}) => `/accounting/reports/view/${code}${qs({ asOf: p.to })}`;

/**
 * Where a report row leads: statement -> group ledger view -> account ledger -> journal.
 * `label` names the group view ("Operating expenses").
 */
export function drillUrl(drill: ReportDrill | undefined, p: DrillPeriod, label?: string): string | null {
  if (!drill) return null;
  switch (drill.type) {
    case 'ledger': return ledgerUrl(drill.accountId, p);
    case 'accounts': return groupUrl(drill.select, p, label);
    case 'report': return reportUrl(drill.code, p);
  }
}
