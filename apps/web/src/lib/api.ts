import { newRequestId } from './utils';

export interface ApiIssue { path: string; message: string }

/** An error response from the API, with the server's message preserved for the user. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: ApiIssue[] = [],
    readonly requestId?: string,
  ) {
    super(message);
  }
  get isForbidden() { return this.status === 403; }
  get isNotFound() { return this.status === 404; }
}

type TokenGetter = () => string | null;
let getToken: TokenGetter = () => null;
let onUnauthorized: () => void = () => {};
let tenantId: string | null = null;

/** Wired by AuthProvider; keeps this module free of React. */
export function configureApi(opts: { getToken: TokenGetter; onUnauthorized: () => void }) {
  getToken = opts.getToken;
  onUnauthorized = opts.onUnauthorized;
}
export const setTenant = (id: string | null) => { tenantId = id; };

export type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Query;
  signal?: AbortSignal;
  /** Skip the bearer token (login endpoints). */
  anonymous?: boolean;
  /** On 401 report it instead of signing out (the till keeps selling; it asks to sign in again to send). */
  keepSession?: boolean;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const qs = opts.query
    ? '?' + new URLSearchParams(
        Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]),
      ).toString()
    : '';
  const headers: Record<string, string> = { 'X-Request-Id': newRequestId(), Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = opts.anonymous ? null : getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (tenantId) headers['X-Tenant-Id'] = tenantId;

  let res: Response;
  try {
    res = await fetch(path + (qs === '?' ? '' : qs), {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }

  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data: unknown = text ? safeJson(text) : null;
  if (res.ok) return data as T;

  const body = (data ?? {}) as { message?: string | string[]; issues?: ApiIssue[] };
  const message = Array.isArray(body.message) ? body.message.join(', ') : body.message ?? res.statusText ?? 'Request failed';
  const error = new ApiError(res.status, message, body.issues ?? [], res.headers.get('x-request-id') ?? undefined);
  if (res.status === 401 && !opts.anonymous && !opts.keepSession) onUnauthorized();
  throw error;
}

/** Download a file (e.g. a CSV export) with the same auth headers as api(). */
export async function apiDownload(path: string, query: Query, filename: string): Promise<void> {
  const qs = new URLSearchParams(
    Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]),
  ).toString();
  const headers: Record<string, string> = { 'X-Request-Id': newRequestId() };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (tenantId) headers['X-Tenant-Id'] = tenantId;
  const res = await fetch(qs ? `${path}?${qs}` : path, { headers });
  if (!res.ok) {
    const body = safeJson(await res.text()) as { message?: string };
    throw new ApiError(res.status, body.message ?? res.statusText);
  }
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return { message: text }; }
}

/** Human message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.issues.length) return `${err.message}: ${err.issues.map((i) => `${i.path || 'value'} ${i.message}`).join('; ')}`;
    if (err.status === 403 && err.message === 'Forbidden') return 'You do not have permission to do this.';
    return err.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}
