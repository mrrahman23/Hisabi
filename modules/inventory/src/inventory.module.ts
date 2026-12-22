import { Global, Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { INVENTORY_API } from '@erp/inventory-contracts';
import { CostingService } from './costing.service.js';
import { InventoryApiService } from './inventory-api.service.js';
import { CatalogService } from './catalog.service.js';
import { ClassificationService } from './classification.service.js';
import { DocumentsService } from './documents.service.js';
import { INVENTORY_CONTROLLERS } from './http/controllers.js';
import { StockService } from './stock.service.js';
import { StoresService } from './stores.service.js';
import { CountsService } from './counts.service.js';
import { RequestsService } from './requests.service.js';
import { SettingsService } from './settings.service.js';

/**
 * Inventory. Depends only on shared packages, its own contracts and the org and parties contracts, so it
 * can run as its own service. Other modules use it through INVENTORY_API.
 */
@Global()
@Module({
  controllers: INVENTORY_CONTROLLERS,
  providers: [CatalogService, ClassificationService, DocumentsService, StockService, StoresService, SettingsService, RequestsService, CountsService, CostingService,
    InventoryApiService, { provide: INVENTORY_API, useExisting: InventoryApiService }],
  exports: [INVENTORY_API],
})
export class InventoryModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  onModuleInit(): void {
    this.relay = new OutboxRelay(this.db, 'inventory', this.bus);
    this.relay.start();
  }

  onModuleDestroy(): void {
    this.relay?.stop();
  }
}
