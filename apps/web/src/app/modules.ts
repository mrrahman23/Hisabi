import { accountingModule } from '@/features/accounting/module';
import { dashboardModule } from '@/features/dashboard/module';
import { iamModule } from '@/features/iam/module';
import { inventoryModule } from '@/features/inventory/module';
import { orgModule } from '@/features/org/module';
import { partiesModule } from '@/features/parties/module';
import { purchaseModule } from '@/features/purchase/module';
import { salesModule } from '@/features/sales/module';
import type { AppModule } from './types';

/** Order here = order in the sidebar. Add new feature modules to this list. */
export const modules: AppModule[] = [dashboardModule, salesModule, accountingModule, purchaseModule, inventoryModule, partiesModule, iamModule, orgModule];
