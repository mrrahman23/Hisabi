import * as M from '@radix-ui/react-dropdown-menu';
import * as T from '@radix-ui/react-tooltip';
import * as Tabs from '@radix-ui/react-tabs';
import { forwardRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const DropdownMenu = M.Root;
export const DropdownMenuTrigger = M.Trigger;
export function DropdownMenuContent({ children, align = 'end', className }: { children: ReactNode; align?: 'start' | 'end'; className?: string }) {
  return (
    <M.Portal>
      <M.Content align={align} sideOffset={6} className={cn('z-50 min-w-48 rounded-2xl border bg-raised p-1.5 shadow-pop', className)}>
        {children}
      </M.Content>
    </M.Portal>
  );
}
export const DropdownMenuItem = forwardRef<HTMLDivElement, M.DropdownMenuItemProps & { destructive?: boolean }>(({ className, destructive, ...p }, ref) => (
  <M.Item
    ref={ref}
    className={cn('flex cursor-pointer select-none items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold outline-none data-[highlighted]:bg-foreground/[0.055] data-[disabled]:opacity-50 [&_svg]:size-4', destructive && 'text-destructive', className)}
    {...p}
  />
));
DropdownMenuItem.displayName = 'DropdownMenuItem';
export const DropdownMenuLabel = ({ children }: { children: ReactNode }) => <M.Label className="px-3 py-2 text-xs text-muted-foreground">{children}</M.Label>;
export const DropdownMenuSeparator = ({ className }: { className?: string }) => <M.Separator className={cn('my-1 h-px bg-border', className)} />;

export const TooltipProvider = T.Provider;
export function Tooltip({ content, children, side }: { content: ReactNode; children: ReactNode; side?: 'top' | 'right' | 'bottom' | 'left' }) {
  return (
    <T.Root delayDuration={300}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={8} className="z-50 max-w-xs rounded-[10px] bg-foreground px-2.5 py-1.5 text-xs font-semibold text-background shadow-pop">{content}</T.Content>
      </T.Portal>
    </T.Root>
  );
}

export const TabsRoot = Tabs.Root;
export const TabsContent = Tabs.Content;
export function TabsList({ children, className }: { children: ReactNode; className?: string }) {
  return <Tabs.List className={cn('inline-flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-foreground/[0.055] p-1 [scrollbar-width:none]', className)}>{children}</Tabs.List>;
}
export function TabsTrigger({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Tabs.Trigger
      value={value}
      className="shrink-0 rounded-full px-4 py-1.5 text-sm font-bold text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-raised data-[state=active]:text-foreground data-[state=active]:shadow-[0_2px_8px_#14241c1f]"
    >
      {children}
    </Tabs.Trigger>
  );
}
