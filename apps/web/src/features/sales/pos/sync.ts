import { useSyncExternalStore } from 'react';
import type { SyncOp, SyncResult } from '@erp/sales-contracts';
import { api, ApiError } from '@/lib/api';
import { deviceId, outbox, type OutboxItem } from './db';

/**
 * Sends the till's work to the server, oldest first, whenever there is a connection. Each op has
 * its own id, so sending twice is harmless. The server answers each op done or rejected; rejected
 * ones stay on the device (marked) for the manager. A network error or a server error leaves
 * everything to try again later; a lapsed sign-in asks to sign in again without losing anything.
 */
export interface SyncState {
  online: boolean;
  syncing: boolean;
  /** Waiting to be sent, for the signed-in user. */
  pending: number;
  /** Refused by the server, kept for a manager. */
  rejected: number;
  /** Waiting for someone else who used this till (sent when they sign in). */
  others: number;
  lastSync: string | null;
  needsSignIn: boolean;
  error: string | null;
}

type Item = OutboxItem<SyncOp>;
let who: { tenantId: string; userId: string } | null = null;
let state: SyncState = { online: navigator.onLine, syncing: false, pending: 0, rejected: 0, others: 0, lastSync: null, needsSignIn: false, error: null };
const listeners = new Set<() => void>();
const afterSync = new Set<(results: SyncResult['results']) => void>();
const set = (patch: Partial<SyncState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };

const mine = (i: Item) => !!who && i.tenantId === who.tenantId && i.userId === who.userId;

async function count() {
  const all = (await outbox.all()) as Item[];
  set({
    pending: all.filter((i) => mine(i) && i.status === 'pending').length,
    rejected: all.filter((i) => mine(i) && i.status === 'rejected').length,
    others: all.filter((i) => !mine(i) && i.status === 'pending').length,
  });
  return all;
}

export async function enqueue(op: SyncOp) {
  if (!who) throw new Error('Not signed in');
  await outbox.add({ tenantId: who.tenantId, userId: who.userId, op, addedAt: new Date().toISOString(), status: 'pending' });
  await count();
  void flush();
}

const opId = (op: SyncOp) => (op.type === 'close_shift' ? op.data.shiftId : op.data.id);

async function send(items: Item[]): Promise<SyncResult['results']> {
  return (await api<SyncResult>('/v1/sales/sync', { method: 'POST', body: { deviceId: deviceId(), ops: items.map((i) => i.op) }, keepSession: true })).results;
}

let running: Promise<void> | null = null;
/** Send what is waiting. Safe to call any time; runs once at a time. */
export function flush(): Promise<void> {
  running ??= (async () => {
    set({ syncing: true });
    try {
      for (;;) {
        const batch = ((await count()).filter((i) => mine(i) && i.status === 'pending')).slice(0, 50);
        if (!batch.length) break;
        let results: SyncResult['results'];
        try {
          results = await send(batch);
        } catch (err) {
          // one malformed op spoils the batch: send them one by one to find it
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 403 && batch.length > 1) {
            results = [];
            for (const i of batch) {
              try { results.push(...(await send([i]))); }
              catch (e) {
                if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401) results.push({ type: i.op.type, id: opId(i.op), status: 'rejected', error: e.message });
                else throw e;
              }
            }
          } else if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401) {
            results = [{ type: batch[0]!.op.type, id: opId(batch[0]!.op), status: 'rejected', error: err.message }];
          } else throw err;
        }
        for (const [n, r] of results.entries()) {
          const item = batch.find((i) => opId(i.op) === r.id && i.op.type === r.type) ?? batch[n]!;
          if (r.status === 'done') await outbox.remove(item.seq!);
          else await outbox.put({ ...item, status: 'rejected', error: r.error });
        }
        afterSync.forEach((f) => f(results));
        set({ online: true, needsSignIn: false, error: null, lastSync: new Date().toISOString() });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) set({ needsSignIn: true, error: 'Sign in again to send sales' });
      else if (err instanceof ApiError && err.status === 0) set({ online: false, error: null });
      else set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      await count().catch(() => undefined);
      set({ syncing: false });
      running = null;
    }
  })();
  return running;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Start sending for this user (call when the till opens). */
export function startSync(user: { tenantId: string; userId: string }) {
  who = user;
  void count().then(() => flush());
  if (timer) return;
  timer = setInterval(() => { if (state.pending) void flush(); }, 20_000);
  window.addEventListener('online', () => { set({ online: true }); void flush(); });
  window.addEventListener('offline', () => set({ online: false }));
}

export function onSynced(f: (results: SyncResult['results']) => void) {
  afterSync.add(f);
  return () => { afterSync.delete(f); };
}

/** Rejected work on this device, for the manager to see (and drop). */
export async function rejectedItems(): Promise<Item[]> {
  return ((await outbox.all()) as Item[]).filter((i) => mine(i) && i.status === 'rejected');
}
export async function dropItem(seq: number) {
  await outbox.remove(seq);
  await count();
}

export function useSyncState(): SyncState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
}
