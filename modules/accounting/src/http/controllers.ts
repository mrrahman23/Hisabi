import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { z } from 'zod';
import { type AppAbility, canUse } from '@erp/authz';
import { Auth, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  AccountingEventInput,
  BookQuery,
  CreateAccountInput,
  CreateCostCenterInput,
  CreatePostingRuleInput,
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
import { JournalsService } from '../journals.service.js';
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
  list(@Auth() ctx: RequestContext) {
    return this.books.list(ctx);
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

const AccountListQuery = BookQuery.extend({
  includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  balancesAsOf: IsoDate.optional(),
});

@Controller('v1/accounting/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('accounting.account:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(AccountListQuery)) q: z.infer<typeof AccountListQuery>) {
    return this.accounts.list(ctx, q);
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
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(JournalListQuery)) q: JournalListQuery) {
    return this.journals.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('accounting.journal:read')
  get(@Auth() ctx: RequestContext, @Param('id', id) journalId: string) {
    return this.journals.get(ctx, journalId);
  }

  @Post()
  @RequirePermission('accounting.journal:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(JournalInput)) body: JournalInput) {
    if (body.post && !canUse(ability, 'accounting.journal:post')) throw new ForbiddenException('Missing permission accounting.journal:post');
    return this.journals.create(ctx, ability, body);
  }

  @Patch(':id')
  @RequirePermission('accounting.journal:create')
  update(@Auth() ctx: RequestContext, @Param('id', id) journalId: string, @Body(new ZodPipe(UpdateJournalInput)) body: z.infer<typeof UpdateJournalInput>) {
    return this.journals.update(ctx, journalId, body);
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
  dashboard(@Auth() ctx: RequestContext, @Query(new ZodPipe(BookQuery)) q: z.infer<typeof BookQuery>) {
    return this.reports.dashboard(ctx, q.bookId);
  }

  @Get('trial-balance')
  @RequirePermission('accounting.report:read')
  trialBalance(@Auth() ctx: RequestContext, @Query(new ZodPipe(TrialBalanceQuery)) q: z.infer<typeof TrialBalanceQuery>) {
    return this.reports.trialBalance(ctx, q);
  }

  @Get('ledger')
  @RequirePermission('accounting.report:read')
  ledger(@Auth() ctx: RequestContext, @Query(new ZodPipe(LedgerQuery)) q: z.infer<typeof LedgerQuery>) {
    return this.reports.ledger(ctx, q);
  }

  /** Receipt & Payment statement (cash and bank in and out, by the other side of each entry). */
  @Get('receipts-payments')
  @RequirePermission('accounting.report:read')
  async receiptsPayments(@Auth() ctx: RequestContext, @Query(new ZodPipe(ReceiptsPaymentsQuery)) q: ReceiptsPaymentsQuery, @Res({ passthrough: true }) res: HeaderWriter) {
    const result = await this.reports.receiptsPayments(ctx, q);
    if (q.format !== 'csv') return result;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="receipts-payments-${q.view}-${q.from}-${q.to}.csv"`);
    return receiptsPaymentsToCsv(result, q.view);
  }

  /** Run an unsaved definition (the report builder's live preview). */
  @Post('run')
  @HttpCode(200)
  @RequirePermission('accounting.report:read')
  runAdHoc(@Auth() ctx: RequestContext, @Body(new ZodPipe(RunAdHocReportInput)) body: z.infer<typeof RunAdHocReportInput>) {
    return this.reports.run(ctx, body.definition, body);
  }

  @Get(':code/run')
  @RequirePermission('accounting.report:read')
  async run(
    @Auth() ctx: RequestContext,
    @Param('code') code: string,
    @Query(new ZodPipe(RunReportParams)) q: z.infer<typeof RunReportParams>,
    @Res({ passthrough: true }) res: HeaderWriter,
  ) {
    const result = await this.reports.runByCode(ctx, code, q);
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

export const ACCOUNTING_CONTROLLERS = [
  VouchersController,
  SetupController,
  AccountsController,
  CostCentersController,
  PeriodsController,
  JournalsController,
  EventsController,
  ReportsController,
];
