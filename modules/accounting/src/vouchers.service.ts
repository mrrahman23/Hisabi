import { BadRequestException, Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, type RequestContext } from '@erp/platform';
import { VOUCHER_SERIES, type VoucherInput } from '@erp/accounting-contracts';
import { BooksService } from './books.service.js';
import { BranchesService } from './branches.service.js';
import { accounts } from './db/schema.js';
import { type LineData, JournalsService } from './journals.service.js';

/**
 * Cash/bank payment and receipt vouchers. A voucher is a journal with its own number series;
 * posting goes through JournalsService.post, so limits, approvals and database checks all apply.
 */
@Injectable()
export class VouchersService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly books: BooksService,
    private readonly journals: JournalsService,
    private readonly branches: BranchesService,
  ) {}

  async create(ctx: RequestContext, ability: AppAbility, input: VoucherInput) {
    const res = await this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const branchId = await this.branches.forEntry(ctx, ability, book, input.branchId);
      const [cash] = await tx.select().from(accounts).where(and(eq(accounts.id, input.cashAccountId), eq(accounts.bookId, book.id)));
      if (!cash) throw new BadRequestException('Cash/bank account not found');
      if (cash.isGroup || !cash.isActive) throw new UnprocessableEntityException(`${cash.code} ${cash.name} cannot take entries`);
      if (cash.subtype !== input.mode) {
        throw new UnprocessableEntityException(`${cash.code} ${cash.name} is not a ${input.mode} account; choose a ${input.mode} account or switch the voucher type`);
      }

      const total = input.lines.reduce((s, l) => s.plus(l.amount), new Decimal(0));
      const discount = new Decimal(input.discountAmount ?? 0);
      if (discount.gte(total)) throw new UnprocessableEntityException('The discount must be less than the voucher total');
      const net = total.minus(discount);
      const pay = input.kind === 'payment';
      // particulars on one side, cash (and discount) on the other
      const side = (amount: Decimal | string, debit: boolean) => (debit ? { debit: new Decimal(amount).toFixed(4), credit: '0' } : { debit: '0', credit: new Decimal(amount).toFixed(4) });

      // the cash/bank line is always line 1, so printing and voucher screens can find it
      const lines: LineData[] = [
        { accountId: cash.id, ...side(net, !pay), description: input.narration || null, costCenterId: input.costCenterId ?? null, branchId: null, partyId: null },
        ...input.lines.map((l) => ({
          // a customer (receipt) or supplier (payment) without an account settles on its group's control account
          accountId: l.accountId ?? '',
          ...side(l.amount, pay),
          description: l.description ?? null,
          costCenterId: l.costCenterId ?? input.costCenterId ?? null,
          branchId: null,
          partyId: l.partyId ?? null,
        })),
      ];
      if (!discount.isZero() && input.discountAccountId) {
        lines.push({ accountId: input.discountAccountId, ...side(discount, !pay), description: 'Discount', costCenterId: input.costCenterId ?? null, branchId: null, partyId: null });
      }

      return this.journals.createInTx(
        tx,
        ctx,
        book,
        {
          journalType: input.kind,
          branchId,
          series: VOUCHER_SERIES[input.kind][input.mode],
          date: input.date,
          memo: input.narration,
          reference: input.reference ?? null,
          lines,
          externalSystem: input.externalSystem ?? null,
          externalId: input.externalId ?? null,
          sourceModule: input.externalSystem ? 'api' : null,
        },
        { manual: true, postNow: input.post },
      );
    });
    if (input.post && !res.duplicate) return this.journals.post(ctx, ability, res.id);
    return this.journals.get(ctx, res.id, ability);
  }
}
