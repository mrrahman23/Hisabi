import { AlertTriangle } from 'lucide-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { Button, EmptyState } from '@/components/ui';

/** Router errorElement: unknown routes and render errors inside pages. */
export function RouteError() {
  const err = useRouteError();
  const notFound = isRouteErrorResponse(err) && err.status === 404;
  return (
    <div className="p-6">
      <EmptyState
        icon={<AlertTriangle />}
        title={notFound ? 'Page not found' : 'This page failed to load'}
        description={notFound ? 'The link may be wrong or the page was moved.' : err instanceof Error ? err.message : undefined}
        action={<Button asChild variant="outline"><Link to="/">Go to dashboard</Link></Button>}
      />
    </div>
  );
}

/** Last-resort boundary around the whole app. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <EmptyState
        icon={<AlertTriangle />}
        title="Something went wrong"
        description={this.state.error.message}
        action={<Button onClick={() => location.reload()}>Reload</Button>}
      />
    );
  }
}
