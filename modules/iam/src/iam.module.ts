import { type DynamicModule, Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ABILITY_RESOLVER } from '@erp/authz/nest';
import { DATABASE, type Db, EVENT_BUS, type EventBus, OutboxRelay } from '@erp/platform';
import { APPROVALS_API } from '@erp/iam-contracts';
import { AbilityService } from './ability.service.js';
import { ApprovalsService } from './approvals.service.js';
import { AuditService } from './audit.service.js';
import { AuthenticationGuard } from './authentication.guard.js';
import { CatalogService } from './catalog.service.js';
import { IAM_CONTROLLERS } from './http/controllers.js';
import { PoliciesService } from './policies.service.js';
import { RolesService } from './roles.service.js';
import { IAM_OPTIONS, type IamOptions } from './tokens.js';
import { UsersService } from './users.service.js';
import { WorkflowsService } from './workflows.service.js';

/**
 * Identity & Access Management. Other modules depend only on what this exports through
 * tokens defined in @erp/authz and @erp/iam-contracts, never on these classes directly.
 */
@Module({})
export class IamModule implements OnModuleInit, OnModuleDestroy {
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(IAM_OPTIONS) private readonly opts: IamOptions,
    @Inject(DATABASE) private readonly db: Db,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
  ) {}

  static forRoot(opts: IamOptions): DynamicModule {
    return {
      module: IamModule,
      global: true,
      controllers: IAM_CONTROLLERS,
      providers: [
        { provide: IAM_OPTIONS, useValue: opts },
        CatalogService,
        AuditService,
        AbilityService,
        RolesService,
        UsersService,
        PoliciesService,
        WorkflowsService,
        ApprovalsService,
        AuthenticationGuard,
        { provide: ABILITY_RESOLVER, useExisting: AbilityService },
        { provide: APPROVALS_API, useExisting: ApprovalsService },
      ],
      exports: [ABILITY_RESOLVER, APPROVALS_API, AuthenticationGuard],
    };
  }

  onModuleInit(): void {
    if (this.opts.runOutboxRelay === false) return;
    this.relay = new OutboxRelay(this.db, 'iam', this.bus);
    this.relay.start();
  }

  onModuleDestroy(): void {
    this.relay?.stop();
  }
}
