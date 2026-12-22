import { useMemo } from 'react';
import { modules } from '@/app/modules';
import type { CommandItem, NavItem, NavSection } from '@/app/types';
import { useSession } from '@/auth/session';

/** Navigation filtered to what the current user may use. Empty sections disappear. */
export function useNav(): { sections: NavSection[]; items: NavItem[]; commands: CommandItem[] } {
  const { can } = useSession();
  return useMemo(() => {
    // modules may add items to the same section (e.g. Organization into Administration): merge by id, first position wins
    const merged = new Map<string, NavSection>();
    for (const s of modules.flatMap((m) => m.nav ?? [])) {
      const have = merged.get(s.id);
      merged.set(s.id, have ? { ...have, items: [...have.items, ...s.items] } : s);
    }
    const sections = [...merged.values()]
      .map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || can(i.permission)) }))
      .filter((s) => s.items.length > 0);
    const commands = modules.flatMap((m) => m.commands ?? []).filter((c) => !c.permission || can(c.permission));
    return { sections, items: sections.flatMap((s) => s.items), commands };
  }, [can]);
}
