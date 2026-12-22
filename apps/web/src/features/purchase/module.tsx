import { FileMinus2, FileText, Landmark, ShoppingCart } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const OrdersPage = lazyPage(() => import('./OrdersPages'), 'OrdersPage');
const OrderEditorPage = lazyPage(() => import('./OrdersPages'), 'OrderEditorPage');
const OrderDetailPage = lazyPage(() => import('./OrdersPages'), 'OrderDetailPage');
const BillsPage = lazyPage(() => import('./BillsPages'), 'BillsPage');
const DebitNotesPage = lazyPage(() => import('./BillsPages'), 'DebitNotesPage');
const BillEditorPage = lazyPage(() => import('./BillsPages'), 'BillEditorPage');
const DebitNoteEditorPage = lazyPage(() => import('./BillsPages'), 'DebitNoteEditorPage');
const BillDetailPage = lazyPage(() => import('./BillsPages'), 'BillDetailPage');
const WithholdingPage = lazyPage(() => import('./WithholdingPage'), 'WithholdingPage');

/** Buying: orders to suppliers, receiving against them, supplier bills, debit notes and VDS/TDS. */
export const purchaseModule: AppModule = {
  id: 'purchase',
  nav: [
    {
      id: 'purchase',
      label: 'Purchase',
      items: [
        { to: '/purchase/orders', label: 'Purchase orders', icon: ShoppingCart, permission: 'purchase.order:read' },
        { to: '/purchase/bills', label: 'Supplier bills', icon: FileText, permission: 'purchase.bill:read' },
        { to: '/purchase/debit-notes', label: 'Debit notes', icon: FileMinus2, permission: 'purchase.bill:read' },
        { to: '/purchase/withholding', label: 'VDS & TDS withheld', icon: Landmark, permission: 'purchase.bill:read' },
      ],
    },
  ],
  commands: [
    { id: 'purchase.new-order', group: 'Actions', label: 'New purchase order', to: '/purchase/orders/new', permission: 'purchase.order:create', keywords: ['po', 'buy', 'supplier', 'order'] },
    { id: 'purchase.to-receive', group: 'Pages', label: 'Orders still to receive', to: '/purchase/orders?status=to_receive', permission: 'purchase.order:read', keywords: ['grn', 'receive', 'goods received', 'pending'] },
    { id: 'purchase.new-bill', group: 'Actions', label: 'Enter supplier bill', to: '/purchase/bills/new', permission: 'purchase.bill:create', keywords: ['invoice', 'payable', 'landed cost', 'freight', 'duty', 'c&f'] },
    { id: 'purchase.new-dn', group: 'Actions', label: 'New debit note (return to supplier)', to: '/purchase/debit-notes/new', permission: 'purchase.bill:create', keywords: ['return', 'allowance', 'purchase return'] },
    { id: 'purchase.withholding', group: 'Pages', label: 'VDS & TDS withheld', to: '/purchase/withholding', permission: 'purchase.bill:read', keywords: ['vds', 'tds', 'mushak 6.6', 'certificate', 'challan', 'withholding', 'source tax'] },
  ],
  routes: [
    {
      path: 'purchase',
      handle: { crumb: 'Purchase' },
      children: [
        {
          path: 'orders',
          handle: { crumb: 'Orders' },
          children: [
            { index: true, element: <Guard permission="purchase.order:read"><OrdersPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="purchase.order:create"><OrderEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Order' }, element: <Guard permission="purchase.order:read"><OrderDetailPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="purchase.order:create"><OrderEditorPage /></Guard> },
          ],
        },
        {
          path: 'bills',
          handle: { crumb: 'Bills' },
          children: [
            { index: true, element: <Guard permission="purchase.bill:read"><BillsPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="purchase.bill:create"><BillEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Bill' }, element: <Guard permission="purchase.bill:read"><BillDetailPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="purchase.bill:create"><BillEditorPage /></Guard> },
          ],
        },
        {
          path: 'debit-notes',
          handle: { crumb: 'Debit notes' },
          children: [
            { index: true, element: <Guard permission="purchase.bill:read"><DebitNotesPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="purchase.bill:create"><DebitNoteEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Debit note' }, element: <Guard permission="purchase.bill:read"><BillDetailPage /></Guard> },
            { path: ':id/edit', handle: { crumb: 'Edit' }, element: <Guard permission="purchase.bill:create"><DebitNoteEditorPage /></Guard> },
          ],
        },
        { path: 'withholding', handle: { crumb: 'VDS & TDS' }, element: <Guard permission="purchase.bill:read"><WithholdingPage /></Guard> },
      ],
    },
  ],
};
