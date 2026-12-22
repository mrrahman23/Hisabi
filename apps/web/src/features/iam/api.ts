import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  CreateAssignmentInput,
  CreatePolicyInput,
  CreateRoleInput,
  CreateUserInput,
  CreateWorkflowInput,
  DecisionInput,
  UpdateRoleInput,
  UpdateUserInput,
} from '@erp/iam-contracts';
import { type Assignment, useCan } from '@/auth/session';
import { api } from '@/lib/api';
import { useApiMutation } from '@/lib/query';

/* ---------- types (API response shapes) ---------- */
export interface Role { id: string; code: string | null; name: string; description: string; isSystem: boolean; permissions: string[] }
export interface User { id: string; idpSubject: string; email: string; displayName: string; kind: 'human' | 'service'; locale: string; status: 'active' | 'suspended'; createdAt: string; updatedAt: string }
export interface UserDetail extends User { assignments: Assignment[] }
export interface PermissionInfo { key: string; description: string; scopes: string[]; sensitive: boolean }
export interface Catalog { modules: Record<string, PermissionInfo[]>; roleTemplates: { code: string; name: string; description: string; permissions: string[] }[] }
export interface Policy { id: string; subjectType: 'user' | 'role'; subjectId: string; effect: 'allow' | 'deny'; permission: string; conditions: Record<string, unknown> | null; fields: string[] | null; description: string; createdBy: string | null; createdAt: string }
export interface WorkflowStep { id: string; seq: number; name: string; approverType: 'role' | 'user'; approverRef: string; requiredApprovals: number; slaHours: number | null }
export interface Workflow { id: string; code: string; version: number; name: string; documentType: string; condition: Record<string, unknown> | null; priority: number; allowSelfApproval: boolean; isActive: boolean; createdAt: string; steps: WorkflowStep[] }
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export interface ApprovalRequest { id: string; documentType: string; documentId: string; definitionId: string; snapshot: Record<string, unknown>; requestedBy: string; requestedByName?: string | null; currentSeq: number; status: ApprovalStatus; createdAt: string; decidedAt: string | null }
export interface ApprovalAction { id: string; requestId: string; seq: number; actorId: string; decision: 'approve' | 'reject'; comment: string | null; createdAt: string }
export interface ApprovalDetail extends ApprovalRequest { steps: WorkflowStep[]; actions: ApprovalAction[]; names?: Record<string, string> }
export interface AuditEntry { seq: string; id: string; actor_id: string | null; action: string; entity_type: string; entity_id: string | null; before: unknown; after: unknown; ip: string | null; request_id: string | null; created_at: string; hash: string }
export interface EffectiveAccess { permissions: string[]; rules: unknown[] }

/* ---------- query keys: ['iam', resource, ...params] ---------- */
export const iamKeys = {
  all: ['iam'] as const,
  catalog: ['iam', 'permissions'] as const,
  roles: ['iam', 'roles'] as const,
  role: (id: string) => ['iam', 'roles', id] as const,
  users: (search?: string) => ['iam', 'users', { search }] as const,
  user: (id: string) => ['iam', 'users', id] as const,
  access: (id: string) => ['iam', 'users', id, 'access'] as const,
  policies: (f: object) => ['iam', 'policies', f] as const,
  workflows: ['iam', 'workflows'] as const,
  approvals: (f: object) => ['iam', 'approvals', f] as const,
  approval: (id: string) => ['iam', 'approvals', id] as const,
  audit: (f: object) => ['iam', 'audit', f] as const,
};
/** IAM writes can change the current user's own permissions, so /me is refreshed too. */
const ALL = [iamKeys.all, ['me']] as const;

/* ---------- catalog & roles ---------- */
export const useCatalog = () => useQuery({ queryKey: iamKeys.catalog, queryFn: () => api<Catalog>('/v1/iam/permissions'), staleTime: 5 * 60_000 });
export const useRoles = (enabled = true) => useQuery({ enabled, queryKey: iamKeys.roles, queryFn: () => api<Role[]>('/v1/iam/roles') });
export const useRole = (id: string | undefined) =>
  useQuery({ queryKey: iamKeys.role(id ?? ''), queryFn: () => api<Role>(`/v1/iam/roles/${id}`), enabled: !!id });

export const useCreateRole = () =>
  useApiMutation((body: CreateRoleInput) => api<Role>('/v1/iam/roles', { method: 'POST', body }), { invalidate: ALL, success: (r) => `Role "${r.name}" created` });
export const useUpdateRole = (id: string) =>
  useApiMutation((body: UpdateRoleInput) => api<Role>(`/v1/iam/roles/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'Role saved' });
export const useDeleteRole = () =>
  useApiMutation((id: string) => api<void>(`/v1/iam/roles/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Role deleted' });

/* ---------- users ---------- */
export const useUsers = (search?: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: iamKeys.users(search),
    queryFn: () => api<User[]>('/v1/iam/users', { query: { search, limit: 200 } }),
    placeholderData: keepPreviousData,
  });
export const useUser = (id: string) => useQuery({ queryKey: iamKeys.user(id), queryFn: () => api<UserDetail>(`/v1/iam/users/${id}`) });
export const useUserAccess = (id: string, enabled = true) =>
  useQuery({ queryKey: iamKeys.access(id), queryFn: () => api<EffectiveAccess>(`/v1/iam/users/${id}/access`), enabled });

export const useCreateUser = () =>
  useApiMutation((body: CreateUserInput) => api<User>('/v1/iam/users', { method: 'POST', body }), { invalidate: ALL, success: (u) => `${u.displayName} added` });
export const useUpdateUser = (id: string) =>
  useApiMutation((body: UpdateUserInput) => api<User>(`/v1/iam/users/${id}`, { method: 'PATCH', body }), { invalidate: ALL, success: 'User updated' });
export const useAddAssignment = (userId: string) =>
  useApiMutation((body: CreateAssignmentInput) => api<Assignment>(`/v1/iam/users/${userId}/assignments`, { method: 'POST', body }), { invalidate: ALL, success: 'Role assigned' });
export const useRemoveAssignment = (userId: string) =>
  useApiMutation((assignmentId: string) => api<void>(`/v1/iam/users/${userId}/assignments/${assignmentId}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Role removed' });

/* ---------- policies ---------- */
export const usePolicies = (f: { subjectType?: string; subjectId?: string } = {}) =>
  useQuery({ queryKey: iamKeys.policies(f), queryFn: () => api<Policy[]>('/v1/iam/policies', { query: f }) });
export const useCreatePolicy = () =>
  useApiMutation((body: CreatePolicyInput) => api<Policy>('/v1/iam/policies', { method: 'POST', body }), { invalidate: ALL, success: 'Policy created' });
export const useDeletePolicy = () =>
  useApiMutation((id: string) => api<void>(`/v1/iam/policies/${id}`, { method: 'DELETE' }), { invalidate: ALL, success: 'Policy deleted' });

/* ---------- workflows ---------- */
export const useWorkflows = () => useQuery({ queryKey: iamKeys.workflows, queryFn: () => api<Workflow[]>('/v1/iam/workflows') });
export const useCreateWorkflow = () =>
  useApiMutation((body: CreateWorkflowInput) => api<Workflow>('/v1/iam/workflows', { method: 'POST', body }), {
    invalidate: [iamKeys.workflows],
    success: (w) => `Workflow "${w.name}" saved (version ${w.version})`,
  });
export const useRetireWorkflow = () =>
  useApiMutation((code: string) => api<void>(`/v1/iam/workflows/${encodeURIComponent(code)}`, { method: 'DELETE' }), { invalidate: [iamKeys.workflows], success: 'Workflow retired' });

/* ---------- approvals ---------- */
export const useApprovals = (f: { mine?: boolean; status?: ApprovalStatus }) =>
  useQuery({
    queryKey: iamKeys.approvals(f),
    queryFn: () => api<ApprovalRequest[]>('/v1/iam/approvals', { query: { mine: f.mine ? 'true' : undefined, status: f.status, limit: 200 } }),
    refetchInterval: 60_000,
  });
export const useApproval = (id: string) => useQuery({ queryKey: iamKeys.approval(id), queryFn: () => api<ApprovalDetail>(`/v1/iam/approvals/${id}`) });
export const useDecide = (id: string) =>
  useApiMutation((body: DecisionInput) => api<ApprovalDetail>(`/v1/iam/approvals/${id}/decision`, { method: 'POST', body }), {
    invalidate: [['iam', 'approvals']],
    success: (r) => (r.status === 'pending' ? 'Recorded; waiting for the next approver' : `Request ${r.status}`),
  });

/* ---------- audit ---------- */
export const useAudit = (f: { entityType?: string; entityId?: string; offset?: number }) =>
  useQuery({
    queryKey: iamKeys.audit(f),
    queryFn: () => api<AuditEntry[]>('/v1/iam/audit', { query: { ...f, limit: 50 } }),
    placeholderData: keepPreviousData,
  });
export const verifyAudit = () => api<{ intact: boolean; brokenAtSeq: string | null }>('/v1/iam/audit/verify');

/** Lookup maps for showing names instead of ids. */
/** Names for user and role ids; `known` (names the server sent with a document) is used first. Lists are only fetched when readable. */
export function useNameLookup(known?: Record<string, string>) {
  const users = useUsers(undefined, useCan('iam.user:read'));
  const roles = useRoles(useCan('iam.role:read'));
  const userName = (id: string | null | undefined) => (id && (known?.[id] ?? users.data?.find((u) => u.id === id)?.displayName)) || (id ? `${id.slice(0, 8)}…` : '—');
  const roleName = (id: string) => known?.[id] ?? roles.data?.find((r) => r.id === id)?.name ?? `${id.slice(0, 8)}…`;
  return { userName, roleName, users: users.data ?? [], roles: roles.data ?? [] };
}
