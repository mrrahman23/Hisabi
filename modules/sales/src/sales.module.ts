import { Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { SALES_CONTROLLERS } from './http/controllers.js';
import { PosService } from './pos.service.js';
import { RegistersService } from './registers.service.js';

/**
 * Point of sale. Uses items and stock only through INVENTORY_API, customers through PARTIES_API and
 * VAT rates through TAX_API; Accounting books closed shifts from its events. Can run as its own service.
 */
@Module({
  controllers: SALES_CONTROLLERS,
  providers: [RegistersService, PosService],
})
export class SalesModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  onModuleInit(): void {
    this.relay = new OutboxRelay(this.db, 'sales', this.bus);
    this.relay.start();
  }

  onModuleDestroy(): void {
    this.relay?.stop();
  }
}
