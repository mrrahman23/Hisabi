import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const Card = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => (
  <div data-enter="card" className={cn('rounded-card border bg-card text-card-foreground shadow-card', className)} {...p} />
);

export function CardHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    // a one-line header centres its actions on the title; with a description they sit at the top
    <div className={cn('flex flex-wrap justify-between gap-3 border-b px-4 py-4 sm:px-5', description ? 'items-start' : 'items-center')}>
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold tracking-[-0.005em]">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export const CardBody = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => <div className={cn('p-4 sm:p-5', className)} {...p} />;
