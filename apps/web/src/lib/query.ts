import { MutationCache, QueryClient, useMutation, type UseMutationOptions, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, errorMessage } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      // 4xx won't fix itself on retry; network/5xx gets two more tries.
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
  mutationCache: new MutationCache({
    onError: (err, _vars, _ctx, mutation) => {
      if (mutation.meta?.silent) return;
      toast.error(errorMessage(err));
    },
  }),
});

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: { silent?: boolean };
  }
}

/**
 * Mutation that invalidates the given query-key prefixes on success and shows a success toast.
 * Errors are toasted globally (server message, e.g. "You cannot grant permissions you do not hold").
 */
export function useApiMutation<TData, TVars>(
  fn: (vars: TVars) => Promise<TData>,
  opts: { invalidate?: readonly (readonly unknown[])[]; success?: string | ((d: TData) => string) } & Omit<UseMutationOptions<TData, Error, TVars>, 'mutationFn'> = {},
) {
  const qc = useQueryClient();
  const { invalidate = [], success, onSuccess, ...rest } = opts;
  return useMutation<TData, Error, TVars>({
    mutationFn: fn,
    ...rest,
    onSuccess: async (data, vars, ctx, mctx) => {
      await Promise.all(invalidate.map((k) => qc.invalidateQueries({ queryKey: k })));
      if (success) toast.success(typeof success === 'function' ? success(data) : success);
      await onSuccess?.(data, vars, ctx, mctx);
    },
  });
}
