import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AppAbility } from '@erp/authz';
import { Auth, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  CloseShiftInput, OpenShiftInput, RegisterInput, SaleListQuery, ShiftListQuery, SyncInput, UpdateRegisterInput,
} from '@erp/sales-contracts';
import { PosService } from '../pos.service.js';
import { RegistersService } from '../registers.service.js';

const id = new ParseUUIDPipe();
const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const AnalyticsQuery = z.object({ from: IsoDay, to: IsoDay, registerId: z.string().uuid().optional() })
  .refine((q) => q.from <= q.to, 'from must not be after to')
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 366, 'At most a year at a time');
const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'A month as YYYY-MM');
const GoalInput = z.object({ amount: z.string().regex(/^\d{1,15}(\.\d{1,2})?$/).refine((v) => Number(v) > 0, 'More than zero').nullable() });

@Controller('v1/sales/registers')
export class RegistersController {
  constructor(private readonly registers: RegistersService) {}

  /** Every register, with whether you may sell on it (cashiers see this to pick a till). */
  @Get()
  @RequirePermission('sales.pos:use', 'sales.sale:read', 'sales.register:manage')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility) {
    return this.registers.list(ctx, ability);
  }

  @Get(':id')
  @RequirePermission('sales.pos:use', 'sales.sale:read', 'sales.register:manage')
  get(@Auth() ctx: RequestContext, @Param('id', id) rid: string) {
    return this.registers.get(ctx, rid);
  }

  /** What the till keeps to sell offline: register, catalog with prices and stock, VAT rates, open shift. */
  @Get(':id/bootstrap')
  @RequirePermission('sales.pos:use')
  bootstrap(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) rid: string) {
    return this.registers.bootstrap(ctx, ability, rid);
  }

  @Post()
  @RequirePermission('sales.register:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(RegisterInput)) body: RegisterInput) {
    return this.registers.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('sales.register:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) rid: string, @Body(new ZodPipe(UpdateRegisterInput)) body: UpdateRegisterInput) {
    return this.registers.update(ctx, rid, body);
  }
}

@Controller('v1/sales')
export class PosController {
  constructor(private readonly pos: PosService) {}

  /** Tills send their work here, oldest first; each piece is kept once however often it comes. */
  @Post('sync')
  @HttpCode(200)
  @RequirePermission('sales.pos:use')
  sync(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(SyncInput)) body: SyncInput) {
    return this.pos.sync(ctx, ability, body);
  }

  @Post('shifts')
  @RequirePermission('sales.pos:use')
  open(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(OpenShiftInput)) body: OpenShiftInput) {
    return this.pos.open(ctx, ability, body);
  }

  @Post('shifts/:id/close')
  @HttpCode(200)
  @RequirePermission('sales.pos:use', 'sales.shift:manage')
  close(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) sid: string, @Body(new ZodPipe(CloseShiftInput.omit({ shiftId: true }))) body: Omit<CloseShiftInput, 'shiftId'>) {
    return this.pos.close(ctx, ability, { ...body, shiftId: sid });
  }

  @Get('shifts')
  @RequirePermission('sales.sale:read', 'sales.pos:use')
  shifts(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(ShiftListQuery)) q: ShiftListQuery) {
    return this.pos.listShifts(ctx, ability, q);
  }

  /** X-report (open) or Z-report (closed). */
  @Get('shifts/:id')
  @RequirePermission('sales.sale:read', 'sales.pos:use')
  shift(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) sid: string) {
    return this.pos.shift(ctx, ability, sid);
  }

  @Get('sales')
  @RequirePermission('sales.sale:read')
  sales(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(SaleListQuery)) q: SaleListQuery) {
    return this.pos.listSales(ctx, ability, q);
  }

  /** A receipt by number, to take goods back. */
  @Get('sales/by-number')
  @RequirePermission('sales.sale:read', 'sales.pos:use')
  byNumber(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(z.object({ number: z.string().trim().min(1).max(60) }))) q: { number: string }) {
    return this.pos.findByNumber(ctx, ability, q.number);
  }

  @Get('sales/:id')
  @RequirePermission('sales.sale:read', 'sales.pos:use')
  sale(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) saleId: string) {
    return this.pos.sale(ctx, ability, saleId);
  }

  /** Take the stock out again for a sale whose stock failed (after receiving the missing goods). */
  @Post('sales/:id/retry-stock')
  @HttpCode(200)
  @RequirePermission('sales.shift:manage')
  retry(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) saleId: string) {
    return this.pos.retryStock(ctx, ability, saleId);
  }

  /** What tills sent that could not be kept. */
  @Get('analytics')
  @RequirePermission('sales.sale:read')
  analytics(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(AnalyticsQuery)) q: z.infer<typeof AnalyticsQuery>) {
    return this.pos.analytics(ctx, ability, q);
  }

  @Get('goals/:month')
  @RequirePermission('sales.sale:read')
  goal(@Auth() ctx: RequestContext, @Param('month', new ZodPipe(Month)) month: string) {
    return this.pos.goal(ctx, month);
  }

  @Put('goals/:month')
  @RequirePermission('sales.register:manage')
  setGoal(@Auth() ctx: RequestContext, @Param('month', new ZodPipe(Month)) month: string, @Body(new ZodPipe(GoalInput)) body: z.infer<typeof GoalInput>) {
    return this.pos.setGoal(ctx, month, body.amount);
  }

  @Get('rejected')
  @RequirePermission('sales.shift:manage')
  rejected(@Auth() ctx: RequestContext) {
    return this.pos.rejected(ctx);
  }

  @Delete('rejected/:id')
  @HttpCode(204)
  @RequirePermission('sales.shift:manage')
  dismiss(@Auth() ctx: RequestContext, @Param('id', id) rid: string) {
    return this.pos.dismissRejected(ctx, rid);
  }
}

export const SALES_CONTROLLERS = [RegistersController, PosController];
