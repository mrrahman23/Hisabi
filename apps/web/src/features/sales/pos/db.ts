/**
 * What the till keeps on the device (IndexedDB), so it sells with no connection:
 *   kv        register bootstrap (catalog, prices, VAT), open shift, receipt counters, held bills
 *   outbox    work not yet sent to the server, oldest first
 *   receipts  sales made on this device (reprint, today's list, returns while offline)
 */
const NAME = 'hisabi-pos';
let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('outbox', { keyPath: 'seq', autoIncrement: true });
      const rc = d.createObjectStore('receipts', { keyPath: 'id' });
      rc.createIndex('register', ['registerId', 'soldAt']);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { opening = null; reject(r.error ?? new Error('This browser cannot keep data for offline use')); };
  });
  return opening;
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  const tx = d.transaction(store, mode);
  const r = fn(tx.objectStore(store));
  return new Promise<T>((res, rej) => {
    tx.oncomplete = () => res(r.result);
    tx.onerror = () => rej(tx.error ?? r.error);
    tx.onabort = () => rej(tx.error ?? new Error('Saving on this device was cancelled'));
  });
}

export const kv = {
  get: <T>(key: string) => run<T | undefined>('kv', 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>),
  set: (key: string, value: unknown) => run('kv', 'readwrite', (s) => s.put(value, key)).then(() => undefined),
  del: (key: string) => run('kv', 'readwrite', (s) => s.delete(key)).then(() => undefined),
};

export interface OutboxItem<Op = unknown> {
  seq?: number;
  tenantId: string;
  userId: string;
  op: Op;
  addedAt: string;
  status: 'pending' | 'rejected';
  error?: string;
}

export const outbox = {
  add: (item: OutboxItem) => run('outbox', 'readwrite', (s) => s.add(item)).then(() => undefined),
  all: () => run<OutboxItem[]>('outbox', 'readonly', (s) => s.getAll() as IDBRequest<OutboxItem[]>),
  put: (item: OutboxItem) => run('outbox', 'readwrite', (s) => s.put(item)).then(() => undefined),
  remove: (seq: number) => run('outbox', 'readwrite', (s) => s.delete(seq)).then(() => undefined),
};

export interface LocalReceipt {
  id: string;
  registerId: string;
  soldAt: string;
  number: string;
  [k: string]: unknown;
}
export const receipts = {
  put: (r: LocalReceipt) => run('receipts', 'readwrite', (s) => s.put(r)).then(() => undefined),
  get: (id: string) => run<LocalReceipt | undefined>('receipts', 'readonly', (s) => s.get(id) as IDBRequest<LocalReceipt | undefined>),
  /** Newest first. */
  recent: async (registerId: string, limit = 50) => {
    const rows = await run<LocalReceipt[]>('receipts', 'readonly', (s) => s.index('register').getAll(IDBKeyRange.bound([registerId, ''], [registerId, '￿'])) as IDBRequest<LocalReceipt[]>);
    return rows.reverse().slice(0, limit);
  },
  /** Drop receipts older than this many days (the server keeps them). */
  prune: async (days = 14) => {
    const d = await db();
    const cut = new Date(Date.now() - days * 86400000).toISOString();
    const tx = d.transaction('receipts', 'readwrite');
    const s = tx.objectStore('receipts');
    const all = await done(s.getAll() as IDBRequest<LocalReceipt[]>);
    for (const r of all) if (r.soldAt < cut) s.delete(r.id);
  },
};

/** This browser's till id: sent with every sync, and on receipts where two devices share a register. */
export function deviceId(): string {
  const key = 'hisabi.pos.device';
  let id = localStorage.getItem(key);
  if (!id) {
    id = `D${crypto.randomUUID().replace(/-/g, '').slice(0, 7).toUpperCase()}`;
    localStorage.setItem(key, id);
  }
  return id;
}
