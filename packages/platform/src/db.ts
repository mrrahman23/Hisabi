import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import pg from 'pg';

export type Database = NodePgDatabase<Record<string, never>>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export const DATABASE = Symbol('DATABASE');

export class Db {
  readonly pool: pg.Pool;
  readonly orm: Database;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 20 });
    this.orm = drizzle(this.pool);
  }

  /**
   * Run `fn` in a transaction with the tenant (and acting user) set as
   * transaction-local settings. Postgres RLS policies read app.tenant_id, so a
   * query can only ever see this tenant's rows, even if the code forgets a filter.
   */
  withTenant<T>(ctx: { tenantId: string; userId?: string }, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.orm.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.tenant_id', ${ctx.tenantId}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true)`,
      );
      return fn(tx);
    });
  }

  /** Transaction without tenant context: only for SECURITY DEFINER functions (identity lookup, outbox relay). */
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.orm.transaction(fn);
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
