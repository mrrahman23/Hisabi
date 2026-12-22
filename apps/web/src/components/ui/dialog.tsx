import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/** Centered dialog on desktop; on phones it becomes a bottom sheet for easy thumb reach. */
export function DialogContent({ title, description, children, className, wide }: { title: string; description?: string; children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-[#14241c]/35 dark:bg-black/60" />
      <D.Content
        className={cn(
          'fixed z-50 flex max-h-[92dvh] flex-col gap-4 overflow-y-auto border bg-raised p-5 shadow-pop sm:p-6',
          'inset-x-0 bottom-0 rounded-t-[26px] pb-[max(1.25rem,env(safe-area-inset-bottom))]',
          'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-card',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-lg',
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <D.Title className="text-lg font-semibold">{title}</D.Title>
            {description ? <D.Description className="mt-1 text-sm text-muted-foreground">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
          </div>
          <D.Close className="grid size-9 shrink-0 place-items-center rounded-full border text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close"><X className="size-5" /></D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}

export function DialogFooter({ children }: { children: ReactNode }) {
  return <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">{children}</div>;
}

/** Side drawer (navigation, filters). */
export function Sheet({ open, onOpenChange, title, side = 'left', children }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; side?: 'left' | 'right' | 'bottom'; children: ReactNode }) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[#14241c]/35 dark:bg-black/60" />
        <D.Content
          className={cn(
            'fixed z-50 flex flex-col overflow-y-auto bg-raised shadow-pop',
            side === 'left' && 'inset-y-0 left-0 w-[85vw] max-w-xs border-r',
            side === 'right' && 'inset-y-0 right-0 w-[85vw] max-w-sm border-l',
            side === 'bottom' && 'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-[26px] border-t pb-[env(safe-area-inset-bottom)]',
          )}
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <D.Title className="font-semibold">{title}</D.Title>
            <D.Description className="sr-only">{title}</D.Description>
            <D.Close className="grid size-9 place-items-center rounded-full border text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close"><X className="size-5" /></D.Close>
          </div>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
