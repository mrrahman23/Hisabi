import { ChevronRight } from 'lucide-react';
import { Link, useMatches } from 'react-router';
import type { RouteHandle } from '@/app/types';
import { cn } from '@/lib/utils';

export function Breadcrumbs() {
  const crumbs = useMatches()
    .filter((m) => (m.handle as RouteHandle | undefined)?.crumb)
    .map((m) => ({ to: m.pathname, label: (m.handle as RouteHandle).crumb! }));
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
      {crumbs.map((c, i) => (
        <span key={c.to} className={cn('min-w-0 items-center gap-1', i === crumbs.length - 1 ? 'flex' : 'hidden sm:flex')}>
          {i > 0 && <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground', i === crumbs.length - 1 && 'hidden sm:block')} />}
          {i === crumbs.length - 1 ? (
            <span className="truncate font-medium">{c.label}</span>
          ) : (
            <Link to={c.to} className="truncate text-muted-foreground hover:text-foreground">{c.label}</Link>
          )}
        </span>
      ))}
    </nav>
  );
}
