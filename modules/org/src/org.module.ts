import { Global, Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { ORG_API } from '@erp/org-contracts';
import { OrgController } from './http/controllers.js';
import { OrgService } from './org.service.js';

/** Organization structure. Other modules use it only through ORG_API from @erp/org-contracts. */
@Global()
@Module({
  controllers: [OrgController],
  providers: [OrgService, { provide: ORG_API, useExisting: OrgService }],
  exports: [ORG_API],
})
export class OrgModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;
  constructor(@Inject(DATABASE) private readonly db: Db, @Inject(EVENT_BUS) private readonly bus: EventBus) {}
  onModuleInit(): void { this.relay = new OutboxRelay(this.db, 'org', this.bus); this.relay.start(); }
  onModuleDestroy(): void { this.relay?.stop(); }
}
