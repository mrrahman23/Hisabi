import * as M from '@radix-ui/react-dropdown-menu';
import * as T from '@radix-ui/react-tooltip';
import * as Tabs from '@radix-ui/react-tabs';
import { forwardRef, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const DropdownMenu = M.Root;
export const DropdownMenuTrigger = M.Trigger;
export function DropdownMenuContent({ children, align = 'end' }: { children: ReactNode; align?: 'start' | 'end' }) {
  return (
    <M.Portal>
      <M.Content align={align} sideOffset={6} className="z-50 min-w-48 rounded-md border bg-card p-1 shadow-lg">
        {children}
      </M.Content>
    </M.Portal>
  );
}
export const DropdownMenuItem = forwardRef<HTMLDivElement, M.DropdownMenuItemProps & { destructive?: boolean }>(({ className, destructive, ...p }, ref) => (
  <M.Item
    ref={ref}
    className={cn('flex cursor-pointer select-none items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-50 [&_svg]:size-4', destructive && 'text-destructive', className)}
    {...p}
  />
));
DropdownMenuItem.displayName = 'DropdownMenuItem';
export const DropdownMenuLabel = ({ children }: { children: ReactNode }) => <M.Label className="px-2 py-1.5 text-xs text-muted-foreground">{children}</M.Label>;
export const DropdownMenuSeparator = () => <M.Separator className="my-1 h-px bg-border" />;

export const TooltipProvider = T.Provider;
export function Tooltip({ content, children }: { content: ReactNode; children: ReactNode }) {
  return (
    <T.Root delayDuration={300}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content sideOffset={6} className="z-50 max-w-xs rounded-md bg-foreground px-2 py-1 text-xs text-background shadow">{content}</T.Content>
      </T.Portal>
    </T.Root>
  );
}

export const TabsRoot = Tabs.Root;
export const TabsContent = Tabs.Content;
export function TabsList({ children, className }: { children: ReactNode; className?: string }) {
  return <Tabs.List className={cn('flex gap-1 overflow-x-auto border-b', className)}>{children}</Tabs.List>;
}
export function TabsTrigger({ value, children }: { value: string; children: ReactNode }) {
  return (
    <Tabs.Trigger
      value={value}
      className="-mb-px shrink-0 border-b-2 border-transparent px-3 py-2.5 text-sm font-medium text-muted-foreground data-[state=active]:border-primary data-[state=active]:text-foreground"
    >
      {children}
    </Tabs.Trigger>
  );
}
