import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  /** Right-align (numbers). */
  numeric?: boolean;
  /** Hide this column in the mobile card view (it is still shown on desktop). */
  hideOnMobile?: boolean;
}

/**
 * Responsive data table: a real <table> from `md` up, stacked cards on phones.
 * The first column is the card title; the rest become label/value rows.
 */
export function DataTable<T>({
  rows, columns, rowKey, onRowClick, rowActions, empty,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  rowActions?: (row: T) => ReactNode;
  empty?: ReactNode;
}) {
  if (rows.length === 0) return <>{empty}</>;
  const [first, ...rest] = columns;
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs font-bold text-muted-foreground">
              {columns.map((c) => (
                <th key={c.key} className={cn('px-4 py-3 font-bold first:pl-5 last:pr-5', c.numeric && 'text-right', c.className)}>{c.header}</th>
              ))}
              {rowActions && <th className="w-12 px-2" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr data-enter="row"
                key={rowKey(r)}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                className={cn('border-b last:border-0', onRowClick && 'cursor-pointer hover:bg-foreground/[0.03]')}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cn('px-4 py-3.5 align-middle first:pl-5 last:pr-5', c.numeric && 'text-right tabular', c.className)}>{c.cell(r)}</td>
                ))}
                {rowActions && <td className="px-2 text-right" onClick={(e) => e.stopPropagation()}>{rowActions(r)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y md:hidden">
        {rows.map((r) => (
          <li data-enter="row"
            key={rowKey(r)}
            onClick={onRowClick ? () => onRowClick(r) : undefined}
            className={cn('flex gap-3 px-4 py-3', onRowClick && 'cursor-pointer active:bg-muted/60')}
          >
            <div className="min-w-0 flex-1">
              {first && <div className="font-medium">{first.cell(r)}</div>}
              <dl className="mt-1 space-y-0.5 text-sm">
                {rest.filter((c) => !c.hideOnMobile).map((c) => (
                  <div key={c.key} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{c.header}</dt>
                    <dd className={cn('min-w-0 truncate text-right', c.numeric && 'tabular')}>{c.cell(r)}</dd>
                  </div>
                ))}
              </dl>
            </div>
            {rowActions && <div onClick={(e) => e.stopPropagation()}>{rowActions(r)}</div>}
          </li>
        ))}
      </ul>
    </>
  );
}
