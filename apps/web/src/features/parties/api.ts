import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { PartyGroupInput, PartyInput, PartyKind, UpdatePartyGroupInput, UpdatePartyInput } from '@erp/parties-contracts';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

const base = '/v1/parties';
const ALL = [['parties']] as const;

export interface PartyGroup { id: string; code: string; name: string; kind: PartyKind; description: string | null; sort: number; isActive: boolean; partyCount: number }
export interface Party {
  id: string; code: string; name: string; nameLocal: string | null; isCustomer: boolean; isSupplier: boolean;
  customerGroupId: string | null; supplierGroupId: string | null; customerGroupName: string | null; supplierGroupName: string | null;
  contactName: string | null; phone: string | null; email: string | null; address: string | null; city: string | null; taxId: string | null;
  creditDays: number; creditLimit: string | null; vatCode: string | null; vdsCode: string | null; tdsCode: string | null; notes: string | null; isActive: boolean; createdAt: string; updatedAt: string;
}
export interface PartyQuery { search?: string; kind?: PartyKind; groupId?: string; status?: 'active' | 'inactive' | 'all'; limit?: number; offset?: number }

export const usePartyGroups = (enabled = true) =>
  useQuery({ queryKey: ['parties', 'groups'], queryFn: () => api<PartyGroup[]>(`${base}/groups`), staleTime: 60_000, enabled });
export const useCreatePartyGroup = () =>
  useApiMutation((body: PartyGroupInput) => api<PartyGroup>(`${base}/groups`, { method: 'POST', body }), { invalidate: ALL, success: (g) => `${g.name} added` });
export const useUpdatePartyGroup = () =>
  useApiMutation(({ id, ...body }: UpdatePartyGroupInput & { id: string }) => api<PartyGroup>(`${base}/groups/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (g) => `${g.name} saved` });

export const useParties = (q: PartyQuery, enabled = true) =>
  useQuery({
    queryKey: ['parties', 'list', q],
    queryFn: () => api<{ total: number; items: Party[] }>(base, { query: { ...q } }),
    placeholderData: keepPreviousData,
    enabled,
  });
export const useParty = (id: string | undefined) =>
  useQuery({ queryKey: ['parties', 'one', id], queryFn: () => api<Party>(`${base}/${id}`), enabled: !!id, staleTime: 60_000 });
export const useCreateParty = () =>
  useApiMutation((body: PartyInput) => api<Party>(base, { method: 'POST', body }), { invalidate: ALL, success: (p) => `${p.name} added (${p.code})` });
export const useUpdateParty = () =>
  useApiMutation(({ id, ...body }: UpdatePartyInput & { id: string }) => api<Party>(`${base}/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: (p) => `${p.name} saved` });

export const roleLabel = (p: Pick<Party, 'isCustomer' | 'isSupplier'>) => (p.isCustomer && p.isSupplier ? 'Customer & supplier' : p.isCustomer ? 'Customer' : 'Supplier');
