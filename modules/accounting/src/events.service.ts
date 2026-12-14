import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, max } from 'drizzle-orm';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  type AccountingEventInput,
  type CreatePostingRuleInput,
  PostingRuleDefinition,
  type TestPostingRuleInput,
} from '@erp/accounting-contracts';
import { type Book, BooksService } from './books.service.js';
import { accounts, costCenters, postingRules } from './db/schema.js';
import { compile, ExprError } from './engine/expr.js';
import { localToday } from './engine/periods.js';
import { applyRule, RuleError, type RuleOutput } from './engine/posting.js';
import { type LineData, JournalsService } from './journals.service.js';

/**
 * Business events from any software become journals through posting rules, so the sender
 * (POS, payroll, hotel PMS, an external shop) never needs to know the chart of accounts.
 */
@Injectable()
export class EventsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly books: BooksService,
    private readonly journals: JournalsService,
  ) {}

  listRules(ctx: RequestContext, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const rows = await tx
        .select()
        .from(postingRules)
        .where(and(eq(postingRules.bookId, book.id), eq(postingRules.isActive, true)))
        .orderBy(asc(postingRules.eventType));
      return rows.map(({ tenantId: _t, ...r }) => r);
    });
  }

  /** New rule for an event type, or a new version replacing the active one. */
  createRule(ctx: RequestContext, input: CreatePostingRuleInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      validateDefinition(input.definition);
      const [prev] = await tx
        .select({ v: max(postingRules.version) })
        .from(postingRules)
        .where(and(eq(postingRules.bookId, book.id), eq(postingRules.eventType, input.eventType)));
      await tx
        .update(postingRules)
        .set({ isActive: false })
        .where(and(eq(postingRules.bookId, book.id), eq(postingRules.eventType, input.eventType), eq(postingRules.isActive, true)));
      const row = {
        id: newId(),
        tenantId: ctx.tenantId,
        bookId: book.id,
        eventType: input.eventType,
        name: input.name,
        version: (prev?.v ?? 0) + 1,
        definition: input.definition,
        isActive: true,
        createdBy: ctx.userId,
      };
      await tx.insert(postingRules).values(row);
      const { tenantId: _t, ...dto } = row;
      return dto;
    });
  }

  /** Dry run: show the journal a payload would produce, without saving anything. */
  testRule(ctx: RequestContext, input: TestPostingRuleInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const out = run(input.definition, input.payload, input.occurredAt ?? localToday(book.timeZone));
      const lines = await this.resolveLines(tx, book, out);
      const names = new Map((await tx.select().from(accounts).where(inArray(accounts.id, lines.map((l) => l.accountId)))).map((a) => [a.id, a]));
      return {
        journalType: out.journalType,
        date: out.date,
        memo: out.memo,
        reference: out.reference,
        lines: lines.map((l) => ({ ...l, accountCode: names.get(l.accountId)?.code, accountName: names.get(l.accountId)?.name })),
      };
    });
  }

  /** Book an event. Retrying with the same eventId returns the original journal. */
  async postEvent(ctx: RequestContext, ability: AppAbility, input: AccountingEventInput) {
    const res = await this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const [rule] = await tx
        .select()
        .from(postingRules)
        .where(and(eq(postingRules.bookId, book.id), eq(postingRules.eventType, input.eventType), eq(postingRules.isActive, true)))
        .orderBy(desc(postingRules.version))
        .limit(1);
      if (!rule) throw new NotFoundException(`No posting rule for event type "${input.eventType}"`);
      const out = run(PostingRuleDefinition.parse(rule.definition), input.payload, input.occurredAt ?? localToday(book.timeZone));
      const lines = await this.resolveLines(tx, book, out);
      return this.journals.createInTx(
        tx,
        ctx,
        book,
        {
          journalType: out.journalType,
          date: out.date,
          memo: out.memo,
          reference: out.reference,
          lines,
          externalSystem: `${input.sourceSystem}:${input.eventType}`,
          externalId: input.eventId,
          sourceModule: input.sourceSystem,
          sourceType: input.eventType,
          sourceId: input.eventId,
        },
        { manual: false },
      );
    });
    if (input.post && !res.duplicate) {
      return { duplicate: false, journal: await this.journals.post(ctx, ability, res.id, 'accounting.event:post') };
    }
    return { duplicate: res.duplicate, journal: await this.journals.get(ctx, res.id) };
  }

  private async resolveLines(tx: Tx, book: Book, out: RuleOutput): Promise<LineData[]> {
    const codes = [...new Set(out.lines.map((l) => l.accountCode))];
    const accs = await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.code, codes)));
    const byCode = new Map(accs.map((a) => [a.code, a]));
    const missing = codes.filter((c) => !byCode.has(c));
    if (missing.length) throw new UnprocessableEntityException(`Posting rule refers to unknown account codes: ${missing.join(', ')}`);

    const ccCodes = [...new Set(out.lines.map((l) => l.costCenterCode).filter((c): c is string => !!c))];
    const ccs = ccCodes.length
      ? await tx.select().from(costCenters).where(and(eq(costCenters.bookId, book.id), inArray(costCenters.code, ccCodes)))
      : [];
    const ccByCode = new Map(ccs.map((c) => [c.code, c.id]));
    const missingCc = ccCodes.filter((c) => !ccByCode.has(c));
    if (missingCc.length) throw new UnprocessableEntityException(`Unknown cost center codes: ${missingCc.join(', ')}`);

    const uuidOrNull = (v: string | null) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
    return out.lines.map((l) => ({
      accountId: byCode.get(l.accountCode)!.id,
      debit: l.side === 'debit' ? l.amount.toFixed(4) : '0',
      credit: l.side === 'credit' ? l.amount.toFixed(4) : '0',
      description: l.description,
      costCenterId: l.costCenterCode ? ccByCode.get(l.costCenterCode)! : null,
      branchId: uuidOrNull(l.branchId),
      partyId: uuidOrNull(l.partyId),
    }));
  }
}

function run(def: PostingRuleDefinition, payload: Record<string, unknown>, occurredAt: string): RuleOutput {
  try {
    return applyRule(def, payload, occurredAt);
  } catch (err) {
    if (err instanceof RuleError || err instanceof ExprError) throw new UnprocessableEntityException(err.message);
    throw err;
  }
}

/** Catch syntax errors in expressions when the rule is saved, not when the first event arrives. */
function validateDefinition(def: PostingRuleDefinition): void {
  try {
    for (const l of def.lines) compile(l.amount);
  } catch (err) {
    throw new UnprocessableEntityException((err as Error).message);
  }
}
