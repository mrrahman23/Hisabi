import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { type AppAbility, scopeReach } from '@erp/authz';
import { Auth, Authenticated, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  BranchInput, CompanyInput, LocationInput, OrgSetupInput, UpdateBranchInput, UpdateCompanyInput, UpdateLocationInput,
} from '@erp/org-contracts';
import { OrgService } from '../org.service.js';

const id = new ParseUUIDPipe();

@Controller('v1/org')
export class OrgController {
  constructor(private readonly org: OrgService) {}

  /** Companies with their branches and locations. */
  @Get('tree')
  @RequirePermission('org.structure:read')
  tree(@Auth() ctx: RequestContext) {
    return this.org.tree(ctx);
  }

  /** Where the signed-in user can work: for the branch switcher. Needs no org permission. */
  @Get('places')
  @Authenticated()
  places(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility) {
    return this.org.places(ctx, scopeReach(ability));
  }

  @Post('setup')
  @RequirePermission('org.structure:manage')
  setup(@Auth() ctx: RequestContext, @Body(new ZodPipe(OrgSetupInput)) body: OrgSetupInput) {
    return this.org.setup(ctx, body);
  }

  @Post('companies')
  @RequirePermission('org.structure:manage')
  createCompany(@Auth() ctx: RequestContext, @Body(new ZodPipe(CompanyInput)) body: CompanyInput) {
    return this.org.createCompany(ctx, body);
  }

  @Patch('companies/:id')
  @RequirePermission('org.structure:manage')
  updateCompany(@Auth() ctx: RequestContext, @Param('id', id) cid: string, @Body(new ZodPipe(UpdateCompanyInput)) body: UpdateCompanyInput) {
    return this.org.updateCompany(ctx, cid, body);
  }

  @Post('branches')
  @RequirePermission('org.structure:manage')
  createBranch(@Auth() ctx: RequestContext, @Body(new ZodPipe(BranchInput)) body: BranchInput) {
    return this.org.createBranch(ctx, body);
  }

  @Patch('branches/:id')
  @RequirePermission('org.structure:manage')
  updateBranch(@Auth() ctx: RequestContext, @Param('id', id) bid: string, @Body(new ZodPipe(UpdateBranchInput)) body: UpdateBranchInput) {
    return this.org.updateBranch(ctx, bid, body);
  }

  @Post('locations')
  @RequirePermission('org.structure:manage')
  createLocation(@Auth() ctx: RequestContext, @Body(new ZodPipe(LocationInput)) body: LocationInput) {
    return this.org.createLocation(ctx, body);
  }

  @Patch('locations/:id')
  @RequirePermission('org.structure:manage')
  updateLocation(@Auth() ctx: RequestContext, @Param('id', id) lid: string, @Body(new ZodPipe(UpdateLocationInput)) body: UpdateLocationInput) {
    return this.org.updateLocation(ctx, lid, body);
  }
}
