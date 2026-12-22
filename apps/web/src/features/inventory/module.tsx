import { ArrowDownToLine, ArrowUpFromLine, Boxes, CalendarClock, ChefHat, ClipboardCheck, ClipboardList, Factory, FileText, FolderTree, HeartPulse, LayoutGrid, Package, PackageSearch, Ruler, ScanLine, TrendingDown } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const InventoryHomePage = lazyPage(() => import('./home/InventoryHomePage'), 'InventoryHomePage');
const ItemsPage = lazyPage(() => import('./items/ItemsPage'), 'ItemsPage');
const StockHealthPage = lazyPage(() => import('./reports/HealthPage'), 'StockHealthPage');
const ItemDetailPage = lazyPage(() => import('./items/ItemDetailPage'), 'ItemDetailPage');
const CategoriesPage = lazyPage(() => import('./setup/CategoriesPage'), 'CategoriesPage');
const UnitsStoresPage = lazyPage(() => import('./setup/UnitsStoresPage'), 'UnitsStoresPage');
const RecipesPage = lazyPage(() => import('./recipes/RecipesPage'), 'RecipesPage');
const DocumentsPage = lazyPage(() => import('./documents/DocumentsPage'), 'DocumentsPage');
const DocumentEditorPage = lazyPage(() => import('./documents/DocumentEditorPage'), 'DocumentEditorPage');
const DocumentDetailPage = lazyPage(() => import('./documents/DocumentDetailPage'), 'DocumentDetailPage');
const ItemLedgerPage = lazyPage(() => import('./reports/ReportsPages'), 'ItemLedgerPage');
const BatchesPage = lazyPage(() => import('./reports/ReportsPages'), 'BatchesPage');
const SerialPage = lazyPage(() => import('./reports/ReportsPages'), 'SerialPage');
const MatrixPage = lazyPage(() => import('./reports/MatrixPage'), 'MatrixPage');
const RequestsPage = lazyPage(() => import('./requests/RequestsPage'), 'RequestsPage');
const RequestEditorPage = lazyPage(() => import('./requests/RequestEditorPage'), 'RequestEditorPage');
const RequestDetailPage = lazyPage(() => import('./requests/RequestDetailPage'), 'RequestDetailPage');
const CountsPage = lazyPage(() => import('./counts/CountsPage'), 'CountsPage');
const CountSheetPage = lazyPage(() => import('./counts/CountSheetPage'), 'CountSheetPage');
const StockCheckPage = lazyPage(() => import('./reports/StockCheckPage'), 'StockCheckPage');
const ReorderPage = lazyPage(() => import('./setup/ReorderPage'), 'ReorderPage');

export const inventoryModule: AppModule = {
  id: 'inventory',
  nav: [
    {
      id: 'inventory',
      label: 'Inventory',
      items: [
        { to: '/inventory', label: 'Stock', icon: Boxes, permission: 'inventory.report:read', end: true },
        { to: '/inventory/check', label: 'Stock checker', icon: PackageSearch, permission: 'inventory.stock:read' },
        { to: '/inventory/new/receipt', label: 'Stock in', icon: ArrowDownToLine, permission: 'inventory.document:create' },
        { to: '/inventory/new/issue', label: 'Stock out', icon: ArrowUpFromLine, permission: 'inventory.document:create' },
        { to: '/inventory/new/production', label: 'Production', icon: Factory, permission: 'inventory.document:create' },
        { to: '/inventory/documents', label: 'Documents', icon: FileText, permission: 'inventory.document:read' },
        { to: '/inventory/requests', label: 'Stock requests', icon: ClipboardList, permission: 'inventory.request:read' },
        { to: '/inventory/counts', label: 'Stock counts', icon: ClipboardCheck, permission: 'inventory.count:read' },
        { to: '/inventory/reorder', label: 'Reorder', icon: TrendingDown, permission: 'inventory.report:read' },
        { to: '/inventory/reports/health', label: 'Stock health', icon: HeartPulse, permission: 'inventory.report:read' },
        { to: '/inventory/items', label: 'Items', icon: Package, permission: 'inventory.item:read' },
        { to: '/inventory/categories', label: 'Categories', icon: FolderTree, permission: 'inventory.item:read' },
        { to: '/inventory/recipes', label: 'Recipes', icon: ChefHat, permission: 'inventory.recipe:read' },
        { to: '/inventory/reports/batches', label: 'Batches & expiry', icon: CalendarClock, permission: 'inventory.document:read' },
        { to: '/inventory/reports/serial', label: 'Serial lookup', icon: ScanLine, permission: 'inventory.report:read' },
        { to: '/inventory/reports/locations', label: 'Stock by location', icon: LayoutGrid, permission: 'inventory.report:read' },
        { to: '/inventory/setup', label: 'Units & stores', icon: Ruler, permission: 'inventory.item:read' },
      ],
    },
  ],
  commands: [
    { id: 'inv.in', group: 'Actions', label: 'Stock in (goods received)', to: '/inventory/new/receipt', permission: 'inventory.document:create', keywords: ['grn', 'purchase', 'receive'] },
    { id: 'inv.out', group: 'Actions', label: 'Stock out (sale, use, damage)', to: '/inventory/new/issue', permission: 'inventory.document:create', keywords: ['issue', 'sale', 'delivery', 'gin'] },
    { id: 'inv.trf', group: 'Actions', label: 'Transfer stock between stores', to: '/inventory/new/transfer', permission: 'inventory.document:create', keywords: ['move'] },
    { id: 'inv.prd', group: 'Actions', label: 'Production from a recipe', to: '/inventory/new/production', permission: 'inventory.document:create', keywords: ['manufacture', 'bom', 'make'] },
    { id: 'inv.adj', group: 'Actions', label: 'Stock adjustment', to: '/inventory/new/adjustment', permission: 'inventory.document:create', keywords: ['count', 'stock take'] },
    { id: 'inv.req', group: 'Actions', label: 'Request stock from another store', to: '/inventory/requests/new', permission: 'inventory.request:create', keywords: ['requisition', 'indent', 'kitchen', 'branch'] },
    { id: 'inv.cnt', group: 'Actions', label: 'Count stock (stock take, daily register)', to: '/inventory/counts/new', permission: 'inventory.count:create', keywords: ['stock take', 'physical', 'register', 'closing'] },
    { id: 'inv.health', group: 'Reports', label: 'Stock health (days of cover, not selling, expiry)', to: '/inventory/reports/health', permission: 'inventory.report:read', keywords: ['cover', 'dead stock', 'slow', 'sell-through', 'turns', 'expiry'] },
    { id: 'inv.matrix', group: 'Reports', label: 'Stock by location (company, branch, store)', to: '/inventory/reports/locations', permission: 'inventory.report:read', keywords: ['branch', 'warehouse', 'showroom'] },
    { id: 'inv.ob', group: 'Actions', label: 'Opening stock', to: '/inventory/new/opening', permission: 'inventory.document:create' },
    { id: 'inv.check', group: 'Pages', label: 'Stock checker (scan an item)', to: '/inventory/check', permission: 'inventory.stock:read', keywords: ['barcode', 'scan', 'size', 'colour', 'variant', 'availability'] },
    { id: 'inv.items', group: 'Pages', label: 'Items', to: '/inventory/items', permission: 'inventory.item:read', keywords: ['products', 'units', 'conversion'] },
    { id: 'inv.cats', group: 'Pages', label: 'Categories & account groups', to: '/inventory/categories', permission: 'inventory.item:read', keywords: ['category', 'group', 'accounts', 'tree'] },
    { id: 'inv.card', group: 'Reports', label: 'Stock card (item ledger)', to: '/inventory/reports/ledger', permission: 'inventory.report:read' },
    { id: 'inv.exp', group: 'Reports', label: 'Expiring batches', to: '/inventory/reports/batches?days=30', permission: 'inventory.document:read', keywords: ['expiry', 'lot'] },
    { id: 'inv.serial', group: 'Reports', label: 'Serial number lookup', to: '/inventory/reports/serial', permission: 'inventory.report:read', keywords: ['imei'] },
  ],
  routes: [
    {
      path: 'inventory',
      handle: { crumb: 'Inventory' },
      children: [
        { index: true, element: <Guard permission="inventory.report:read"><InventoryHomePage /></Guard> },
        { path: 'items', handle: { crumb: 'Items' }, element: <Guard permission="inventory.item:read"><ItemsPage /></Guard> },
        { path: 'items/:id', handle: { crumb: 'Item' }, element: <Guard permission="inventory.item:read"><ItemDetailPage /></Guard> },
        { path: 'categories', handle: { crumb: 'Categories' }, element: <Guard permission="inventory.item:read"><CategoriesPage /></Guard> },
        { path: 'setup', handle: { crumb: 'Units & stores' }, element: <Guard permission="inventory.item:read"><UnitsStoresPage /></Guard> },
        { path: 'recipes', handle: { crumb: 'Recipes' }, element: <Guard permission="inventory.recipe:read"><RecipesPage /></Guard> },
        { path: 'new/:type', handle: { crumb: 'New' }, element: <Guard permission="inventory.document:create"><DocumentEditorPage /></Guard> },
        {
          path: 'documents',
          handle: { crumb: 'Documents' },
          children: [
            { index: true, element: <Guard permission="inventory.document:read"><DocumentsPage /></Guard> },
            { path: ':id', handle: { crumb: 'Document' }, element: <Guard permission="inventory.document:read"><DocumentDetailPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="inventory.document:create"><DocumentEditorPage /></Guard> },
          ],
        },
        { path: 'reports/ledger', handle: { crumb: 'Stock card' }, element: <Guard permission="inventory.report:read"><ItemLedgerPage /></Guard> },
        { path: 'reports/batches', handle: { crumb: 'Batches & expiry' }, element: <Guard permission="inventory.document:read"><BatchesPage /></Guard> },
        { path: 'reports/serial', handle: { crumb: 'Serial lookup' }, element: <Guard permission="inventory.report:read"><SerialPage /></Guard> },
        { path: 'reports/health', handle: { crumb: 'Stock health' }, element: <Guard permission="inventory.report:read"><StockHealthPage /></Guard> },
        { path: 'reports/locations', handle: { crumb: 'Stock by location' }, element: <Guard permission="inventory.report:read"><MatrixPage /></Guard> },
        { path: 'check', handle: { crumb: 'Stock checker' }, element: <Guard permission="inventory.stock:read"><StockCheckPage /></Guard> },
        { path: 'reorder', handle: { crumb: 'Reorder' }, element: <Guard permission="inventory.report:read"><ReorderPage /></Guard> },
        {
          path: 'requests',
          handle: { crumb: 'Stock requests' },
          children: [
            { index: true, element: <Guard permission="inventory.request:read"><RequestsPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="inventory.request:create"><RequestEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Request' }, element: <Guard permission="inventory.request:read"><RequestDetailPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="inventory.request:create"><RequestEditorPage /></Guard> },
          ],
        },
        {
          path: 'counts',
          handle: { crumb: 'Stock counts' },
          children: [
            { index: true, element: <Guard permission="inventory.count:read"><CountsPage /></Guard> },
            { path: 'new', handle: { crumb: 'New count' }, element: <Guard permission="inventory.count:create"><CountSheetPage /></Guard> },
            { path: ':id', handle: { crumb: 'Count' }, element: <Guard permission="inventory.count:read"><CountSheetPage /></Guard> },
          ],
        },
      ],
    },
  ],
};
