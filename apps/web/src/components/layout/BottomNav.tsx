import { Menu } from 'lucide-react';
import { useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import { useLabel } from '@/app/label';
import type { NavItem, NavSection } from '@/app/types';
import { Sheet } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useSlidingPill } from '@/lib/motion';
import { cn } from '@/lib/utils';
import { NavList } from './Sidebar';

/** Phone navigation: pinned items plus a "More" sheet with everything else. */
export function BottomNav({ items, sections }: { items: NavItem[]; sections: NavSection[] }) {
  const [open, setOpen] = useState(false);
  const label = useLabel();
  const { t } = useI18n();
  const pinned = items.filter((i) => i.mobile).slice(0, 4);
  const { pathname } = useLocation();
  const track = useRef<HTMLUListElement>(null);
  const pill = useRef<HTMLLIElement>(null);
  useSlidingPill(track, pill, pathname);
  return (
    <>
      <nav data-tour="bottom-nav" className="fixed inset-x-2.5 bottom-[max(10px,env(safe-area-inset-bottom))] z-40 rounded-[26px] border bg-card/95 p-1.5 shadow-pop backdrop-blur-md md:hidden" aria-label="Bottom">
        <ul ref={track} className="relative grid gap-1" style={{ gridTemplateColumns: `repeat(${pinned.length + 1}, minmax(0, 1fr))` }}>
          <li ref={pill} role="presentation" aria-hidden className="pointer-events-none absolute inset-0 bg-primary opacity-0" style={{ ["--pill-radius" as string]: "20px" }} />
          {pinned.map((i) => (
            <li key={i.to}>
              <NavLink
                to={i.to}
                end={i.end ?? i.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'relative flex h-[58px] flex-col items-center justify-center gap-[3px] rounded-[20px] text-[11px] font-semibold tracking-[-0.015em] text-muted-foreground transition-colors duration-300',
                    isActive && 'text-primary-foreground',
                  )
                }
              >
                <i.icon className="size-5" />
                <span className="max-w-full truncate px-1">{label(i.label)}</span>
              </NavLink>
            </li>
          ))}
          <li>
            <button onClick={() => setOpen(true)} className="relative flex h-[58px] w-full flex-col items-center justify-center gap-[3px] rounded-[20px] text-[11px] font-semibold tracking-[-0.015em] text-muted-foreground active:bg-foreground/[0.055]">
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
