import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, type DomainEvent, EVENT_BUS, type EventBus, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { APPROVALS_API, type ApprovalDecidedV1, type ApprovalsApi, IamTopics } from '@erp/iam-contracts';
import {
  accountKind,
  AccountingTopics,
  allowedOn,
  type BookSettings,
  kindList,
  resolveSettings,
  DEBIT_NORMAL,
  isRestricted,
  type JournalInput,
  type JournalListQuery,
  type JournalPostedV1,
  type JournalReversedV1,
  type JournalType,
  type ReverseJournalInput,
  type UpdateJournalInput,
} from '@erp/accounting-contracts';
import { type Book, BooksService } from './books.service.js';
import { accounts, costCenters, journalLines, journals } from './db/schema.js';
import { localToday } from './engine/periods.js';

export const JOURNAL_DOCUMENT_TYPE = 'accounting.journal';

export interface LineData {
  accountId: string;
  debit: string;
  credit: string;
  description?: string | null;
  costCenterId?: string | null;
  branchId?: string | null;
  partyId?: string | null;
}

export interface JournalData {
  journalType: JournalType;
  /** Number series overriding the type's prefix (vouchers: CP, BP, CR, BR). */
  series?: string | null;
  date: string;
  memo: string;
  reference?: string | null;
  lines: LineData[];
  externalSystem?: string | null;
  externalId?: string | null;
  sourceModule?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  reversalOf?: string | null;
}

type JournalRow = typeof journals.$inferSelect;

@Injectable()
export class JournalsService implements OnModuleInit {
  private readonly log = new Logger('Accounting');

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(APPROVALS_API) private readonly approvals: ApprovalsApi,
    private readonly books: BooksService,
  ) {}

  onModuleInit(): void {
    this.bus.subscribe(IamTopics.ApprovalDecided, (e) => this.onApprovalDecided(e));
  }

  /* ------------------------------------------------------------------ queries */

  list(ctx: RequestContext, q: JournalListQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, q.bookId);
      const conds: SQL[] = [eq(journals.bookId, book.id)];
      if (q.status) conds.push(eq(journals.status, q.status));
      if (q.journalType) conds.push(eq(journals.journalType, q.journalType));
      if (q.series) conds.push(eq(journals.series, q.series));
      if (q.from) conds.push(gte(journals.date, q.from));
      if (q.to) conds.push(lte(journals.date, q.to));
      if (q.accountId) {
        conds.push(sql`exists (select 1 from accounting.journal_lines l where l.journal_id = ${journals.id} and l.account_id = ${q.accountId})`);
      }
      if (q.search) {
        const term = `%${q.search.replace(/[%_\\]/g, '\\$&')}%`;
        // also matches the accounts and notes on its lines, so "rent" finds every voucher that paid rent
        conds.push(or(
          ilike(journals.number, term), ilike(journals.memo, term), ilike(journals.reference, term),
          sql`exists (select 1 from accounting.journal_lines l join accounting.accounts a on a.id = l.account_id
                       where l.journal_id = ${journals.id} and (a.name ilike ${term} or a.code ilike ${term} or l.description ilike ${term}))`,
        )!);
      }
      const where = and(...conds);
      const [total] = await tx.select({ n: count() }).from(journals).where(where);
      const rows = await tx
        .select()
        .from(journals)
        .where(where)
        .orderBy(desc(journals.date), desc(journals.createdAt))
        .limit(q.limit)
        .offset(q.offset);
      return { total: total?.n ?? 0, items: rows.map(headerDto) };
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, (tx) => this.detail(tx, id));
  }

  /* ------------------------------------------------------------------ commands */

  create(ctx: RequestContext, ability: AppAbility, input: JournalInput) {
    return this.db
      .withTenant(ctx, async (tx) => {
        const book = await this.books.resolve(tx, input.bookId);
        return this.createInTx(tx, ctx, book, toData(input), { manual: true, postNow: input.post });
      })
      .then(async (res) => (input.post && !res.duplicate ? this.post(ctx, ability, res.id) : this.get(ctx, res.id)));
  }

  /**
   * Insert a draft journal. Idempotent on (externalSystem, externalId): a repeated call returns
   * the existing journal instead of booking twice.
   */
  async createInTx(tx: Tx, ctx: RequestContext, book: Book, data: JournalData, opts: { manual: boolean; postNow?: boolean }): Promise<{ id: string; duplicate: boolean }> {
    if (data.externalSystem && data.externalId) {
      const existing = await this.findExternal(tx, data.externalSystem, data.externalId);
      if (existing) return { id: existing, duplicate: true };
    }
    await this.validateLines(tx, book, data.lines, opts.manual, data.journalType);
    // checked again at posting; checking now means a refused "save & post" leaves no draft behind
    if (opts.manual && opts.postNow) await this.checkBalanceLimits(tx, book, data.date, data.lines);
    const id = newId();
    await tx.insert(journals).values({
      id,
      tenantId: ctx.tenantId,
      bookId: book.id,
      journalType: data.journalType,
      series: data.series ?? null,
      date: data.date,
      status: 'draft',
      // drafts show the debit total; posting recomputes it in the database
      total: debitTotal(data.lines),
      memo: data.memo,
      reference: data.reference ?? null,
      currency: book.baseCurrency,
      externalSystem: data.externalSystem ?? null,
      externalId: data.externalId ?? null,
      sourceModule: data.sourceModule ?? null,
      sourceType: data.sourceType ?? null,
      sourceId: data.sourceId ?? null,
      reversalOf: data.reversalOf ?? null,
      createdBy: ctx.userId,
    });
    await this.insertLines(tx, ctx, id, data.lines);
    return { id, duplicate: false };
  }

  update(ctx: RequestContext, id: string, input: UpdateJournalInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const j = await this.load(tx, id);
      if (j.status !== 'draft') throw new ConflictException('Only draft journals can be edited');
      const book = await this.books.resolve(tx, j.bookId);
      const data = toData({ ...input, post: false });
      await this.validateLines(tx, book, data.lines, true, data.journalType);
      await tx
        .update(journals)
        .set({ journalType: data.journalType, date: data.date, memo: data.memo, reference: data.reference ?? null, total: debitTotal(data.lines) })
        .where(eq(journals.id, id));
      await tx.delete(journalLines).where(eq(journalLines.journalId, id));
      await this.insertLines(tx, ctx, id, data.lines);
      return this.detail(tx, id);
    });
  }

  remove(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const j = await this.load(tx, id);
      if (j.status !== 'draft') throw new ConflictException('Only draft journals can be deleted; reverse posted ones');
      await tx.delete(journals).where(eq(journals.id, id));
    });
  }

  /**
   * Post a draft. Checks the user's posting rights against this journal (amount limits,
   * backdate windows, branch scope from IAM policies), then asks IAM whether an approval
   * workflow applies. Without one, it posts now; the database enforces balance, period and accounts.
   */
  async post(ctx: RequestContext, ability: AppAbility, id: string, permission = 'accounting.journal:post') {
    const { journal, snapshot } = await this.db.withTenant(ctx, async (tx) => {
      const journal = await this.load(tx, id);
      if (journal.status !== 'draft') throw new ConflictException(`Journal is ${journal.status.replace('_', ' ')}, not a draft`);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.journalId, id)).orderBy(asc(journalLines.lineNo));
      const total = checkBalanced(lines);
      if (isManual(journal)) {
        // settings may have changed since the draft was saved
        const book = await this.books.resolve(tx, journal.bookId);
        const data = lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit }));
        await this.validateLines(tx, book, data, true, journal.journalType as JournalType);
        await this.checkBalanceLimits(tx, book, journal.date, data);
      }
      const branches = [...new Set(lines.map((l) => l.branchId))];
      const snapshot = {
        amount: total.toNumber(),
        date: journal.date,
        journal_type: journal.journalType,
        branch_id: branches.length === 1 ? branches[0] : null,
        created_by: journal.createdBy,
      };
      return { journal, snapshot };
    });

    if (!canOn(ability, permission, snapshot)) {
      throw new ForbiddenException('Your posting rights do not cover this journal (amount, date or branch limit)');
    }

    const approval = await this.approvals.submit(ctx, { documentType: JOURNAL_DOCUMENT_TYPE, documentId: id, snapshot });

    return this.db.withTenant(ctx, async (tx) => {
      if (approval.required) {
        await tx
          .update(journals)
          .set({ status: 'pending_approval', approvalRequestId: approval.requestId })
          .where(and(eq(journals.id, id), eq(journals.status, 'draft')));
      } else {
        await this.markPosted(tx, ctx, journal.id, ctx.userId);
      }
      return this.detail(tx, id);
    });
  }

  /** Reverse a posted journal with an equal and opposite entry (posted immediately). */
  reverse(ctx: RequestContext, id: string, input: ReverseJournalInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const orig = await this.load(tx, id);
      if (orig.status !== 'posted') throw new ConflictException('Only posted journals can be reversed');
      const book = await this.books.resolve(tx, orig.bookId);
      const lines = await tx.select().from(journalLines).where(eq(journalLines.journalId, id)).orderBy(asc(journalLines.lineNo));
      const { id: revId } = await this.createInTx(
        tx,
        ctx,
        book,
        {
          journalType: orig.journalType as JournalType,
          date: input.date ?? localToday(book.timeZone),
          memo: input.memo ?? `Reversal of ${orig.number}${orig.memo ? `: ${orig.memo}` : ''}`,
          reference: orig.number,
          reversalOf: orig.id,
          sourceModule: 'accounting',
          sourceType: 'reversal',
          sourceId: orig.id,
          lines: lines.map((l) => ({
            accountId: l.accountId,
            debit: l.credit,
            credit: l.debit,
            description: l.description,
            costCenterId: l.costCenterId,
            branchId: l.branchId,
            partyId: l.partyId,
          })),
        },
        { manual: false },
      );
      await this.markPosted(tx, ctx, revId, ctx.userId);
      await tx.update(journals).set({ status: 'reversed', reversedBy: revId }).where(eq(journals.id, id));
      const payload: JournalReversedV1 = { journalId: id, reversalJournalId: revId };
      await writeOutbox(tx, 'accounting', { tenantId: ctx.tenantId, topic: AccountingTopics.JournalReversed, payload });
      return this.detail(tx, revId);
    });
  }

  /* ------------------------------------------------------------------ approvals */

  /** IAM decided an approval. Idempotent: events may be delivered more than once. */
  private async onApprovalDecided(event: DomainEvent): Promise<void> {
    const p = event.payload as ApprovalDecidedV1;
    if (p.documentType !== JOURNAL_DOCUMENT_TYPE) return;
    const ctx: RequestContext = { tenantId: event.tenantId, userId: p.decidedBy, requestId: `event:${event.id}` };
    try {
      await this.db.withTenant(ctx, async (tx) => {
        const [j] = await tx.select().from(journals).where(eq(journals.id, p.documentId));
        if (!j || j.status !== 'pending_approval' || j.approvalRequestId !== p.requestId) return;
        if (p.outcome === 'approved') await this.markPosted(tx, ctx, j.id, p.decidedBy);
        else await tx.update(journals).set({ status: 'draft', approvalRequestId: null }).where(eq(journals.id, j.id));
      });
    } catch (err) {
      // e.g. the period was closed while waiting: return it to draft so it can be fixed
      this.log.warn(`Approved journal ${p.documentId} could not be posted: ${(err as Error).message}`);
      await this.db.withTenant(ctx, (tx) =>
        tx.update(journals).set({ status: 'draft', approvalRequestId: null }).where(and(eq(journals.id, p.documentId), eq(journals.status, 'pending_approval'))),
      );
    }
  }

  /* ------------------------------------------------------------------ internals */

  private async markPosted(tx: Tx, ctx: RequestContext, id: string, postedBy: string): Promise<void> {
    const [row] = await tx.update(journals).set({ status: 'posted', postedBy }).where(eq(journals.id, id)).returning();
    if (!row) throw new NotFoundException('Journal not found');
    const payload: JournalPostedV1 = {
      journalId: row.id,
      bookId: row.bookId,
      number: row.number!,
      date: row.date,
      total: row.total,
      journalType: row.journalType,
      sourceModule: row.sourceModule,
      sourceId: row.sourceId,
    };
    await writeOutbox(tx, 'accounting', { tenantId: ctx.tenantId, topic: AccountingTopics.JournalPosted, payload });
  }

  private async findExternal(tx: Tx, system: string, externalId: string): Promise<string | undefined> {
    const [row] = await tx
      .select({ id: journals.id })
      .from(journals)
      .where(and(eq(journals.externalSystem, system), eq(journals.externalId, externalId)));
    return row?.id;
  }

  /**
   * Book setting `negativeCash: 'block'`: a manual entry may not take a cash or bank account below
   * zero as of its date. ('warn' is shown by the web app only.)
   */
  /**
   * Manual entries may not take an account past zero when either the book blocks negative cash
   * (cash and bank accounts) or the account itself is set to restrict (any account, measured on
   * its normal side, allowing `balanceLimit` past zero). Only accounts this entry moves the wrong
   * way are checked.
   */
  private async checkBalanceLimits(tx: Tx, book: Book, date: string, lines: { accountId: string; debit: string; credit: string }[]): Promise<void> {
    const blockCash = resolveSettings(book.settings).negativeCash === 'block';
    const net = new Map<string, Decimal>();
    for (const l of lines) net.set(l.accountId, (net.get(l.accountId) ?? new Decimal(0)).plus(l.debit).minus(l.credit));
    const ids = [...net.keys()];
    if (!ids.length) return;
    const accs = await tx.select().from(accounts).where(inArray(accounts.id, ids));
    for (const a of accs) {
      const debitNormal = DEBIT_NORMAL.includes(a.type);
      // movement in the account's natural sign: negative means this entry reduces it
      const move = debitNormal ? net.get(a.id)! : net.get(a.id)!.neg();
      if (!move.isNegative()) continue;
      const restricted = isRestricted(a.balanceSetting);
      const cash = blockCash && (a.subtype === 'cash' || a.subtype === 'bank');
      if (!restricted && !cash) continue;
      const r = await tx.execute<{ balance: string }>(sql`
        select coalesce(sum(l.debit - l.credit), 0) as balance
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
         where l.account_id = ${a.id} and j.status in ('posted', 'reversed') and j.date <= ${date}::date`);
      const raw = new Decimal(r.rows[0]?.balance ?? 0);
      const balance = debitNormal ? raw : raw.neg();
      const limit = restricted ? new Decimal(a.balanceLimit) : new Decimal(0);
      const after = balance.plus(move);
      if (after.plus(limit).isNegative()) {
        const side = debitNormal ? 'Dr' : 'Cr';
        const room = Decimal.max(balance.plus(limit), 0);
        throw new UnprocessableEntityException(
          `${a.code} ${a.name} would go ${restricted ? 'past zero' : 'below zero'}: balance ${balance.toFixed(2)} ${side} on ${date}` +
          `${limit.gt(0) ? ` (limit ${limit.toFixed(2)})` : ''}, this entry takes out ${move.abs().toFixed(2)}; at most ${room.toFixed(2)} is allowed. ` +
          (restricted ? 'The account is set to restrict its balance.' : 'Your book settings do not allow negative cash or bank balances.'),
        );
      }
    }
  }

  /** Friendly validation before the database's own checks. Manual entries also follow the book's account rules. */
  private async validateLines(tx: Tx, book: Book, lines: Pick<LineData, 'accountId' | 'debit' | 'credit' | 'costCenterId'>[], manual: boolean, journalType: JournalType): Promise<void> {
    const settings: BookSettings | null = manual ? resolveSettings(book.settings) : null;
    if (lines.length < 2) throw new BadRequestException('A journal needs at least two lines');
    const accIds = [...new Set(lines.map((l) => l.accountId))];
    const found = await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, accIds)));
    const byId = new Map(found.map((a) => [a.id, a]));
    const problems: string[] = [];
    lines.forEach((l, i) => {
      const a = byId.get(l.accountId);
      if (!a) problems.push(`line ${i + 1}: account not found in this book`);
      else if (a.isGroup) problems.push(`line ${i + 1}: ${a.code} ${a.name} is a group; choose a posting account`);
      else if (!a.isActive) problems.push(`line ${i + 1}: ${a.code} ${a.name} is inactive`);
      else if (manual && !a.allowManualEntries) problems.push(`line ${i + 1}: ${a.code} ${a.name} only accepts system entries`);
      else if (settings) {
        const side = new Decimal(l.debit || 0).gt(0) ? 'debit' : 'credit';
        if (!allowedOn(settings, journalType, side, a)) {
          const kinds = settings.accountRules[journalType][side] ?? [];
          problems.push(`line ${i + 1}: a ${journalType} journal cannot ${side} ${a.code} ${a.name} (${accountKind(a).replace('_', ' ')}); allowed: ${kindList(kinds)}`);
        }
      }
    });
    const ccIds = [...new Set(lines.map((l) => l.costCenterId).filter((x): x is string => !!x))];
    if (ccIds.length) {
      const ccs = await tx.select({ id: costCenters.id }).from(costCenters).where(and(eq(costCenters.bookId, book.id), inArray(costCenters.id, ccIds), eq(costCenters.isActive, true)));
      const ok = new Set(ccs.map((c) => c.id));
      ccIds.filter((id) => !ok.has(id)).forEach((id) => problems.push(`cost center ${id} not found or inactive`));
    }
    if (problems.length) throw new UnprocessableEntityException({ message: 'Invalid journal lines', issues: problems });
  }

  private async insertLines(tx: Tx, ctx: RequestContext, journalId: string, lines: LineData[]): Promise<void> {
    await tx.insert(journalLines).values(
      lines.map((l, i) => ({
        id: newId(),
        tenantId: ctx.tenantId,
        journalId,
        lineNo: i + 1,
        accountId: l.accountId,
        debit: l.debit,
        credit: l.credit,
        description: l.description ?? null,
        costCenterId: l.costCenterId ?? null,
        branchId: l.branchId ?? null,
        partyId: l.partyId ?? null,
      })),
    );
  }

  async load(tx: Tx, id: string): Promise<JournalRow> {
    const [j] = await tx.select().from(journals).where(eq(journals.id, id));
    if (!j) throw new NotFoundException('Journal not found');
    return j;
  }

  async detail(tx: Tx, id: string) {
    const j = await this.load(tx, id);
    const lines = await tx
      .select({
        id: journalLines.id,
        lineNo: journalLines.lineNo,
        accountId: journalLines.accountId,
        accountCode: accounts.code,
        accountName: accounts.name,
        debit: journalLines.debit,
        credit: journalLines.credit,
        description: journalLines.description,
        costCenterId: journalLines.costCenterId,
        costCenterCode: costCenters.code,
        branchId: journalLines.branchId,
        partyId: journalLines.partyId,
      })
      .from(journalLines)
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .leftJoin(costCenters, eq(costCenters.id, journalLines.costCenterId))
      .where(eq(journalLines.journalId, id))
      .orderBy(asc(journalLines.lineNo));
    const totalDebit = lines.reduce((s, l) => s.plus(l.debit), new Decimal(0));
    const totalCredit = lines.reduce((s, l) => s.plus(l.credit), new Decimal(0));
    return {
      ...headerDto(j),
      totalDebit: totalDebit.toFixed(2),
      totalCredit: totalCredit.toFixed(2),
      lines: lines.map((l) => ({ ...l, debit: new Decimal(l.debit).toFixed(2), credit: new Decimal(l.credit).toFixed(2) })),
    };
  }
}

/** Entered by a person (web app or direct API journal), as opposed to posting rules and reversals. */
const isManual = (j: { sourceModule: string | null }) => j.sourceModule === null || j.sourceModule === 'api';

const debitTotal = (lines: { debit: string }[]) => lines.reduce((s, l) => s.plus(l.debit || 0), new Decimal(0)).toFixed(4);

function checkBalanced(lines: { debit: string; credit: string }[]): Decimal {
  if (lines.length < 2) throw new UnprocessableEntityException('A journal needs at least two lines');
  const dr = lines.reduce((s, l) => s.plus(l.debit), new Decimal(0));
  const cr = lines.reduce((s, l) => s.plus(l.credit), new Decimal(0));
  if (!dr.eq(cr)) throw new UnprocessableEntityException(`Journal is not balanced: debit ${dr.toFixed(2)}, credit ${cr.toFixed(2)}`);
  if (dr.isZero()) throw new UnprocessableEntityException('Journal total cannot be zero');
  return dr;
}

function toData(input: Omit<JournalInput, 'bookId'> & { externalSystem?: string | null; externalId?: string | null }): JournalData {
  return {
    journalType: input.journalType,
    date: input.date,
    memo: input.memo,
    reference: input.reference ?? null,
    externalSystem: input.externalSystem ?? null,
    externalId: input.externalId ?? null,
    sourceModule: input.externalSystem ? 'api' : null,
    lines: input.lines.map((l) => ({
      accountId: l.accountId,
      debit: l.debit ?? '0',
      credit: l.credit ?? '0',
      description: l.description ?? null,
      costCenterId: l.costCenterId ?? null,
      branchId: l.branchId ?? null,
      partyId: l.partyId ?? null,
    })),
  };
}

function headerDto(j: JournalRow) {
  const { tenantId: _t, ...rest } = j;
  return { ...rest, total: new Decimal(rest.total).toFixed(2) };
}
