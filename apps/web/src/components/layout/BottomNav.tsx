import { Menu } from 'lucide-react';
import { useState } from 'react';
import { NavLink } from 'react-router';
import { useLabel } from '@/app/label';
import type { NavItem, NavSection } from '@/app/types';
import { Sheet } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { NavList } from './Sidebar';

/** Phone navigation: pinned items plus a "More" sheet with everything else. */
export function BottomNav({ items, sections }: { items: NavItem[]; sections: NavSection[] }) {
  const [open, setOpen] = useState(false);
  const label = useLabel();
  const { t } = useI18n();
  const pinned = items.filter((i) => i.mobile).slice(0, 4);
  return (
    <>
      <nav data-tour="bottom-nav" className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 backdrop-blur md:hidden" aria-label="Bottom">
        <ul className="grid" style={{ gridTemplateColumns: `repeat(${pinned.length + 1}, minmax(0, 1fr))` }}>
          {pinned.map((i) => (
            <li key={i.to}>
              <NavLink
                to={i.to}
                end={i.end ?? i.to === '/'}
                className={({ isActive }) =>
                  cn('flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground', isActive && 'text-primary')
                }
              >
                <i.icon className="size-5" />
                <span className="max-w-full truncate px-1">{label(i.label)}</span>
              </NavLink>
            </li>
          ))}
          <li>
            <button onClick={() => setOpen(true)} className="flex h-16 w-full flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground">
              <Menu className="size-5" />
              {t('nav.more')}
            </button>
          </li>
        </ul>
      </nav>
      <Sheet open={open} onOpenChange={setOpen} title={t('nav.more')} side="bottom">
        <NavList sections={sections} onNavigate={() => setOpen(false)} />
      </Sheet>
    </>
  );
}
