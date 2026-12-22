import { useQuery } from '@tanstack/react-query';
import type {
  BranchInput, CompanyInput, LocationInput, LocationKind, OrgSetupInput, UpdateBranchInput, UpdateCompanyInput, UpdateLocationInput,
} from '@erp/org-contracts';
import { useCan } from '@/auth/session';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

export interface OrgLocation { id: string; branchId: string; code: string; name: string; kind: LocationKind; holdsStock: boolean; address: string | null; isActive: boolean }
export interface OrgBranch { id: string; companyId: string; code: string; name: string; address: string | null; phone: string | null; isActive: boolean; locations: OrgLocation[] }
export interface OrgCompany {
  id: string; code: string; name: string; legalName: string | null; taxId: string | null; address: string | null; phone: string | null; email: string | null;
  isActive: boolean; branches: OrgBranch[];
}

export const orgKeys = { tree: ['org', 'tree'] as const };
/** Anything that shows stores or scopes depends on the org tree. */
const ALL = [['org'], ['inventory'], ['iam']] as const;
const base = '/v1/org';

/** The org tree; off (no request) for users who can't read it. */
export const useOrgTree = () => {
  const can = useCan('org.structure:read');
  return useQuery({ queryKey: orgKeys.tree, queryFn: () => api<OrgCompany[]>(`${base}/tree`), enabled: can, staleTime: 60_000 });
};

export const useOrgSetup = () => useApiMutation((body: OrgSetupInput) => api(`${base}/setup`, { method: 'POST', body }), { invalidate: ALL, success: 'Organization created' });
export const useCreateCompany = () => useApiMutation((body: CompanyInput) => api(`${base}/companies`, { method: 'POST', body }), { invalidate: ALL, success: 'Company added' });
export const useUpdateCompany = () => useApiMutation(({ id, ...body }: UpdateCompanyInput & { id: string }) => api(`${base}/companies/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Company saved' });
export const useCreateBranch = () => useApiMutation((body: BranchInput) => api(`${base}/branches`, { method: 'POST', body }), { invalidate: ALL, success: 'Branch added' });
export const useUpdateBranch = () => useApiMutation(({ id, ...body }: UpdateBranchInput & { id: string }) => api(`${base}/branches/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Branch saved' });
export const useCreateLocation = () => useApiMutation((body: LocationInput) => api(`${base}/locations`, { method: 'POST', body }), { invalidate: ALL, success: 'Location added' });
export const useUpdateLocation = () => useApiMutation(({ id, ...body }: UpdateLocationInput & { id: string }) => api(`${base}/locations/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Location saved' });

export type ScopeType = 'company' | 'branch' | 'location';

/** Every company, branch or location as a pickable option, with where it sits as the hint. */
export function scopeOptions(tree: OrgCompany[], type: ScopeType) {
  if (type === 'company') return tree.map((c) => ({ value: c.id, label: c.name, hint: c.code }));
  if (type === 'branch') return tree.flatMap((c) => c.branches.map((b) => ({ value: b.id, label: b.name, hint: `${c.name} · ${b.code}` })));
  return tree.flatMap((c) => c.branches.flatMap((b) => b.locations.map((l) => ({ value: l.id, label: l.name, hint: `${c.name} › ${b.name} · ${l.code}` }))));
}

/** "Branch: Dhanmondi" style name for an id, or null if not in the tree. */
export function scopeName(tree: OrgCompany[] | undefined, id: string): string | null {
  for (const c of tree ?? []) {
    if (c.id === id) return c.name;
    for (const b of c.branches) {
      if (b.id === id) return `${b.name} (${c.name})`;
      for (const l of b.locations) if (l.id === id) return `${l.name}, ${b.name}`;
    }
  }
  return null;
}
