import { Global, Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { TAX_API } from '@erp/accounting-contracts';
import { AccountsService } from './accounts.service.js';
import { BooksService } from './books.service.js';
import { BranchesService } from './branches.service.js';
import { EventsService } from './events.service.js';
import { InventoryPostingService } from './inventory-posting.service.js';
import { ACCOUNTING_CONTROLLERS } from './http/controllers.js';
import { JournalsService } from './journals.service.js';
import { PartyLedgerService } from './party-ledger.service.js';
import { TaxService } from './tax.service.js';
import { WithholdingService } from './withholding.service.js';
import { VouchersService } from './vouchers.service.js';
import { PeriodsService } from './periods.service.js';
import { ReportsService } from './reports.service.js';

/**
 * Accounting. Depends on IAM only through @erp/iam-contracts (APPROVALS_API, approval events),
 * on the organization only through ORG_API (companies and branches), on customers and suppliers only
 * through PARTIES_API, and on @erp/authz,
 * and on Inventory only through @erp/inventory-contracts (stock document events it books),
 * so it can run as a separate service later.
 */
@Global()
@Module({
  controllers: ACCOUNTING_CONTROLLERS,
  providers: [BranchesService, BooksService, AccountsService, PeriodsService, JournalsService, EventsService, ReportsService, VouchersService, InventoryPostingService, PartyLedgerService, TaxService, WithholdingService,
    { provide: TAX_API, useExisting: TaxService }],
  exports: [TAX_API],
})
export class AccountingModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  onModuleInit(): void {
    this.relay = new OutboxRelay(this.db, 'accounting', this.bus);
    this.relay.start();
  }

  onModuleDestroy(): void {
    this.relay?.stop();
  }
}
