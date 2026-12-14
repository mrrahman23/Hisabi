import { Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { AccountsService } from './accounts.service.js';
import { BooksService } from './books.service.js';
import { EventsService } from './events.service.js';
import { ACCOUNTING_CONTROLLERS } from './http/controllers.js';
import { JournalsService } from './journals.service.js';
import { VouchersService } from './vouchers.service.js';
import { PeriodsService } from './periods.service.js';
import { ReportsService } from './reports.service.js';

/**
 * Accounting. Depends on IAM only through @erp/iam-contracts (APPROVALS_API, approval events)
 * and @erp/authz, so it can run as a separate service later.
 */
@Module({
  controllers: ACCOUNTING_CONTROLLERS,
  providers: [BooksService, AccountsService, PeriodsService, JournalsService, EventsService, ReportsService, VouchersService],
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
