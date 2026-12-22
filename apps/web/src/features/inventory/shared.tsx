import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { Decimal } from 'decimal.js';
import { Check, ChevronsUpDown, PackagePlus } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import {
  BUSINESS_PROFILES, BUSINESS_TYPE_LABELS, BUSINESS_TYPES, type BusinessType, DOC_TYPE_LABELS, type DocStatus, type DocType, ISSUE_PURPOSE_LABELS, type IssuePurpose,
} from '@erp/inventory-contracts';
import { Can, useSession } from '@/auth/session';
import { Badge, Button, Card, CardBody, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { type ActivePlace, useActivePlace } from '@/features/org/active-place';
import { cn } from '@/lib/utils';
import { type Category, type Item, type ItemUnit, type StoreScope, useInventoryStatus, useSetupInventory, type Warehouse } from './api';

/** A quantity with thousands separators and no trailing zeros, e.g. 1,250.5 */
export function qty(v: Decimal.Value | null | undefined, maxDecimals = 3): string {
  const d = new Decimal(v ?? 0).toDecimalPlaces(maxDecimals);
  const [i, f] = d.abs().toFixed().split('.');
  return `${d.isNeg() ? '-' : ''}${Number(i).toLocaleString('en-US')}${f ? `.${f}` : ''}`;
}

/** Quantity in a different unit of the same item, e.g. 6.9 kg -> 10 bottle. */
export function inUnit(baseQty: Decimal.Value, u: ItemUnit | undefined): string | null {
  if (!u || u.isBase) return null;
  return `${qty(new Decimal(baseQty).div(u.factor), 3)} ${u.code}`;
}

export const docLabel = (t: DocType, purpose?: IssuePurpose | null) =>
  t === 'issue' && purpose && purpose !== 'sale' ? `Stock out · ${ISSUE_PURPOSE_LABELS[purpose]}` : t === 'issue' ? 'Stock out · Sale' : DOC_TYPE_LABELS[t];

const STATUS: Record<DocStatus, { label: string; tone: 'neutral' | 'success' | 'danger' | 'warning' }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  in_transit: { label: 'In transit', tone: 'warning' },
  posted: { label: 'Posted', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
};
export const DocStatusBadge = ({ status }: { status: DocStatus }) => <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>;

/** Searchable item picker: code, name or barcode. */
export function ItemPicker({ items, value, onChange, placeholder = 'Choose item…', id, invalid, className, allowMadeOnSale = false }: {
  items: Item[]; value: string | undefined; onChange: (item: Item) => void; placeholder?: string; id?: string; invalid?: boolean; className?: string;
  /** Show dishes / pegs made when sold (only stock out can use them). */
  allowMadeOnSale?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => items.filter((i) => i.isActive && !i.hasVariants && (i.stockMode === 'stocked' || (allowMadeOnSale && i.stockMode === 'made_on_sale'))), [items, allowMadeOnSale]);
  const selected = items.find((i) => i.id === value);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button id={id} type="button" aria-invalid={invalid}
          className={cn('flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm aria-[invalid=true]:border-destructive', className)}>
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected ? <><span className="text-muted-foreground">{selected.code}</span> {selected.name}</> : placeholder}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-[min(28rem,calc(100vw-2rem))] rounded-md border bg-card shadow-lg">
          <Command>
            <Command.Input autoFocus placeholder="Search by code, name or barcode…" className="h-10 w-full border-b bg-transparent px-3 text-sm outline-none" />
            <Command.List className="max-h-72 overflow-y-auto p-1">
              <Command.Empty className="p-4 text-center text-sm text-muted-foreground">No matching item</Command.Empty>
              {options.map((i) => (
                <Command.Item key={i.id} value={`${i.code} ${i.name} ${i.barcode ?? ''} ${i.category ?? ''} ${i.genericName ?? ''}`} onSelect={() => { onChange(i); setOpen(false); }}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm data-[selected=true]:bg-muted">
                  <Check className={cn('size-4 shrink-0', i.id === value ? 'opacity-100' : 'opacity-0')} />
                  <span className="w-20 shrink-0 truncate text-muted-foreground">{i.code}</span>
                  <span className="min-w-0 flex-1 truncate">{i.name}</span>
                  <span className="shrink-0 text-xs tabular text-muted-foreground">{i.stockMode === 'made_on_sale' ? 'made when sold' : `${qty(i.onHand)} ${i.baseUnitCode}`}</span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Renders children once inventory is set up; otherwise a one-click setup. */
export function WithInventory({ children }: { children: ReactNode }) {
  const q = useInventoryStatus();
  const setup = useSetupInventory();
  const [name, setName] = useState('Main Store');
  const [company, setCompany] = useState('');
  const [business, setBusiness] = useState<BusinessType>('trading');
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  if (q.data.setUp) return <>{children}</>;
  return (
    <>
      <PageHeader title="Set up inventory" description="We add standard units (kg, g, litre, ml, pieces, dozen, bottle, box…) and your first store. You can add more of both later." />
      <Can permission="inventory.setup:manage" fallback={<Card><EmptyState icon={<PackagePlus />} title="Inventory is not set up yet" description="Ask an administrator or inventory manager to set it up." /></Card>}>
        <Card className="max-w-xl">
          <CardBody>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setup.mutate({ warehouseName: name.trim() || 'Main Store', companyName: company.trim() || undefined, businessType: business }); }}>
              <Field label="Type of business" hint={BUSINESS_PROFILES[business].hint}>
                <Select value={business} onValueChange={(v) => setBusiness(v as BusinessType)} options={BUSINESS_TYPES.map((b) => ({ value: b, label: BUSINESS_TYPE_LABELS[b] }))} />
              </Field>
              {q.data.warehouses === 0 && <Field label="Company name" hint="Your first store goes under this company's Head office. Add branches, showrooms and warehouses under Administration › Organization."><Input value={company} onChange={(e) => setCompany(e.target.value)} maxLength={150} placeholder="e.g. Padma Traders Ltd" /></Field>}
              <Field label="Name of your first store or warehouse" hint="For example Main Store, Godown or Kitchen."><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
              <Button type="submit" loading={setup.isPending}>Set up inventory</Button>
            </form>
          </CardBody>
        </Card>
      </Can>
    </>
  );
}

/** Client copy of the server's conversion rules, for a live preview while editing an item. */
export function previewFactors(baseUnitId: string, conversions: { unitId: string; qty: string; perUnitId: string }[], units: { id: string; category: string; ratio: string | null }[]) {
  const byId = new Map(units.map((u) => [u.id, u]));
  const f = new Map<string, Decimal>();
  const fill = (anchorId: string, af: Decimal) => {
    const a = byId.get(anchorId);
    if (!a || a.category === 'pack' || !a.ratio) return;
    for (const u of units) if (u.category === a.category && u.ratio && !f.has(u.id)) f.set(u.id, af.times(u.ratio).div(a.ratio));
  };
  if (!byId.has(baseUnitId)) return { factors: f, problems: [] as (string | null)[] };
  f.set(baseUnitId, new Decimal(1));
  fill(baseUnitId, new Decimal(1));
  const problems = conversions.map((c) => {
    if (!c.unitId || !c.perUnitId) return null;
    const per = f.get(c.perUnitId);
    if (!per) return 'pick a unit that already converts';
    let q: Decimal;
    try { q = new Decimal(c.qty); } catch { return 'enter a number'; }
    if (q.lte(0)) return 'must be more than zero';
    const v = per.times(q);
    const known = f.get(c.unitId);
    if (known && !known.minus(v).abs().lte(known.times('1e-9'))) return 'this unit already converts';
    f.set(c.unitId, v);
    if (byId.get(c.unitId)?.category !== byId.get(baseUnitId)?.category) fill(c.unitId, v);
    return null;
  });
  return { factors: f, problems };
}

/* ---------- stores in the organization ---------- */

/** Store options for a picker: name, with the branch (and company, if there are several) as the hint. */
export function storeOptions(stores: Warehouse[]) {
  const companies = new Set(stores.map((s) => s.companyId)).size;
  return [...stores]
    .sort((a, b) => (a.companyName ?? '').localeCompare(b.companyName ?? '') || (a.branchName ?? '').localeCompare(b.branchName ?? '') || a.name.localeCompare(b.name))
    .map((s) => ({ value: s.id, label: s.name, hint: [companies > 1 ? s.companyName : null, s.branchName].filter(Boolean).join(' › ') || undefined }));
}

/** A filter value: a store id, `b:<branch id>` or `c:<company id>`. */
export function storeScope(v: string | undefined): StoreScope {
  if (!v) return {};
  if (v.startsWith('b:')) return { branchId: v.slice(2) };
  if (v.startsWith('c:')) return { companyId: v.slice(2) };
  return { warehouseId: v };
}

/** Stores inside the active place. A location that holds no stock (an office) stands for its branch. */
export function storesIn(stores: Warehouse[], active: ActivePlace | null): Warehouse[] {
  if (!active) return stores;
  if (active.type === 'company') return stores.filter((s) => s.companyId === active.id);
  if (active.type === 'location' && stores.some((s) => s.id === active.id)) return stores.filter((s) => s.id === active.id);
  return stores.filter((s) => s.branchId === (active.branchId ?? active.id));
}

/** The store filter value for the active place, or undefined when it covers every store listed. */
export function useActiveStoreValue(stores: Warehouse[] | undefined): string | undefined {
  const { active } = useActivePlace();
  const list = stores ?? [];
  if (!active || !list.length) return undefined;
  if (active.type === 'location' && list.some((s) => s.id === active.id)) return active.id;
  if (active.type === 'company') return new Set(list.map((s) => s.companyId)).size > 1 ? `c:${active.id}` : undefined;
  return new Set(list.map((s) => s.branchId)).size > 1 ? `b:${active.branchId ?? active.id}` : undefined;
}

const ALL_STORES = 'all';
/**
 * A page's store filter that starts at the active place. `raw` is what the page holds (state or URL);
 * nothing there means "follow the active place", and picking "All stores" is remembered as `all`.
 */
export function useScopedStore(raw: string | null | undefined, stores: Warehouse[] | undefined, write: (v: string | undefined) => void) {
  const fallback = useActiveStoreValue(stores);
  const value = raw === ALL_STORES ? undefined : raw || fallback;
  const onChange = (v: string | undefined) => write(v ?? (fallback ? ALL_STORES : undefined));
  return [value, onChange] as const;
}

/** Stores the user may use for `permission` (a role given for one branch or counter reaches only those stores). */
export function useStoresFor(stores: Warehouse[] | undefined, permission = 'inventory.document:create'): Warehouse[] {
  const { canOnDoc } = useSession();
  return useMemo(
    () => (stores ?? []).filter((s) => canOnDoc(permission, { company_id: s.companyId, branch_id: s.branchId, location_id: s.id })),
    [stores, canOnDoc, permission],
  );
}

/**
 * The store new entries start in: the default store of the active place, else the organization's default,
 * among the stores the user may use.
 */
export function useDefaultStoreId(stores: Warehouse[] | undefined, permission = 'inventory.document:create'): string {
  const { active } = useActivePlace();
  const usable = useStoresFor(stores, permission);
  const all = (stores ?? []).filter((s) => s.isActive);
  const mine = usable.filter((s) => s.isActive);
  const list = mine.length ? mine : all;
  const pool = storesIn(list, active);
  const from = pool.length ? pool : list;
  return (from.find((s) => s.isDefault) ?? from[0])?.id ?? '';
}

/** One filter for "all stores / a company / a branch / one store". Hidden when there is only one store. */
export function StoreFilter({ stores, value, onChange, className = 'w-full sm:w-52' }: { stores: Warehouse[] | undefined; value: string | undefined; onChange: (v: string | undefined) => void; className?: string }) {
  const options = useMemo(() => {
    const list = stores ?? [];
    const companies = [...new Map(list.filter((s) => s.companyId).map((s) => [s.companyId!, s.companyName ?? ''])).entries()];
    const branches = [...new Map(list.filter((s) => s.branchId).map((s) => [s.branchId!, { name: s.branchName ?? '', company: s.companyName ?? '', n: list.filter((x) => x.branchId === s.branchId).length }])).entries()];
    return [
      { value: '_', label: 'All stores' },
      ...(companies.length > 1 ? companies.map(([id, name]) => ({ value: `c:${id}`, label: `All of ${name}`, hint: 'Company' })) : []),
      ...(branches.length > 1 ? branches.map(([id, b]) => ({ value: `b:${id}`, label: `All of ${b.name}`, hint: companies.length > 1 ? `Branch of ${b.company}` : 'Branch' })) : []),
      ...storeOptions(list),
    ];
  }, [stores]);
  if ((stores?.length ?? 0) < 2) return null;
  return <Select value={value ?? '_'} onValueChange={(v) => onChange(v === '_' ? undefined : v)} className={className} options={options} aria-label="Store, branch or company" />;
}

/* ------------------------------ categories ------------------------------ */

/** Depth-first: each category followed by the ones under it, siblings by order then name. */
export function treeOrder<T extends { id: string; parentId: string | null; sort: number; name: string }>(cats: T[]): T[] {
  const kids = new Map<string | null, T[]>();
  for (const c of cats) kids.set(c.parentId, [...(kids.get(c.parentId) ?? []), c]);
  for (const list of kids.values()) list.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const out: T[] = [];
  const known = new Set(cats.map((c) => c.id));
  const walk = (p: string | null, guard: number) => { if (guard > 20) return; for (const c of kids.get(p) ?? []) { out.push(c); walk(c.id, guard + 1); } };
  walk(null, 0);
  // orphans (parent not visible) still show, at the top level
  for (const c of cats) if (c.parentId && !known.has(c.parentId) && !out.includes(c)) { out.push(c); walk(c.id, 1); }
  return out;
}

/** Options for a category select, indented by depth. */
export function categoryOptions(cats: Category[]) {
  return treeOrder(cats).map((c) => ({ value: c.id, label: `${'\u2003'.repeat(c.depth)}${c.icon ? `${c.icon} ` : ''}${c.name}`, hint: c.depth > 0 ? c.path : undefined }));
}

export function CategoryDot({ color, icon }: { color: string | null; icon?: string | null }) {
  if (icon) return <span className="inline-flex size-5 shrink-0 items-center justify-center rounded text-sm" style={{ background: color ? `${color}22` : undefined }}>{icon}</span>;
  return <span className="inline-block size-3 shrink-0 rounded-full border" style={{ background: color ?? 'transparent' }} />;
}
