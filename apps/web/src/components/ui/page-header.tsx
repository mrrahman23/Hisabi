import type { ReactNode } from 'react';

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3 sm:mb-6">
      <div className="min-w-0">
        <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl sm:leading-10">{title}</h1>
        {description && <p className="mt-1 text-sm text-muted-foreground sm:mt-0">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 sm:min-h-10">{actions}</div>}
    </div>
  );
}
