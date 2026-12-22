import { Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { BillsService } from './bills.service.js';
import { PURCHASE_CONTROLLERS } from './http/controllers.js';
import { OrdersService } from './orders.service.js';

/**
 * Purchasing. Uses items and stock only through INVENTORY_API, suppliers through PARTIES_API, VAT and withholding
 * codes through TAX_API, branches through ORG_API and approvals through APPROVALS_API; Accounting books bills from
 * its events. Can run as its own service.
 */
@Module({
  controllers: PURCHASE_CONTROLLERS,
  providers: [OrdersService, BillsService],
})
export class PurchaseModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  onModuleInit(): void {
    this.relay = new OutboxRelay(this.db, 'purchase', this.bus);
    this.relay.start();
  }

  onModuleDestroy(): void {
    this.relay?.stop();
  }
}
