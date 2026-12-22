import * as Popover from '@radix-ui/react-popover';
import { Check, Palette } from 'lucide-react';
import { Tooltip } from '@/components/ui';
import { ACCENTS, useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';

/** Round colour swatches, one per accent preset; the chosen one carries a check, so it's never colour alone. */
export function AccentSwatches({ className }: { className?: string }) {
  const { accent, setAccent, theme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Accent colour" className={cn('grid grid-cols-6 gap-2', className)}>
      {ACCENTS.map((a) => {
        const on = accent === a.id;
        return (
          <button
            key={a.id}
            role="radio"
            aria-checked={on}
            aria-label={a.label}
            title={a.label}
            onClick={() => setAccent(a.id)}
            className={cn(
              'grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-raised transition-shadow',
              on ? 'ring-2 ring-foreground' : 'hover:ring-2 hover:ring-input',
            )}
            style={{ background: theme === 'dark' ? a.dark : a.light }}
          >
            {on && <Check className={cn('size-4', theme === 'dark' ? 'text-black/80' : 'text-white')} strokeWidth={3} />}
          </button>
        );
      })}
    </div>
  );
}

/** Top-bar button that opens the swatches. */
export function AccentButton({ className }: { className?: string }) {
  const { accent } = useTheme();
  const label = ACCENTS.find((a) => a.id === accent)?.label ?? '';
  return (
    <Popover.Root>
      <Tooltip content="Accent colour">
        <Popover.Trigger asChild>
          <button aria-label={`Accent colour: ${label}. Change`} className={className}>
            <Palette className="size-[18px]" />
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className="z-50 w-[17rem] rounded-2xl border bg-raised p-4 shadow-pop">
          <div className="mb-3 text-sm font-bold">Accent colour</div>
          <AccentSwatches />
          <p className="mt-3 text-xs text-muted-foreground">Buttons, highlights and links. Saved on this device.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
