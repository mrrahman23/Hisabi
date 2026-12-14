import { Fragment } from 'react';
import { cn } from '@/lib/utils';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * Key names as the user's keyboard prints them. Write shortcuts with these tokens:
 * `Mod` = Ctrl on Windows/Linux, ⌘ on a Mac; `Ctrl` is always Control; `Alt` is ⌥ Option on a Mac.
 */
const LABELS: Record<string, string> = isMac
  ? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Enter: '↵' }
  : { Mod: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Enter: 'Enter' };

export const keyLabel = (k: string) => LABELS[k] ?? k;

export function Kbd({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-0.5 whitespace-nowrap', className)}>
      {keys.map((k, i) => (
        <kbd key={i} className="min-w-5 rounded border border-b-2 bg-muted px-1 text-center font-sans text-[11px] leading-4 text-foreground">{keyLabel(k)}</kbd>
      ))}
    </span>
  );
}

export interface Shortcut { keys: string[][]; label: string }
export interface ShortcutGroup { title: string; items: Shortcut[] }

/** Grouped shortcut list for a tray or sheet. `keys` holds alternatives: [['Mod','S'], ['Ctrl','Enter']]. */
export function ShortcutList({ groups }: { groups: ShortcutGroup[] }) {
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.title}>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{g.title}</h3>
          <dl className="space-y-1.5">
            {g.items.map((s) => (
              <div key={s.label} className="flex items-start justify-between gap-3 text-sm">
                <dt className="min-w-0">{s.label}</dt>
                <dd className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  {s.keys.map((k, i) => <Fragment key={i}>{i > 0 && '/'}<Kbd keys={k} /></Fragment>)}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
