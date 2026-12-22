import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { LocationKind } from '@erp/org-contracts';
import { useSession, useUpdatePreferences } from '@/auth/session';
import { api } from '@/lib/api';

/** Where the signed-in user works (GET /v1/org/places): only the places their roles reach. */
export interface Places {
  /** A role for the whole organization: "everywhere" means every company. */
  all: boolean;
  companies: {
    id: string; code: string; name: string; selectable: boolean;
    branches: { id: string; code: string; name: string; selectable: boolean; locations: { id: string; code: string; name: string; kind: LocationKind; holdsStock: boolean }[] }[];
  }[];
}

export type PlaceType = 'company' | 'branch' | 'location';
/** The place the user is working in: pages open filtered to it and new entries default to it. */
export interface ActivePlace { type: PlaceType; id: string; name: string; companyId: string; branchId: string | null }

const PREF = 'activePlace';

export const usePlaces = () => useQuery({ queryKey: ['org', 'places'], queryFn: () => api<Places>('/v1/org/places'), staleTime: 300_000 });

/** Every place the user can pick, in tree order. */
export function placeList(p: Places | undefined): (ActivePlace & { depth: number; selectable: boolean; hint?: string })[] {
  const out: (ActivePlace & { depth: number; selectable: boolean; hint?: string })[] = [];
  const many = (p?.companies.length ?? 0) > 1;
  for (const c of p?.companies ?? []) {
    if (many || c.selectable) out.push({ type: 'company', id: c.id, name: c.name, companyId: c.id, branchId: null, depth: 0, selectable: c.selectable });
    const d = many || c.selectable ? 1 : 0;
    for (const b of c.branches) {
      out.push({ type: 'branch', id: b.id, name: b.name, companyId: c.id, branchId: b.id, depth: d, selectable: b.selectable });
      for (const l of b.locations) out.push({ type: 'location', id: l.id, name: l.name, companyId: c.id, branchId: b.id, depth: d + 1, selectable: true, hint: l.kind });
    }
  }
  return out;
}

/**
 * The active place, kept in the user's preferences so it follows them across devices.
 * `null` means everywhere the user works. It narrows what pages show; it grants nothing.
 */
export function useActivePlace() {
  const { me } = useSession();
  const places = usePlaces();
  const save = useUpdatePreferences();
  const pref = me.preferences?.[PREF] as { type: PlaceType; id: string } | undefined;
  const list = useMemo(() => placeList(places.data), [places.data]);
  const active = useMemo(() => (pref ? list.find((x) => x.selectable && x.type === pref.type && x.id === pref.id) ?? null : null), [list, pref]);
  return {
    active: active ? { type: active.type, id: active.id, name: active.name, companyId: active.companyId, branchId: active.branchId } as ActivePlace : null,
    places: places.data,
    list,
    /** Worth a switcher only when the user works in two or more locations. */
    canSwitch: list.filter((x) => x.type === 'location').length > 1,
    setActive: (p: { type: PlaceType; id: string } | null) => save.mutate({ [PREF]: p ? { type: p.type, id: p.id } : null }),
  };
}
