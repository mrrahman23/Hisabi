import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AppAbility } from '@erp/authz';
import { Auth, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  BillInput, BillListQuery, DepositInput, OrderInput, OrderListQuery, ReasonInput, ReceiptListQuery, ReceiveInput, ReturnUnbilledInput, WithholdingListQuery,
} from '@erp/purchase-contracts';
import { BillsService } from '../bills.service.js';
import { OrdersService } from '../orders.service.js';

const id = new ParseUUIDPipe();
const OnOrderQuery = z.object({ warehouseId: z.string().uuid() });
const LastPricesQuery = z.object({ items: z.string().max(20_000).transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean)).pipe(z.array(z.string().uuid()).max(300)) });

@Controller('v1/purchase/orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @RequirePermission('purchase.order:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(OrderListQuery)) q: OrderListQuery) {
    return this.orders.list(ctx, ability, q);
  }

  /** ?items=<id>,<id>: the latest supplier, unit and rate each item was ordered at. Declared before :id. */
  @Get('last-prices')
  @RequirePermission('purchase.order:read')
  lastPrices(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(LastPricesQuery)) q: z.infer<typeof LastPricesQuery>) {
    return this.orders.lastPrices(ctx, ability, q.items);
  }

  /** ?warehouseId=<id>: what that store still has on order per item (base units), drafts included. Declared before :id. */
  @Get('on-order')
  @RequirePermission('purchase.order:read')
  onOrder(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(OnOrderQuery)) q: z.infer<typeof OnOrderQuery>) {
    return this.orders.onOrder(ctx, ability, q.warehouseId);
  }

  @Get(':id')
  @RequirePermission('purchase.order:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string) {
    return this.orders.get(ctx, ability, oid);
  }

  @Post()
  @RequirePermission('purchase.order:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(OrderInput)) body: OrderInput) {
    return this.orders.create(ctx, ability, body);
  }

  /** A draft is replaced as a whole. */
  @Put(':id')
  @RequirePermission('purchase.order:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string, @Body(new ZodPipe(OrderInput)) body: OrderInput) {
    return this.orders.update(ctx, ability, oid, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('purchase.order:create')
  async remove(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string) {
    await this.orders.remove(ctx, ability, oid);
  }

  /** Send for approval (opens at once when no workflow applies). */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('purchase.order:create')
  submit(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string) {
    return this.orders.submit(ctx, ability, oid);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase.order:create')
  cancel(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string, @Body(new ZodPipe(ReasonInput)) body: ReasonInput) {
    return this.orders.cancel(ctx, ability, oid, body.reason);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('purchase.order:create')
  close(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string) {
    return this.orders.close(ctx, ability, oid);
  }

  /** Goods arrived: stock in at the order's price. */
  @Post(':id/receive')
  @RequirePermission('purchase.receipt:create')
  receive(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) oid: string, @Body(new ZodPipe(ReceiveInput)) body: ReceiveInput) {
    return this.orders.receive(ctx, ability, oid, body);
  }
}

@Controller('v1/purchase/receipts')
export class ReceiptsController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @RequirePermission('purchase.receipt:read', 'purchase.bill:create')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(ReceiptListQuery)) q: ReceiptListQuery) {
    return this.orders.listReceipts(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('purchase.receipt:read', 'purchase.bill:create')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) rid: string) {
    return this.orders.getReceipt(ctx, ability, rid);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase.receipt:create')
  cancel(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) rid: string, @Body(new ZodPipe(ReasonInput)) body: ReasonInput) {
    return this.orders.cancelReceipt(ctx, ability, rid, body.reason);
  }

  /** Send goods back before they are billed. */
  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission('purchase.receipt:create')
  returnUnbilled(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) rid: string, @Body(new ZodPipe(ReturnUnbilledInput)) body: ReturnUnbilledInput) {
    return this.orders.returnUnbilled(ctx, ability, rid, body);
  }
}

const SupplierQuery = z.object({ supplierId: z.string().uuid() });
const KindQuery = z.object({ kind: z.enum(['vds', 'tds']) });

@Controller('v1/purchase/bills')
export class BillsController {
  constructor(private readonly bills: BillsService) {}

  @Get()
  @RequirePermission('purchase.bill:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(BillListQuery)) q: BillListQuery) {
    return this.bills.list(ctx, ability, q);
  }

  /** Billed goods of a supplier that a debit note can send back or allow on. */
  @Get('returnable')
  @RequirePermission('purchase.bill:create')
  returnable(@Auth() ctx: RequestContext, @Query(new ZodPipe(SupplierQuery)) q: z.infer<typeof SupplierQuery>) {
    return this.bills.returnable(ctx, q.supplierId);
  }

  @Get(':id')
  @RequirePermission('purchase.bill:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string) {
    return this.bills.get(ctx, ability, bid);
  }

  @Get(':id/certificate')
  @RequirePermission('purchase.bill:read')
  certificate(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string, @Query(new ZodPipe(KindQuery)) q: z.infer<typeof KindQuery>) {
    return this.bills.certificate(ctx, ability, bid, q.kind);
  }

  @Post()
  @RequirePermission('purchase.bill:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(BillInput)) body: BillInput) {
    return this.bills.create(ctx, ability, body);
  }

  @Put(':id')
  @RequirePermission('purchase.bill:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string, @Body(new ZodPipe(BillInput)) body: BillInput) {
    return this.bills.update(ctx, ability, bid, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('purchase.bill:create')
  async remove(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string) {
    await this.bills.remove(ctx, ability, bid);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('purchase.bill:post')
  post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string) {
    return this.bills.post(ctx, ability, bid);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchase.bill:cancel')
  cancel(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) bid: string, @Body(new ZodPipe(ReasonInput)) body: ReasonInput) {
    return this.bills.cancel(ctx, ability, bid, body.reason);
  }
}

@Controller('v1/purchase/withholding')
export class WithholdingController {
  constructor(private readonly bills: BillsService) {}

  /** VDS and TDS certificates issued (the register). */
  @Get()
  @RequirePermission('purchase.bill:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(WithholdingListQuery)) q: WithholdingListQuery) {
    return this.bills.withholdingList(ctx, ability, q);
  }

  /** Record the treasury challan the withheld tax was paid with. */
  @Post('deposit')
  @HttpCode(200)
  @RequirePermission('purchase.withholding:manage')
  deposit(@Auth() ctx: RequestContext, @Body(new ZodPipe(DepositInput)) body: DepositInput) {
    return this.bills.deposit(ctx, body);
  }
}

export const PURCHASE_CONTROLLERS = [OrdersController, ReceiptsController, BillsController, WithholdingController];
