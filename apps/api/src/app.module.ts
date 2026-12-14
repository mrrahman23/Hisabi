import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PermissionGuard } from '@erp/authz/nest';
import { AccountingModule, accountingManifest } from '@erp/accounting';
import { AuthenticationGuard, IamModule } from '@erp/iam';
import { AppExceptionFilter } from './exception.filter.js';
import { CoreModule } from './core.module.js';
import { DevAuthController } from './dev-auth.controller.js';
import { HealthController } from './health.controller.js';

/**
 * The deployable host. Today it runs every module in one process (modular monolith).
 * To split a module out later, it gets its own host like this one, and the in-process
 * providers behind ABILITY_RESOLVER / APPROVALS_API are swapped for network clients.
 */
@Module({
  imports: [
    CoreModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    IamModule.forRoot({
      // Each module adds its permission manifest here (inventory, hrm, ... later).
      manifests: [accountingManifest],
    }),
    AccountingModule,
  ],
  // DevAuthController exists only in development (DEV_AUTH=true); see dev-auth.controller.ts.
  controllers: [HealthController, ...(process.env.DEV_AUTH === 'true' ? [DevAuthController] : [])],
  providers: [
    // Order matters: rate limit -> authenticate -> authorize.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useExisting: AuthenticationGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
  ],
})
export class AppModule {}
