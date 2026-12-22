import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { type AppAbility, canUse } from '@erp/authz';
import { Auth, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { type RequestContext, ZodPipe } from '@erp/platform';
import {
  AccountGroupInput,
  CategoryInput,
  UpdateAccountGroupInput,
  UpdateCategoryInput,
  CancelDocumentInput,
  CountInput,
  CountListQuery,
  ReceiveTransferInput,
  RequestDecisionInput,
  RequestInput,
  RequestListQuery,
  ReorderQuery,
  SettingsInput,
  StoreItemsInput,
  CreateUnitInput,
  DocListQuery,
  DocumentInput,
  ItemInput,
  ItemLedgerQuery,
  LotsQuery,
  PlanQuery,
  RecipeInput,
  StockQuery,
  UpdateDocumentInput,
  UpdateItemInput,
  StockCheckQuery,
  VariantsInput,
  UpdateRecipeInput,
  UpdateUnitInput,
} from '@erp/inventory-contracts';
import { CatalogService } from '../catalog.service.js';
import { ClassificationService } from '../classification.service.js';
import { DocumentsService } from '../documents.service.js';
import { StockService } from '../stock.service.js';
import { CountsService } from '../counts.service.js';
import { RequestsService } from '../requests.service.js';
import { SettingsService } from '../settings.service.js';
import { StoresService } from '../stores.service.js';

const id = new ParseUUIDPipe();
const SetupInput = z.object({
  warehouseName: z.string().trim().min(1).max(120).default('Main Store'),
  companyName: z.string().trim().min(1).max(160).optional(),
  businessType: SettingsInput.shape.businessType,
});
const ItemListQuery = z.object({
  search: z.string().trim().max(100).optional(),
  includeInactive: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** This category and the ones under it. */
  categoryId: z.string().uuid().optional(),
  /** A group's id, or "none" for items without one. */
  accountGroupId: z.union([z.string().uuid(), z.literal('none')]).optional(),
  /** A product's sizes/colours. */
  parentId: z.string().uuid().optional(),
  /** Products with variants hold no stock: pickers on stock documents leave them out. */
  products: z.enum(['include', 'exclude', 'only']).default('include'),
});

@Controller('v1/inventory')
export class InventorySetupController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly stores: StoresService,
    private readonly settings: SettingsService,
  ) {}

  @Get('status')
  @RequirePermission('inventory.item:read')
  status(@Auth() ctx: RequestContext) {
    return this.stores.status(ctx);
  }

  @Post('setup')
  @RequirePermission('inventory.setup:manage')
  async setup(@Auth() ctx: RequestContext, @Body(new ZodPipe(SetupInput)) body: z.infer<typeof SetupInput>) {
    const r = await this.stores.setup(ctx, body);
    if (body.businessType) await this.settings.update(ctx, { businessType: body.businessType });
    return r;
  }

  @Get('settings')
  @RequirePermission('inventory.item:read')
  getSettings(@Auth() ctx: RequestContext) {
    return this.settings.get(ctx);
  }

  @Patch('settings')
  @RequirePermission('inventory.setup:manage')
  updateSettings(@Auth() ctx: RequestContext, @Body(new ZodPipe(SettingsInput)) body: SettingsInput) {
    return this.settings.update(ctx, body);
  }

  @Get('units')
  @RequirePermission('inventory.item:read')
  units(@Auth() ctx: RequestContext) {
    return this.catalog.listUnits(ctx);
  }

  @Post('units')
  @RequirePermission('inventory.setup:manage')
  createUnit(@Auth() ctx: RequestContext, @Body(new ZodPipe(CreateUnitInput)) body: CreateUnitInput) {
    return this.catalog.createUnit(ctx, body);
  }

  @Patch('units/:id')
  @RequirePermission('inventory.setup:manage')
  updateUnit(@Auth() ctx: RequestContext, @Param('id', id) unitId: string, @Body(new ZodPipe(UpdateUnitInput)) body: UpdateUnitInput) {
    return this.catalog.updateUnit(ctx, unitId, body);
  }

  /** Stores = the organization's locations that hold stock. Created and renamed under Organization. */
  @Get('warehouses')
  @RequirePermission('inventory.item:read')
  warehouses(@Auth() ctx: RequestContext) {
    return this.stores.list(ctx);
  }

  @Post('warehouses/:id/default')
  @HttpCode(200)
  @RequirePermission('inventory.setup:manage')
  setDefault(@Auth() ctx: RequestContext, @Param('id', id) whId: string) {
    return this.stores.setDefault(ctx, whId);
  }
}

/** Item categories (a tree) and account groups (where an item's money goes in the books). */
@Controller('v1/inventory')
export class ClassificationController {
  constructor(private readonly cls: ClassificationService) {}

  @Get('account-groups')
  @RequirePermission('inventory.item:read')
  groups(@Auth() ctx: RequestContext) {
    return this.cls.listGroups(ctx);
  }

  @Post('account-groups')
  @RequirePermission('inventory.item:manage')
  createGroup(@Auth() ctx: RequestContext, @Body(new ZodPipe(AccountGroupInput)) body: AccountGroupInput) {
    return this.cls.createGroup(ctx, body);
  }

  @Patch('account-groups/:id')
  @RequirePermission('inventory.item:manage')
  updateGroup(@Auth() ctx: RequestContext, @Param('id', id) groupId: string, @Body(new ZodPipe(UpdateAccountGroupInput)) body: UpdateAccountGroupInput) {
    return this.cls.updateGroup(ctx, groupId, body);
  }

  @Get('categories')
  @RequirePermission('inventory.item:read')
  categories(@Auth() ctx: RequestContext) {
    return this.cls.listCategories(ctx);
  }

  @Post('categories')
  @RequirePermission('inventory.item:manage')
  createCategory(@Auth() ctx: RequestContext, @Body(new ZodPipe(CategoryInput)) body: CategoryInput) {
    return this.cls.createCategory(ctx, body);
  }

  @Patch('categories/:id')
  @RequirePermission('inventory.item:manage')
  updateCategory(@Auth() ctx: RequestContext, @Param('id', id) catId: string, @Body(new ZodPipe(UpdateCategoryInput)) body: UpdateCategoryInput) {
    return this.cls.updateCategory(ctx, catId, body);
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @RequirePermission('inventory.item:manage')
  deleteCategory(@Auth() ctx: RequestContext, @Param('id', id) catId: string) {
    return this.cls.deleteCategory(ctx, catId);
  }
}

@Controller('v1/inventory/items')
export class ItemsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermission('inventory.item:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(ItemListQuery)) q: z.infer<typeof ItemListQuery>) {
    return this.catalog.listItems(ctx, q);
  }

  @Get(':id')
  @RequirePermission('inventory.item:read')
  get(@Auth() ctx: RequestContext, @Param('id', id) itemId: string) {
    return this.catalog.getItem(ctx, itemId);
  }

  @Post()
  @RequirePermission('inventory.item:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(ItemInput)) body: ItemInput) {
    return this.catalog.createItem(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('inventory.item:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) itemId: string, @Body(new ZodPipe(UpdateItemInput)) body: UpdateItemInput) {
    return this.catalog.updateItem(ctx, itemId, body);
  }

  /** Add sizes/colours to a product. */
  @Post(':id/variants')
  @RequirePermission('inventory.item:manage')
  variants(@Auth() ctx: RequestContext, @Param('id', id) itemId: string, @Body(new ZodPipe(VariantsInput)) body: VariantsInput) {
    return this.catalog.createVariants(ctx, itemId, body);
  }
}

@Controller('v1/inventory/recipes')
export class RecipesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermission('inventory.recipe:read')
  list(@Auth() ctx: RequestContext) {
    return this.catalog.listRecipes(ctx);
  }

  @Get(':id')
  @RequirePermission('inventory.recipe:read')
  get(@Auth() ctx: RequestContext, @Param('id', id) recipeId: string) {
    return this.catalog.getRecipe(ctx, recipeId);
  }

  /** The recipe scaled to a quantity, with stock and cost of each component. */
  @Get(':id/plan')
  @RequirePermission('inventory.recipe:read')
  plan(@Auth() ctx: RequestContext, @Param('id', id) recipeId: string, @Query(new ZodPipe(PlanQuery)) q: PlanQuery) {
    return this.catalog.plan(ctx, recipeId, q);
  }

  @Post()
  @RequirePermission('inventory.recipe:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(RecipeInput)) body: RecipeInput) {
    return this.catalog.createRecipe(ctx, body);
  }

  @Put(':id')
  @RequirePermission('inventory.recipe:manage')
  update(@Auth() ctx: RequestContext, @Param('id', id) recipeId: string, @Body(new ZodPipe(UpdateRecipeInput)) body: UpdateRecipeInput) {
    return this.catalog.updateRecipe(ctx, recipeId, body);
  }
}

@Controller('v1/inventory/documents')
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Get()
  @RequirePermission('inventory.document:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(DocListQuery)) q: DocListQuery) {
    return this.docs.list(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('inventory.document:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string) {
    return this.docs.get(ctx, ability, docId);
  }

  @Post()
  @RequirePermission('inventory.document:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(DocumentInput)) body: DocumentInput) {
    if (body.post && !canUse(ability, 'inventory.document:post')) throw new ForbiddenException('Missing permission inventory.document:post');
    return this.docs.create(ctx, ability, body);
  }

  @Put(':id')
  @RequirePermission('inventory.document:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string, @Body(new ZodPipe(UpdateDocumentInput)) body: UpdateDocumentInput) {
    if (body.post && !canUse(ability, 'inventory.document:post')) throw new ForbiddenException('Missing permission inventory.document:post');
    return this.docs.update(ctx, ability, docId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inventory.document:create')
  remove(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string) {
    return this.docs.remove(ctx, ability, docId);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('inventory.document:post')
  post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string) {
    return this.docs.post(ctx, ability, docId);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('inventory.document:cancel')
  cancel(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string, @Body(new ZodPipe(CancelDocumentInput)) body: CancelDocumentInput) {
    return this.docs.cancel(ctx, ability, docId, body);
  }

  /** Receive a transfer in transit at its destination (stock arrives; any shortage is recorded). */
  @Post(':id/receive')
  @HttpCode(200)
  @RequirePermission('inventory.document:post')
  receive(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) docId: string, @Body(new ZodPipe(ReceiveTransferInput)) body: ReceiveTransferInput) {
    return this.docs.receive(ctx, ability, docId, body);
  }
}

const SerialQuery = z.object({ serial: z.string().trim().min(1).max(80) });

@Controller('v1/inventory/stock')
export class StockController {
  constructor(private readonly stock: StockService) {}

  /** Stock checker: scan a barcode (or give an item) to see its stock and its other sizes/colours everywhere. */
  @Get('check')
  @RequirePermission('inventory.stock:read')
  check(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(StockCheckQuery)) q: StockCheckQuery) {
    return this.stock.check(ctx, ability, q);
  }

  @Get()
  @RequirePermission('inventory.report:read')
  summary(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(StockQuery)) q: StockQuery) {
    return this.stock.summary(ctx, ability, q);
  }

  @Get('ledger')
  @RequirePermission('inventory.report:read')
  ledger(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(ItemLedgerQuery)) q: ItemLedgerQuery) {
    return this.stock.ledger(ctx, ability, q);
  }

  /** Lots with stock (for picking batches), or expiring ones. Readable by anyone who enters documents. */
  @Get('lots')
  @RequirePermission('inventory.document:read')
  lots(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(LotsQuery)) q: LotsQuery) {
    return this.stock.lots(ctx, ability, q);
  }

  @Get('serial')
  @RequirePermission('inventory.report:read')
  serial(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(SerialQuery)) q: z.infer<typeof SerialQuery>) {
    return this.stock.serial(ctx, ability, q.serial);
  }

  /** Items × stores, grouped by branch and company in the UI. */
  @Get('matrix')
  @RequirePermission('inventory.report:read')
  matrix(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(StockQuery)) q: StockQuery) {
    return this.stock.matrix(ctx, ability, q);
  }

  /** Charts for the inventory home: flow in and out, value over time, value per store. */
  @Get('dashboard')
  @RequirePermission('inventory.report:read')
  dashboard(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(StockQuery)) q: StockQuery) {
    return this.stock.dashboard(ctx, ability, q);
  }

  /** Stock health: days of cover, stock that has not sold, sell-through, expiry exposure, count accuracy. */
  @Get('health')
  @RequirePermission('inventory.report:read')
  health(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(StockQuery)) q: StockQuery) {
    return this.stock.health(ctx, ability, q);
  }

  @Get('reorder')
  @RequirePermission('inventory.report:read')
  reorder(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(ReorderQuery)) q: ReorderQuery) {
    return this.stock.reorder(ctx, ability, q);
  }

  /** Per-store reorder level / quantity and shelf location. */
  @Put('stores/:id/items')
  @RequirePermission('inventory.store:manage')
  saveStoreItems(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) whId: string, @Body(new ZodPipe(StoreItemsInput)) body: StoreItemsInput) {
    return this.stock.saveStoreItems(ctx, ability, whId, body);
  }
}

@Controller('v1/inventory/requests')
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Get()
  @RequirePermission('inventory.request:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(RequestListQuery)) q: RequestListQuery) {
    return this.requests.list(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('inventory.request:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) reqId: string) {
    return this.requests.get(ctx, ability, reqId);
  }

  @Post()
  @RequirePermission('inventory.request:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(RequestInput)) body: RequestInput) {
    return this.requests.create(ctx, ability, body);
  }

  @Put(':id')
  @RequirePermission('inventory.request:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) reqId: string, @Body(new ZodPipe(RequestInput)) body: RequestInput) {
    return this.requests.update(ctx, ability, reqId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inventory.request:create')
  remove(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) reqId: string) {
    return this.requests.remove(ctx, ability, reqId);
  }

  /** The asking store: withdraw it, or close it when no more is needed. */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('inventory.request:create')
  cancel(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) reqId: string, @Body(new ZodPipe(RequestDecisionInput)) body: RequestDecisionInput) {
    return this.requests.cancel(ctx, ability, reqId, body);
  }

  /** The supplying store: refuse it, or close it when no more can be sent. */
  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('inventory.request:fulfil')
  reject(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) reqId: string, @Body(new ZodPipe(RequestDecisionInput)) body: RequestDecisionInput) {
    return this.requests.reject(ctx, ability, reqId, body);
  }
}

@Controller('v1/inventory/counts')
export class CountsController {
  constructor(private readonly counts: CountsService) {}

  @Get()
  @RequirePermission('inventory.count:read')
  list(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Query(new ZodPipe(CountListQuery)) q: CountListQuery) {
    return this.counts.list(ctx, ability, q);
  }

  @Get(':id')
  @RequirePermission('inventory.count:read')
  get(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) countId: string) {
    return this.counts.get(ctx, ability, countId);
  }

  @Post()
  @RequirePermission('inventory.count:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(CountInput)) body: CountInput) {
    if (body.post && !canUse(ability, 'inventory.count:post')) throw new ForbiddenException('Missing permission inventory.count:post');
    return this.counts.create(ctx, ability, body);
  }

  @Put(':id')
  @RequirePermission('inventory.count:create')
  update(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) countId: string, @Body(new ZodPipe(CountInput)) body: CountInput) {
    if (body.post && !canUse(ability, 'inventory.count:post')) throw new ForbiddenException('Missing permission inventory.count:post');
    return this.counts.update(ctx, ability, countId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inventory.count:create')
  remove(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) countId: string) {
    return this.counts.remove(ctx, ability, countId);
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('inventory.count:post')
  post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Param('id', id) countId: string) {
    return this.counts.post(ctx, ability, countId);
  }
}

export const INVENTORY_CONTROLLERS = [InventorySetupController, ClassificationController, ItemsController, RecipesController, DocumentsController, StockController, RequestsController, CountsController];
