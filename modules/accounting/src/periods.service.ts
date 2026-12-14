import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import { DATABASE, type Db, type RequestContext } from '@erp/platform';
import { BooksService, insertFiscalYear } from './books.service.js';
import { fiscalPeriods } from './db/schema.js';

@Injectable()
export class PeriodsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly books: BooksService,
  ) {}

  list(ctx: RequestContext, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const rows = await tx.select().from(fiscalPeriods).where(eq(fiscalPeriods.bookId, book.id)).orderBy(asc(fiscalPeriods.startDate));
      return rows.map(({ tenantId: _t, ...p }) => p);
    });
  }

  generateYear(ctx: RequestContext, startYear: number, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const fiscalYear = await insertFiscalYear(tx, ctx.tenantId, book.id, startYear, book.fiscalYearStartMonth);
      return { fiscalYear };
    });
  }

  /** Closing a period stops all posting into it (enforced in the database). */
  setStatus(ctx: RequestContext, id: string, status: 'open' | 'closed') {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx
        .update(fiscalPeriods)
        .set(status === 'closed' ? { status, closedBy: ctx.userId, closedAt: new Date() } : { status, closedBy: null, closedAt: null })
        .where(eq(fiscalPeriods.id, id))
        .returning();
      if (!row) throw new NotFoundException('Period not found');
      const { tenantId: _t, ...p } = row;
      return p;
    });
  }
}
