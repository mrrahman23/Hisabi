import { Global, Module } from '@nestjs/common';
import { PARTIES_API } from '@erp/parties-contracts';
import { PartiesController } from './http/controllers.js';
import { PartiesService } from './parties.service.js';

/** Customers and suppliers. Other modules use them only through PARTIES_API from @erp/parties-contracts. */
@Global()
@Module({
  controllers: [PartiesController],
  providers: [PartiesService, { provide: PARTIES_API, useExisting: PartiesService }],
  exports: [PARTIES_API],
})
export class PartiesModule {}
