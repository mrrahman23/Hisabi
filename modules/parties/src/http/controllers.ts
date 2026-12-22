import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Auth, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import { PartyGroupInput, PartyInput, PartyListQuery, UpdatePartyGroupInput, UpdatePartyInput } from '@erp/parties-contracts';
import { PartiesService } from '../parties.service.js';

const id = new ParseUUIDPipe();

@Controller('v1/parties')
export class PartiesController {
  constructor(private readonly parties: PartiesService) {}

  @Get('groups')
  @RequirePermission('parties.party:read')
  groups(@Auth() ctx: RequestContext) {
    return this.parties.listGroups(ctx);
  }

  @Post('groups')
  @RequirePermission('parties.group:manage')
  createGroup(@Auth() ctx: RequestContext, @Body(new ZodPipe(PartyGroupInput)) body: PartyGroupInput) {
    return this.parties.createGroup(ctx, body);
  }

  @Patch('groups/:id')
  @RequirePermission('parties.group:manage')
  updateGroup(@Auth() ctx: RequestContext, @Param('id', id) gid: string, @Body(new ZodPipe(UpdatePartyGroupInput)) body: UpdatePartyGroupInput) {
    return this.parties.updateGroup(ctx, gid, body);
  }

  @Get()
  @RequirePermission('parties.party:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(PartyListQuery)) q: PartyListQuery) {
    return this.parties.search(ctx, q);
  }

  @Get(':id')
  @RequirePermission('parties.party:read')
  one(@Auth() ctx: RequestContext, @Param('id', id) pid: string) {
    return this.parties.getOne(ctx, pid);
  }

  @Post()
  @RequirePermission('parties.party:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(PartyInput)) body: PartyInput) {
    return this.parties.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('parties.party:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) pid: string, @Body(new ZodPipe(UpdatePartyInput)) body: UpdatePartyInput) {
    return this.parties.update(ctx, pid, body);
  }
}
