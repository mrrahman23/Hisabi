import { Building2, Check, ChevronDown, MapPin, Store } from 'lucide-react';
import { LOCATION_KIND_LABELS } from '@erp/org-contracts';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useActivePlace } from './active-place';

const ICON = { company: Building2, branch: MapPin, location: Store } as const;

/** Top-bar switcher for the company, branch or location the user is working in. */
export function PlaceSwitcher() {
  const { active, list, places, canSwitch, setActive } = useActivePlace();
  if (!canSwitch) return null;
  const everywhere = places?.all ? 'Whole organization' : 'All my places';
  const Icon = active ? ICON[active.type] : Building2;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button data-tour="place" aria-label={`Working in: ${active?.name ?? everywhere}. Change`}
          className={cn(
            'flex h-10 min-w-0 max-w-[9rem] items-center gap-1.5 rounded-full border px-3 text-sm font-semibold text-accent-foreground transition-colors sm:h-11 sm:max-w-[16rem] sm:px-3.5',
            // the accent tints it; a narrower place (pages are filtered) gets a stronger tint and a dot
            active
              ? 'border-primary/35 bg-primary/[0.16] hover:bg-primary/[0.22]'
              : 'border-primary/15 bg-accent hover:border-primary/30 hover:bg-primary/[0.16]',
          )}>
          <Icon className="size-4 shrink-0 text-primary" />
          <span className="truncate">{active?.name ?? everywhere}</span>
          {active && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />}
          <ChevronDown className="size-3.5 shrink-0 text-primary/70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-[70vh] w-[22rem] max-w-[calc(100vw-1rem)] overflow-y-auto">
        <DropdownMenuLabel>Work in · pages open filtered to it, new entries use its stores</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setActive(null)}>
          <Building2 className="text-muted-foreground" /> <span className="flex-1 font-bold">{everywhere}</span> {!active && <Check />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {list.map((p) => {
          const I = ICON[p.type];
          const on = active?.type === p.type && active.id === p.id;
          const inner = (
            <>
              <I className="shrink-0 text-muted-foreground" />
              <span className={cn('flex-1 truncate', p.type === 'location' ? 'font-medium' : 'font-bold')}>{p.name}</span>
              {p.hint && <span className="text-xs text-muted-foreground">{LOCATION_KIND_LABELS[p.hint as keyof typeof LOCATION_KIND_LABELS] ?? p.hint}</span>}
              {on && <Check />}
            </>
          );
          const pad = { paddingLeft: `${0.75 + p.depth * 1.25}rem` };
          return p.selectable ? (
            <DropdownMenuItem key={`${p.type}:${p.id}`} style={pad} onSelect={() => setActive(p)}>{inner}</DropdownMenuItem>
          ) : (
            <div key={`${p.type}:${p.id}`} style={pad} className="flex items-center gap-2 px-3 py-2 text-xs font-semibold text-muted-foreground [&_svg]:size-4">{inner}</div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
