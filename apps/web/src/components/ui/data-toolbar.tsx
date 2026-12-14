import { Search } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Input } from './input';

/**
 * Search box (debounced) plus optional filter controls. Controls are bottom-aligned, so a
 * labelled `<Field>` (label stacked above) lines up with unlabelled ones. Give plain items
 * the control height (`h-10`: a size="md" Button, or `<label className="flex h-10 items-center gap-2">`
 * for a checkbox) and they line up without per-item `self-end`/padding tweaks.
 */
export function DataToolbar({ search, onSearch, placeholder = 'Search…', children }: { search?: string; onSearch?: (v: string) => void; placeholder?: string; children?: ReactNode }) {
  const [value, setValue] = useState(search ?? '');
  useEffect(() => {
    if (!onSearch) return;
    const t = setTimeout(() => onSearch(value.trim()), 300);
    return () => clearTimeout(t);
  }, [value, onSearch]);
  return (
    <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-end">
      {onSearch && (
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} className="pl-9" aria-label={placeholder} />
        </div>
      )}
      {children && <div className="flex flex-wrap items-end gap-2">{children}</div>}
    </div>
  );
}
