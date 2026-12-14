import { useMemo } from 'react';
import { modules } from '@/app/modules';
import type { CommandItem, NavItem, NavSection } from '@/app/types';
import { useSession } from '@/auth/session';

/** Navigation filtered to what the current user may use. Empty sections disappear. */
export function useNav(): { sections: NavSection[]; items: NavItem[]; commands: CommandItem[] } {
  const { can } = useSession();
  return useMemo(() => {
    const sections = modules
      .flatMap((m) => m.nav ?? [])
      .map((s) => ({ ...s, items: s.items.filter((i) => !i.permission || can(i.permission)) }))
      .filter((s) => s.items.length > 0);
    const commands = modules.flatMap((m) => m.commands ?? []).filter((c) => !c.permission || can(c.permission));
    return { sections, items: sections.flatMap((s) => s.items), commands };
  }, [can]);
}
