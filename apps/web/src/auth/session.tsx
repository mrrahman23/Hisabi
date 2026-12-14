import { createMongoAbility } from '@casl/ability';
import { unpackRules } from '@casl/ability/extra';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { type AppAbility, canOn, canUse } from '@erp/authz';
import { api } from '@/lib/api';

export interface Assignment {
  id: string;
  roleId: string;
  roleName: string;
  scopeType: string;
  scopeId: string | null;
  validFrom: string | null;
  validTo: string | null;
}
export interface Me {
  user: { id: string; email: string; displayName: string; locale: string; kind: string; status: string; assignments: Assignment[] };
  /** The user's own UI preferences, e.g. `toursSeen`. Change with useUpdatePreferences(). */
  preferences: Record<string, unknown>;
  tenantId: string;
  permissions: string[];
  rules: unknown[];
}

interface SessionValue {
  me: Me;
  ability: AppAbility;
  /** Can the user use this permission somewhere (menus, buttons, routes)? */
  can: (permission: string) => boolean;
  /** Can the user act on this specific document (branch, amount, date conditions)? */
  canOnDoc: (permission: string, doc: Record<string, unknown>) => boolean;
}
const Ctx = createContext<SessionValue | null>(null);

export const meQueryKey = ['me'] as const;

export function useMeQuery(enabled: boolean) {
  return useQuery({ queryKey: meQueryKey, queryFn: () => api<Me>('/v1/iam/me'), enabled, staleTime: 60_000 });
}

/**
 * Shallow-merge preferences on the server (`null` removes a key). The cached `me` updates at once,
 * so the UI doesn't wait; on failure it rolls back.
 */
export function useUpdatePreferences() {
  const qc = useQueryClient();
  return useMutation<Record<string, unknown>, Error, Record<string, unknown>, { prev?: Me }>({
    mutationFn: (patch) => api<Record<string, unknown>>('/v1/iam/me/preferences', { method: 'PATCH', body: patch }),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: meQueryKey });
      const prev = qc.getQueryData<Me>(meQueryKey);
      if (prev) qc.setQueryData<Me>(meQueryKey, { ...prev, preferences: mergePrefs(prev.preferences ?? {}, patch) });
      return { prev };
    },
    onError: (_e, _patch, ctx) => { if (ctx?.prev) qc.setQueryData(meQueryKey, ctx.prev); },
    onSuccess: (prefs) => qc.setQueryData<Me>(meQueryKey, (m) => (m ? { ...m, preferences: prefs } : m)),
  });
}

export function mergePrefs(prefs: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = { ...prefs, ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === null) delete out[k];
  return out;
}

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const value = useMemo<SessionValue>(() => {
    // Same CASL rules the API evaluates, so the UI and the server agree.
    const ability = createMongoAbility(unpackRules(me.rules as never)) as AppAbility;
    const known = new Set(me.permissions);
    return {
      me,
      ability,
      can: (p) => known.has(p) || safe(() => canUse(ability, p)),
      canOnDoc: (p, doc) => safe(() => canOn(ability, p, doc)),
    };
  }, [me]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const safe = (fn: () => boolean) => {
  try { return fn(); } catch { return false; }
};

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

/** `const canCreate = useCan('iam.role:create')` */
export const useCan = (permission: string | undefined): boolean => {
  const { can } = useSession();
  return permission ? can(permission) : true;
};

/** Render children only when the user holds the permission. */
export function Can({ permission, children, fallback = null }: { permission: string; children: ReactNode; fallback?: ReactNode }) {
  return <>{useCan(permission) ? children : fallback}</>;
}
