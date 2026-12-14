import { accountingModule } from '@/features/accounting/module';
import { dashboardModule } from '@/features/dashboard/module';
import { iamModule } from '@/features/iam/module';
import type { AppModule } from './types';

/** Order here = order in the sidebar. Add new feature modules to this list. */
export const modules: AppModule[] = [dashboardModule, accountingModule, iamModule];
