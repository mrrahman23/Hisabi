import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Fragment, useRef } from 'react';
import { NavLink, useLocation } from 'react-router';
import { useLabel } from '@/app/label';
import type { NavSection } from '@/app/types';
import { Tooltip } from '@/components/ui';
import { useSlidingPill } from '@/lib/motion';
import { cn } from '@/lib/utils';

/** Rail items: soft pills. The current page sits on the accent pill, which slides from page to page. */
const item = (collapsed?: boolean) =>
  cn(
    'flex items-center gap-3 font-semibold text-muted-foreground transition-colors duration-300 hover:bg-foreground/[0.055] hover:text-foreground',
    collapsed ? 'size-[52px] justify-center rounded-[20px]' : 'h-11 rounded-[18px] px-3.5 text-sm',
  );
const active = 'text-primary-foreground hover:bg-transparent hover:text-primary-foreground';

export function NavList({ sections, collapsed, onNavigate, className }: { sections: NavSection[]; collapsed?: boolean; onNavigate?: () => void; className?: string }) {
  const label = useLabel();
  const { pathname } = useLocation();
  const track = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  useSlidingPill(track, pill, `${pathname}|${collapsed}`);
  return (
    <nav ref={track} className={cn('relative flex flex-col', collapsed ? 'items-center gap-2' : 'gap-4 p-3', className)} aria-label="Main">
      {/* the accent pill, behind the links; clip-path cuts it down to the current page */}
      <span ref={pill} aria-hidden className="pointer-events-none absolute inset-0 bg-primary opacity-0" style={{ ['--pill-radius' as string]: collapsed ? '20px' : '18px' }} />
      {sections.map((s, si) => (
        <Fragment key={s.id}>
          {collapsed && si > 0 && <div className="h-px w-8 bg-border" aria-hidden />}
          <div className="relative">
            {!collapsed && <div className="px-3.5 pb-1.5 text-xs font-bold text-muted-foreground">{label(s.label)}</div>}
            <ul className="space-y-1">
              {s.items.map((i) => {
                const link = (
                  <NavLink
                    to={i.to}
                    end={i.end ?? i.to === '/'}
                    onClick={onNavigate}
                    aria-label={collapsed ? label(i.label) : undefined}
                    className={({ isActive }) => cn(item(collapsed), isActive && active)}
                  >
                    <i.icon className={cn('shrink-0', collapsed ? 'size-[22px]' : 'size-[19px]')} />
                    {!collapsed && <span className="truncate">{label(i.label)}</span>}
                  </NavLink>
                );
                // the tooltip gets its own wrapper: Radix Slot would flatten NavLink's function className
                return <li key={i.to}>{collapsed ? <Tooltip side="right" content={label(i.label)}><span className="block">{link}</span></Tooltip> : link}</li>;
              })}
            </ul>
          </div>
        </Fragment>
      ))}
    </nav>
  );
}

/** Desktop rail: the menu and the collapse toggle (theme and colour live in the top bar). */
export function Sidebar({ sections, collapsed, onToggle }: { sections: NavSection[]; collapsed: boolean; onToggle: () => void }) {
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  const toggle = (
    <button onClick={onToggle} className={item(collapsed)} aria-label={toggleLabel}>
      {collapsed ? <PanelLeftOpen className="size-[22px]" /> : <PanelLeftClose className="size-[19px]" />}
      {!collapsed && <span>Collapse</span>}
    </button>
  );
  return (
    <aside
      data-tour="nav"
      data-vt="rail"
      className={cn(
        'sticky top-[100px] hidden max-h-[calc(100dvh-112px)] shrink-0 flex-col gap-3 self-start md:flex print:hidden',
        collapsed ? 'w-[66px]' : 'w-60',
      )}
    >
      <div className={cn('min-h-0 overflow-y-auto border bg-card shadow-card [scrollbar-width:thin]', collapsed ? 'rounded-[28px] py-1.5' : 'rounded-[26px]')}>
        <NavList sections={sections} collapsed={collapsed} className={collapsed ? undefined : 'p-1.5 pt-3'} />
      </div>
      <div className={cn('border bg-card p-1.5 shadow-card', collapsed ? 'rounded-[28px]' : 'rounded-[26px]')}>
        {collapsed ? <Tooltip side="right" content={toggleLabel}>{toggle}</Tooltip> : toggle}
      </div>
    </aside>
  );
}
