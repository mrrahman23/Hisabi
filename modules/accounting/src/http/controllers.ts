import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { type AppAbility, canUse } from '@erp/authz';
import { Auth, Authenticated, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  AccountingEventInput,
  BookQuery,
  BranchQuery,
  CreateAccountInput,
  CreateCostCenterInput,
  CreatePostingRuleInput,
  DismissUnpostedInput,
  SaveItemAccountsInput,
  SavePartyAccountsInput,
  SaveTaxAccountsInput,
  SaveWithholdingAccountsInput,
  UpdateWithholdingCodeInput,
  WithholdingCodeInput,
  PartyBalancesQuery,
  PartyStatementQuery,
  TaxCodeInput,
  UpdateTaxCodeInput,
  UnpostedListQuery,
  GenerateYearInput,
  IsoDate,
  JournalInput,
  JournalListQuery,
  LedgerQuery,
  ReceiptsPaymentsQuery,
  UpdateBookSettingsInput,
  ReverseJournalInput,
  RunAdHocReportInput,
  RunReportParams,
  SaveReportInput,
  SetupInput,
  TestPostingRuleInput,
  TrialBalanceQuery,
  UpdateAccountInput,
  UpdateJournalInput,
  VoucherInput,
} from '@erp/accounting-contracts';
import { AccountsService } from '../accounts.service.js';
import { BooksService } from '../books.service.js';
import { EventsService } from '../events.service.js';
import { InventoryPostingService } from '../inventory-posting.service.js';
import { JournalsService } from '../journals.service.js';
import { PartyLedgerService } from '../party-ledger.service.js';
import { TaxService } from '../tax.service.js';
import { WithholdingService } from '../withholding.service.js';
import { PeriodsService } from '../periods.service.js';
import { receiptsPaymentsToCsv, reportToCsv, ReportsService } from '../reports.service.js';
import { VouchersService } from '../vouchers.service.js';

const id = new ParseUUIDPipe();
interface HeaderWriter { setHeader(name: string, value: string): void }

@Controller('v1/accounting')
export class SetupController {
  constructor(private readonly books: BooksService) {}

  @Get('books')
  @RequirePermission('accounting.book:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility) {
    return this.books.list(ctx, ability);
  }

  @Post('setup')
  @RequirePermission('accounting.book:manage')
  setup(@Auth() ctx: RequestContext, @Body(new ZodPipe(SetupInput)) body: SetupInput) {
    return this.books.setup(ctx, body);
  }

  /** Balance display, negative cash rule, voucher defaults, and per-journal-type account rules. */
  @Get('settings')
  @RequirePermission('accounting.book:read')
  settings(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.books.getSettings(ctx, q.bookId);
  }

  @Put('settings')
  @RequirePermission('accounting.book:manage')
  updateSettings(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>, @Body(new ZodPipe(UpdateBookSettingsInput)) body: UpdateBookSettingsInput) {
    return this.books.updateSettings(ctx, body, q.bookId);
  }
}

const AccountListQuery = BranchQuery.extend({
  includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  balancesAsOf: IsoDate.optional(),
});

@Controller('v1/accounting/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('accounting.account:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(AccountListQuery)) q: z.infer<typeof AccountListQuery>) {
    return this.accounts.list(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('accounting.account:read')
  get(@Auth() ctx: RequestContext, @Param('id', id) accountId: string) {
    return this.accounts.get(ctx, accountId);
  }

  @Post()
  @RequirePermission('accounting.account:manage')
  create(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>, @Body(new ZodPipe(CreateAccountInput)) body: CreateAccountInput) {
    return this.accounts.create(ctx, body, q.bookId);
  }

  @Patch(':id')
  @RequirePermission('accounting.account:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) accountId: string, @Body(new ZodPipe(UpdateAccountInput)) body: UpdateAccountInput) {
    return this.accounts.update(ctx, accountId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('accounting.account:manage')
  remove(@Auth() ctx: RequestContext, @Param('id', id) accountId: string) {
    return this.accounts.remove(ctx, accountId);
  }
}

const UpdateCostCenterInput = z.object({ name: z.string().trim().min(1).max(120).optional(), isActive: z.boolean().optional() });

@Controller('v1/accounting/cost-centers')
export class CostCentersController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('accounting.cost_center:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.accounts.listCostCenters(ctx, q.bookId);
  }

  @Post()
  @RequirePermission('accounting.cost_center:manage')
  create(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>, @Body(new ZodPipe(CreateCostCenterInput)) body: CreateCostCenterInput) {
    return this.accounts.createCostCenter(ctx, body, q.bookId);
  }

  @Patch(':id')
  @RequirePermission('accounting.cost_center:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) ccId: string, @Body(new ZodPipe(UpdateCostCenterInput)) body: z.infer<typeof UpdateCostCenterInput>) {
    return this.accounts.updateCostCenter(ctx, ccId, body);
  }
}

@Controller('v1/accounting/periods')
export class PeriodsController {
  constructor(private readonly periods: PeriodsService) {}

  @Get()
  @RequirePermission('accounting.period:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.periods.list(ctx, q.bookId);
  }

  @Post('generate-year')
  @RequirePermission('accounting.period:close')
  generate(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>, @Body(new ZodPipe(GenerateYearInput)) body: GenerateYearInput) {
    return this.periods.generateYear(ctx, body.startYear, q.bookId);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('accounting.period:close')
  close(@Auth() ctx: RequestContext, @Param('id', id) periodId: string) {
    return this.periods.setStatus(ctx, periodId, 'closed');
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission('accounting.period:close')
  reopen(@Auth() ctx: RequestContext, @Param('id', id) periodId: string) {
    return this.periods.setStatus(ctx, periodId, 'open');
  }
}

@Controller('v1/accounting/journals')
export class JournalsController {
  constructor(private readonly journals: JournalsService) {}

  @Get()
  @RequirePermission('accounting.journal:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(JournalListQuery)) q: JournalListQuery) {
    return this.journals.list(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('accounting.journal:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) journalId: string) {
    return this.journals.get(ctx, journalId, ability);
  }

  @Post()
  @RequirePermission('accounting.journal:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(JournalInput)) body: JournalInput) {
    if (body.post && !canUse(ability, 'accounting.journal:post')) throw new ForbiddenException('Missing permission accounting.journal:post');
    return this.journals.create(ctx, ability, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.journal:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) journalId: string, @Body(new ZodPipe(UpdateJournalInput)) body: z.infer<typeof UpdateJournalInput>) {
    return this.journals.update(ctx, ability, journalId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('accounting.journal:create')
  remove(@Auth() ctx: RequestContext, @Param('id', id) journalId: string) {
    return this.journals.remove(ctx, journalId);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('accounting.journal:post')
  post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) journalId: string) {
    return this.journals.post(ctx, ability, journalId);
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('accounting.journal:reverse')
  reverse(@Auth() ctx: RequestContext, @Param('id', id) journalId: string, @Body(new ZodPipe(ReverseJournalInput)) body: ReverseJournalInput) {
    return this.journals.reverse(ctx, journalId, body);
  }
}

@Controller('v1/accounting')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get('posting-rules')
  @RequirePermission('accounting.posting_rule:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.events.listRules(ctx, q.bookId);
  }

  @Post('posting-rules')
  @RequirePermission('accounting.posting_rule:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(CreatePostingRuleInput)) body: CreatePostingRuleInput) {
    return this.events.createRule(ctx, body);
  }

  @Post('posting-rules/test')
  @HttpCode(200)
  @RequirePermission('accounting.posting_rule:read')
  test(@Auth() ctx: RequestContext, @Body(new ZodPipe(TestPostingRuleInput)) body: TestPostingRuleInput) {
    return this.events.testRule(ctx, body);
  }

  /** Integration entry point: other software sends business events here. */
  @Post('events')
  @RequirePermission('accounting.event:post')
  post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(AccountingEventInput)) body: AccountingEventInput) {
    return this.events.postEvent(ctx, ability, body);
  }
}

@Controller('v1/accounting/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @RequirePermission('accounting.report:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.reports.listDefinitions(ctx, q.bookId);
  }

  @Get('dashboard')
  @RequirePermission('accounting.report:read')
  dashboard(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(BranchQuery)) q: z.infer<typeof BranchQuery>) {
    return this.reports.dashboard(ctx, ability, q.bookId, q.branchId);
  }

  @Get('trial-balance')
  @RequirePermission('accounting.report:read')
  trialBalance(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(TrialBalanceQuery)) q: z.infer<typeof TrialBalanceQuery>) {
    return this.reports.trialBalance(ctx, ability, q);
  }

  @Get('ledger')
  @RequirePermission('accounting.report:read')
  ledger(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(LedgerQuery)) q: z.infer<typeof LedgerQuery>) {
    return this.reports.ledger(ctx, ability, q);
  }

  /** Receipt & Payment statement (cash and bank in and out, by the other side of each entry). */
  @Get('receipts-payments')
  @RequirePermission('accounting.report:read')
  async receiptsPayments(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(ReceiptsPaymentsQuery)) q: ReceiptsPaymentsQuery, @Res({ passthrough: true }) res: HeaderWriter) {
    const result = await this.reports.receiptsPayments(ctx, ability, q);
    if (q.format !== 'csv') return result;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="receipts-payments-${q.view}-${q.from}-${q.to}.csv"`);
    return receiptsPaymentsToCsv(result, q.view);
  }

  /** Run an unsaved definition (the report builder's live preview). */
  @Post('run')
  @HttpCode(200)
  @RequirePermission('accounting.report:read')
  runAdHoc(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(RunAdHocReportInput)) body: z.infer<typeof RunAdHocReportInput>) {
    return this.reports.run(ctx, ability, body.definition, body);
  }

  @Get(':code/run')
  @RequirePermission('accounting.report:read')
  async run(
    @Auth() ctx: RequestContext,
    @CurrentAbility() ability: AppAbility,
    @Param('code') code: string,
    @Query(new ZodPipe(RunReportParams)) q: z.infer<typeof RunReportParams>,
    @Res({ passthrough: true }) res: HeaderWriter,
  ) {
    const result = await this.reports.runByCode(ctx, ability, code, q);
    if (q.format !== 'csv') return result;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${code}-${result.asOf}.csv"`);
    return reportToCsv(result);
  }

  @Put()
  @RequirePermission('accounting.report:manage')
  save(@Auth() ctx: RequestContext, @Body(new ZodPipe(SaveReportInput)) body: SaveReportInput) {
    return this.reports.save(ctx, body);
  }

  @Delete(':code')
  @HttpCode(204)
  @RequirePermission('accounting.report:manage')
  remove(@Auth() ctx: RequestContext, @Param('code') code: string, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.reports.removeSaved(ctx, code, q.bookId);
  }
}

@Controller('v1/accounting/vouchers')
export class VouchersController {
  constructor(private readonly vouchers: VouchersService) {}

  /** Cash/bank payment or receipt voucher; posts immediately unless `post: false`. */
  @Post()
  @RequirePermission('accounting.journal:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(VoucherInput)) body: VoucherInput) {
    return this.vouchers.create(ctx, ability, body);
  }
}

/** Stock documents booked from Inventory: which accounts each item account group uses, and what could not be booked. */
@Controller('v1/accounting')
export class InventoryPostingController {
  constructor(private readonly posting: InventoryPostingService) {}

  @Get('item-accounts')
  @RequirePermission('accounting.book:read')
  itemAccounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.posting.itemAccounts(ctx, q.bookId);
  }

  @Put('item-accounts')
  @RequirePermission('accounting.book:manage')
  saveItemAccounts(@Auth() ctx: RequestContext, @Body(new ZodPipe(SaveItemAccountsInput)) body: SaveItemAccountsInput) {
    return this.posting.saveItemAccounts(ctx, body);
  }

  @Post('item-accounts/fill-defaults')
  @HttpCode(200)
  @RequirePermission('accounting.book:manage')
  fillDefaults(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.posting.fillDefaults(ctx, q.bookId);
  }

  @Get('unposted')
  @RequirePermission('accounting.journal:read')
  unposted(@Auth() ctx: RequestContext, @Query(new ZodPipe(UnpostedListQuery)) q: UnpostedListQuery) {
    return this.posting.listUnposted(ctx, q);
  }

  @Post('unposted/retry')
  @HttpCode(200)
  @RequirePermission('accounting.journal:post')
  retryAll(@Auth() ctx: RequestContext) {
    return this.posting.retryAll(ctx);
  }

  @Post('unposted/:id/retry')
  @HttpCode(200)
  @RequirePermission('accounting.journal:post')
  retry(@Auth() ctx: RequestContext, @Param('id', id) rowId: string) {
    return this.posting.retry(ctx, rowId);
  }

  @Post('unposted/:id/dismiss')
  @HttpCode(200)
  @RequirePermission('accounting.journal:post')
  dismiss(@Auth() ctx: RequestContext, @Param('id', id) rowId: string, @Body(new ZodPipe(DismissUnpostedInput)) body: DismissUnpostedInput) {
    return this.posting.dismiss(ctx, rowId, body);
  }
}

/** Customers and suppliers in the books: control accounts, balances with ageing, statements. */
@Controller('v1/accounting')
export class PartyLedgerController {
  constructor(private readonly ledger: PartyLedgerService) {}

  @Get('party-accounts')
  @RequirePermission('accounting.book:read')
  partyAccounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.ledger.partyAccounts(ctx, q.bookId);
  }

  @Put('party-accounts')
  @RequirePermission('accounting.book:manage')
  savePartyAccounts(@Auth() ctx: RequestContext, @Body(new ZodPipe(SavePartyAccountsInput)) body: SavePartyAccountsInput) {
    return this.ledger.savePartyAccounts(ctx, body);
  }

  @Post('party-accounts/fill-defaults')
  @HttpCode(200)
  @RequirePermission('accounting.book:manage')
  fillPartyAccounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.ledger.fillPartyAccounts(ctx, q.bookId);
  }

  /** Receivables or payables by party, aged. */
  @Get('party-balances')
  @RequirePermission('accounting.report:read')
  balances(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(PartyBalancesQuery)) q: PartyBalancesQuery) {
    return this.ledger.balances(ctx, ability, q);
  }

  @Get('parties/:id/statement')
  @RequirePermission('accounting.report:read')
  statement(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) partyId: string, @Query(new ZodPipe(PartyStatementQuery)) q: PartyStatementQuery) {
    return this.ledger.statement(ctx, ability, partyId, q);
  }
}

/** VAT codes and where each posts in every book. */
@Controller('v1/accounting/tax-codes')
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  /** Anyone signed in may read the codes: items, categories and parties pick from them. */
  @Get()
  @Authenticated()
  list(@Auth() ctx: RequestContext) {
    return this.tax.list(ctx);
  }

  @Post()
  @RequirePermission('accounting.book:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(TaxCodeInput)) body: TaxCodeInput) {
    return this.tax.create(ctx, body);
  }

  @Get('accounts')
  @RequirePermission('accounting.book:read')
  accounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.tax.accounts(ctx, q.bookId);
  }

  @Put('accounts')
  @RequirePermission('accounting.book:manage')
  saveAccounts(@Auth() ctx: RequestContext, @Body(new ZodPipe(SaveTaxAccountsInput)) body: SaveTaxAccountsInput) {
    return this.tax.saveAccounts(ctx, body);
  }

  @Post('accounts/fill-defaults')
  @HttpCode(200)
  @RequirePermission('accounting.book:manage')
  fillAccounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.tax.fillAccounts(ctx, q.bookId);
  }

  @Patch(':id')
  @RequirePermission('accounting.book:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) taxId: string, @Body(new ZodPipe(UpdateTaxCodeInput)) body: UpdateTaxCodeInput) {
    return this.tax.update(ctx, taxId, body);
  }
}

/** VAT and income tax withheld at source from supplier bills, and where each is owed in every book. */
@Controller('v1/accounting/withholding-codes')
export class WithholdingController {
  constructor(private readonly withholding: WithholdingService) {}

  /** Anyone signed in may read the codes: suppliers and bills pick from them. */
  @Get()
  @Authenticated()
  list(@Auth() ctx: RequestContext) {
    return this.withholding.list(ctx);
  }

  @Post()
  @RequirePermission('accounting.book:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(WithholdingCodeInput)) body: WithholdingCodeInput) {
    return this.withholding.create(ctx, body);
  }

  @Get('accounts')
  @RequirePermission('accounting.book:read')
  accounts(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.withholding.accounts(ctx, q.bookId);
  }

  @Put('accounts')
  @RequirePermission('accounting.book:manage')
  saveAccounts(@Auth() ctx: RequestContext, @Body(new ZodPipe(SaveWithholdingAccountsInput)) body: SaveWithholdingAccountsInput) {
    return this.withholding.saveAccounts(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.book:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) codeId: string, @Body(new ZodPipe(UpdateWithholdingCodeInput)) body: UpdateWithholdingCodeInput) {
    return this.withholding.update(ctx, codeId, body);
  }
}

export const ACCOUNTING_CONTROLLERS = [
  PartyLedgerController,
  TaxController,
  WithholdingController,
  InventoryPostingController,
  VouchersController,
  SetupController,
  AccountsController,
  CostCentersController,
  PeriodsController,
  JournalsController,
  EventsController,
  ReportsController,
];
