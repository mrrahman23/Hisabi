import { Lock } from 'lucide-react';
import { type ComponentType, lazy, type ReactNode, Suspense } from 'react';
import { useCan } from '@/auth/session';
import { EmptyState, ListSkeleton } from '@/components/ui';
import { useI18n } from '@/lib/i18n';

/** Wrap a route element: renders a friendly "no access" page when the permission is missing, and a skeleton while a lazy page loads. */
export function Guard({ permission, children }: { permission?: string; children: ReactNode }) {
  const ok = useCan(permission);
  const { t } = useI18n();
  if (!ok) return <EmptyState icon={<Lock />} title={t('common.noPermission')} description={permission ? `Requires ${permission}` : undefined} />;
  return <Suspense fallback={<ListSkeleton />}>{children}</Suspense>;
}

/**
 * Code-split a page: `const UsersPage = lazyPage(() => import('./users/UsersPage'), 'UsersPage')`.
 * Render it inside <Guard>, which provides the Suspense boundary.
 */
export function lazyPage<M extends Record<string, unknown>, K extends keyof M & string>(load: () => Promise<M>, name: K) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}
