import { AlertTriangle, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { isValidPattern, matchesPattern } from '@erp/authz';
import { Badge, Button, Checkbox, Input, Tooltip } from '@/components/ui';
import type { Catalog, PermissionInfo } from '../api';

interface Props {
  catalog: Catalog;
  value: string[];
  onChange?: (next: string[]) => void;
  readOnly?: boolean;
}

const split = (key: string) => {
  const [subject = '', action = ''] = key.split(':');
  const [, resource = ''] = subject.split('.');
  return { resource, action };
};

/**
 * Permissions grouped by module: resource rows × action columns. Supports exact keys and
 * wildcard patterns (module.*, module.resource:*, *, *:read). A cell covered by a wildcard
 * shows as checked and locked, with the pattern in a tooltip.
 */
export function PermissionMatrix({ catalog, value, onChange, readOnly }: Props) {
  const [filter, setFilter] = useState('');
  const [newPattern, setNewPattern] = useState('');
  const selected = useMemo(() => new Set(value), [value]);
  const set = (next: Set<string>) => onChange?.([...next].sort());

  const coveredBy = (key: string): string | undefined => [...selected].find((p) => p !== key && p.includes('*') && matchesPattern(p, key));
  const isOn = (key: string) => selected.has(key) || !!coveredBy(key);

  const toggle = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key); else next.add(key);
    set(next);
  };
  const togglePattern = (pattern: string, keysToClear: string[]) => {
    const next = new Set(selected);
    if (next.has(pattern)) next.delete(pattern);
    else {
      next.add(pattern);
      keysToClear.forEach((k) => next.delete(k)); // now redundant
    }
    set(next);
  };

  // patterns not represented by a module or row toggle get chips
  const moduleNames = Object.keys(catalog.modules);
  const extraPatterns = [...selected].filter((p) => {
    if (!p.includes('*')) return false;
    if (moduleNames.some((m) => p === `${m}.*`)) return false;
    return !/^[a-z0-9_]+\.[a-z0-9_]+:\*$/.test(p);
  });

  const q = filter.trim().toLowerCase();
  const match = (p: PermissionInfo) => !q || p.key.includes(q) || p.description.toLowerCase().includes(q);

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Input type="search" placeholder="Filter permissions…" value={filter} onChange={(e) => setFilter(e.target.value)} className="sm:w-64" aria-label="Filter permissions" />
        {!readOnly && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const p = newPattern.trim();
              if (!isValidPattern(p)) return;
              togglePattern(p, []);
              setNewPattern('');
            }}
          >
            <Input value={newPattern} onChange={(e) => setNewPattern(e.target.value)} placeholder="Add pattern, e.g. *:read" className="min-w-0 flex-1 font-mono sm:w-64 sm:flex-none" aria-label="Permission pattern" />
            <Button type="submit" variant="outline" disabled={!isValidPattern(newPattern.trim())}><Plus /> Add</Button>
          </form>
        )}
      </div>
      {extraPatterns.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {extraPatterns.map((p) => (
            <Badge key={p} tone="primary" className="font-mono">
              {p === '*' ? '* (everything, including future modules)' : p}
              {!readOnly && <button onClick={() => togglePattern(p, [])} aria-label={`Remove ${p}`}><X className="size-3" /></button>}
            </Badge>
          ))}
        </div>
      )}

      {Object.entries(catalog.modules).map(([module, perms]) => {
        const visible = perms.filter(match);
        if (!visible.length) return null;
        const resources = [...new Set(visible.map((p) => split(p.key).resource))];
        const actions = [...new Set(perms.map((p) => split(p.key).action))];
        const modulePattern = `${module}.*`;
        const moduleAll = isOn(modulePattern) || selected.has('*');
        const count = perms.filter((p) => isOn(p.key)).length;
        return (
          <section key={module} className="overflow-hidden rounded-lg border">
            <header className="flex items-center justify-between gap-3 bg-muted/50 px-3 py-2">
              <div className="whitespace-nowrap font-semibold capitalize">{module} <span className="tabular text-sm font-normal text-muted-foreground">{count}/{perms.length}</span></div>
              <label className="flex items-center gap-2 whitespace-nowrap text-sm">
                <Checkbox
                  checked={moduleAll}
                  disabled={readOnly || (!selected.has(modulePattern) && !!coveredBy(modulePattern))}
                  onCheckedChange={() => togglePattern(modulePattern, perms.map((p) => p.key))}
                />
                All of {module} <code className="hidden text-xs text-muted-foreground sm:inline">{modulePattern}</code>
              </label>
            </header>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="sticky left-0 z-10 w-48 bg-card px-3 py-2 text-left font-medium">Resource</th>
                    {actions.map((a) => <th key={a} className="min-w-20 px-2 py-2 text-center font-medium capitalize">{a}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {resources.map((res) => {
                    const rowPattern = `${module}.${res}:*`;
                    const rowKeys = perms.filter((p) => split(p.key).resource === res);
                    return (
                      <tr key={res} className="border-b last:border-0">
                        <td className="sticky left-0 z-10 bg-card px-3 py-2">
                          <label className="flex items-center gap-2">
                            <Checkbox
                              checked={isOn(rowPattern) ? true : rowKeys.every((p) => isOn(p.key)) ? true : rowKeys.some((p) => isOn(p.key)) ? 'indeterminate' : false}
                              disabled={readOnly || (!selected.has(rowPattern) && !!coveredBy(rowPattern))}
                              onCheckedChange={() => togglePattern(rowPattern, rowKeys.map((p) => p.key))}
                              aria-label={`All ${res} actions`}
                            />
                            <span className="whitespace-nowrap font-medium capitalize">{res.replaceAll('_', ' ')}</span>
                          </label>
                        </td>
                        {actions.map((a) => {
                          const p = rowKeys.find((x) => split(x.key).action === a);
                          if (!p) return <td key={a} />;
                          const via = coveredBy(p.key);
                          const box = (
                            <span className="relative inline-flex align-middle">
                              <Checkbox checked={isOn(p.key)} disabled={readOnly || !!via} onCheckedChange={() => toggle(p.key)} aria-label={p.key} />
                              {p.sensitive && <AlertTriangle className="absolute left-full top-1/2 ml-1 size-3.5 -translate-y-1/2 text-warning" aria-label="Sensitive" />}
                            </span>
                          );
                          return (
                            <td key={a} className="px-2 py-2 text-center">
                              <Tooltip content={<>{p.description}{via && <><br />Granted by <code>{via}</code></>}{p.sensitive && <><br />Sensitive permission</>}</>}>{box}</Tooltip>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
