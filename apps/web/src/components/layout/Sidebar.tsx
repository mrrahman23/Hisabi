import { ChevronsLeft, ChevronsRight } from 'lucide-react';
import { NavLink } from 'react-router';
import { useLabel } from '@/app/label';
import type { NavSection } from '@/app/types';
import { Tooltip } from '@/components/ui';
import { cn } from '@/lib/utils';

export function NavList({ sections, collapsed, onNavigate }: { sections: NavSection[]; collapsed?: boolean; onNavigate?: () => void }) {
  const label = useLabel();
  return (
    <nav className="flex flex-col gap-5 p-3" aria-label="Main">
      {sections.map((s) => (
        <div key={s.id}>
          {!collapsed && <div className="px-2 pb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label(s.label)}</div>}
          <ul className="space-y-0.5">
            {s.items.map((i) => {
              const link = (
                <NavLink
                  to={i.to}
                  end={i.end ?? i.to === '/'}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-3 rounded-md px-2 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground',
                      isActive && 'bg-accent text-accent-foreground hover:bg-accent',
                      collapsed && 'justify-center',
                    )
                  }
                >
                  <i.icon className="size-[18px] shrink-0" />
                  {!collapsed && <span className="truncate">{label(i.label)}</span>}
                </NavLink>
              );
              return <li key={i.to}>{collapsed ? <Tooltip content={label(i.label)}>{link}</Tooltip> : link}</li>;
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function Sidebar({ sections, collapsed, onToggle }: { sections: NavSection[]; collapsed: boolean; onToggle: () => void }) {
  return (
    <aside data-tour="nav" className={cn('sticky top-0 hidden h-dvh shrink-0 flex-col border-r bg-card md:flex', collapsed ? 'w-16' : 'w-60')}>
      <div className={cn('flex h-14 items-center gap-2 border-b px-4', collapsed && 'justify-center px-0')}>
        <img src="/icon.svg" alt="" className="size-7" />
        {!collapsed && <span className="font-semibold tracking-tight">Hisabi</span>}
      </div>
      <div className="flex-1 overflow-y-auto">
        <NavList sections={sections} collapsed={collapsed} />
      </div>
      <button
        onClick={onToggle}
        className="flex h-10 items-center justify-center border-t text-muted-foreground hover:bg-muted"
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
      </button>
    </aside>
  );
}
