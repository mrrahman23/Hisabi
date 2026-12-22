import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import type { PartyKind } from '@erp/parties-contracts';
import { cn } from '@/lib/utils';
import { type Party, useParties, useParty } from './api';

/**
 * Pick a customer or supplier. Searches the server as you type (name, code, phone, BIN), so it works
 * the same with twenty parties or twenty thousand.
 */
export function PartyPicker({
  value, onChange, kind, placeholder, invalid, disabled, className, clearable = true, id,
}: {
  value: string | null | undefined;
  onChange: (id: string | null, party: Party | null) => void;
  kind?: PartyKind;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  className?: string;
  clearable?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const list = useParties({ search: search || undefined, kind, limit: 30 }, open);
  const selected = useParty(value ?? undefined);
  const who = kind === 'customer' ? 'customer' : kind === 'supplier' ? 'supplier' : 'customer or supplier';
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setSearch(''); }}>
      <div className={cn('relative min-w-0', className)}>
        <Popover.Trigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-invalid={invalid}
            className="flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span className={cn('truncate', !value && 'text-muted-foreground')}>
              {value ? (selected.data ? <>{selected.data.name} <span className="text-xs text-muted-foreground">{selected.data.code}</span></> : '…') : placeholder ?? `Choose ${who}…`}
            </span>
            <ChevronsUpDown className={cn('size-4 shrink-0 opacity-60', value && clearable && !disabled && 'invisible')} />
          </button>
        </Popover.Trigger>
        {value && clearable && !disabled && (
          <button type="button" aria-label={`Clear ${who}`} onClick={() => onChange(null, null)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-[min(26rem,calc(100vw-2rem))] rounded-md border bg-card shadow-lg">
          <Command shouldFilter={false}>
            <Command.Input autoFocus value={search} onValueChange={setSearch} placeholder="Name, code, phone or BIN…" className="h-10 w-full border-b bg-transparent px-3 text-sm outline-none" />
            <Command.List className="max-h-72 overflow-y-auto p-1">
              {list.isPending ? <div className="p-4 text-center text-sm text-muted-foreground">Searching…</div> : (
                <Command.Empty className="p-4 text-center text-sm text-muted-foreground">No {who} found</Command.Empty>
              )}
              {(list.data?.items ?? []).map((p) => (
                <Command.Item
                  key={p.id}
                  value={p.id}
                  onSelect={() => { onChange(p.id, p); setOpen(false); setSearch(''); }}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm data-[selected=true]:bg-muted"
                >
                  <Check className={cn('size-4 shrink-0', p.id === value ? 'opacity-100' : 'opacity-0')} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[p.code, p.phone, p.city].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{p.isCustomer && p.isSupplier ? 'Both' : p.isCustomer ? 'Customer' : 'Supplier'}</span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The party's name, linked to its page. Shows nothing while loading or when the user cannot see parties. */
export function PartyLink({ id, className }: { id: string; className?: string }) {
  const q = useParty(id);
  if (!q.data) return null;
  return <Link to={`/parties/${id}`} className={cn('hover:underline', className)}>{q.data.name}</Link>;
}
