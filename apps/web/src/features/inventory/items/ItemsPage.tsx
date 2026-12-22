import { Layers, Package, Plus, ScanLine, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { STOCK_MODE_LABELS, type StockMode, TRACKING_LABELS, type Tracking, UNIT_CATEGORY_LABELS } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, Checkbox, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Switch,
} from '@/components/ui';
import { useTaxCodes } from '@/features/accounting/api';
import { formatMoney } from '@/lib/money';
import { type AccountGroup, type Category, type Item, type Unit, useAccountGroups, useCategories, useCreateItem, useInvSettings, useItems, useUnits, useUpdateItem } from '../api';
import { VariantsDialog } from './VariantsDialog';
import { categoryOptions, CategoryDot, previewFactors, qty, WithInventory } from '../shared';

export function ItemsPage() {
  return <WithInventory><Items /></WithInventory>;
}

function Items() {
  const [search, setSearch] = useState('');
  const [inactive, setInactive] = useState(false);
  const [categoryId, setCategoryId] = useState<string | undefined>();
  const [groupId, setGroupId] = useState<string | undefined>();
  const q = useItems({ search: search || undefined, includeInactive: inactive, categoryId, accountGroupId: groupId });
  const units = useUnits();
  const cats = useCategories();
  const groups = useAccountGroups();
  const catById = new Map((cats.data ?? []).map((c) => [c.id, c]));
  const canManage = useCan('inventory.item:manage');
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const [variantsOf, setVariantsOf] = useState<Item | null>(null);
  return (
    <>
      <PageHeader
        title="Items"
        description="Everything you stock, make or sell. Each item keeps its stock in one unit and can be counted in others."
        actions={<>
          <Button variant="outline" asChild><Link to="/inventory/check"><ScanLine /> Stock checker</Link></Button>
          {canManage && <Button onClick={() => setEditing('new')}><Plus /> New item</Button>}
        </>}
      />
      <Card>
        <DataToolbar search={search} onSearch={setSearch} placeholder="Search code, name or barcode…">
          {(cats.data?.length ?? 0) > 0 && (
            <Select value={categoryId ?? '_'} onValueChange={(v) => setCategoryId(v === '_' ? undefined : v)} className="w-full sm:w-52" aria-label="Category"
              options={[{ value: '_', label: 'All categories' }, ...categoryOptions(cats.data!.filter((c) => c.isActive))]} />
          )}
          {(groups.data?.length ?? 0) > 0 && (
            <Select value={groupId ?? '_'} onValueChange={(v) => setGroupId(v === '_' ? undefined : v)} className="w-full sm:w-48" aria-label="Account group"
              options={[{ value: '_', label: 'All account groups' }, { value: 'none', label: 'No account group' }, ...groups.data!.map((g) => ({ value: g.id, label: g.name }))]} />
          )}
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={inactive} onCheckedChange={(v) => setInactive(v === true)} /> Show inactive</label>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/inventory/items/${r.id}`)}
            empty={<EmptyState icon={<Package />} title={search ? 'No matching items' : 'No items yet'} description={canManage && !search ? 'Add your first item: raw material, finished good or anything you sell.' : undefined} action={canManage && !search ? <Button onClick={() => setEditing('new')}><Plus /> New item</Button> : undefined} />}
            columns={[
              { key: 'name', header: 'Item', cell: (r) => (
                <div className="min-w-0">
                  <div className={r.parentId ? 'pl-4 font-medium' : 'font-medium'}>
                    {r.parentId ? <><span className="text-muted-foreground">↳ </span>{r.variantLabel}</> : r.name}{' '}
                    {r.hasVariants && <Badge tone="primary"><Layers className="size-3" /> {r.variantCount} variant{r.variantCount === 1 ? '' : 's'}</Badge>}{' '}
                    {r.stockMode !== 'stocked' && !r.parentId && <Badge tone="primary">{STOCK_MODE_LABELS[r.stockMode]}</Badge>} {!r.isActive && <Badge tone="outline">Inactive</Badge>}
                  </div>
                  <div className={r.parentId ? 'pl-4 text-xs text-muted-foreground' : 'text-xs text-muted-foreground'}>{r.code}{r.genericName && !r.parentId ? ` · ${r.genericName}` : ''}{r.barcode ? ` · ${r.barcode}` : ''}{r.extraBarcodes.length ? ` +${r.extraBarcodes.length}` : ''}</div>
                </div>
              ) },
              { key: 'category', header: 'Category', hideOnMobile: true, cell: (r) => {
                const c = r.categoryId ? catById.get(r.categoryId) : undefined;
                return (
                  <div className="min-w-0">
                    {c ? <div className="flex items-center gap-1.5 text-sm"><CategoryDot color={c.effective.color} icon={c.icon} /><span className="truncate" title={r.category ?? undefined}>{c.name}</span></div> : <span className="text-muted-foreground">—</span>}
                    {r.accountGroupName && <div className="text-xs text-muted-foreground">{r.accountGroupName}</div>}
                  </div>
                );
              } },
              { key: 'unit', header: 'Stock unit', cell: (r) => r.baseUnitCode },
              { key: 'units', header: 'Also counted in', hideOnMobile: true, cell: (r) => {
                const alt = r.units.filter((u) => !u.isBase && r.conversions.some((c) => c.unitId === u.unitId));
                return alt.length ? <span className="text-sm">{alt.map((u) => `1 ${u.code} = ${qty(u.factor, 6)} ${r.baseUnitCode}`).join(' · ')}</span> : <span className="text-muted-foreground">—</span>;
              } },
              { key: 'track', header: 'Tracking', cell: (r) => (
                <div className="flex flex-wrap gap-1">
                  {r.tracking !== 'none' && <Badge tone="outline">{r.tracking === 'batch' ? 'Batch' : 'Serial'}</Badge>}
                  {r.hasExpiry && <Badge tone="warning">Expiry{r.shelfLifeDays ? ` · ${r.shelfLifeDays}d` : ''}</Badge>}
                  {r.tracking === 'none' && !r.hasExpiry && <span className="text-muted-foreground">—</span>}
                </div>
              ) },
              { key: 'price', header: 'Price', numeric: true, hideOnMobile: true, cell: (r) => (r.salePrice ? <span className="tabular">{formatMoney(r.salePrice, { grouping: 'lakh' })}</span> : <span className="text-muted-foreground">—</span>) },
              { key: 'stock', header: 'In stock', numeric: true, cell: (r) => (r.stockMode === 'stocked' ? <span className="tabular">{qty(r.onHand)} {r.baseUnitCode}</span> : <span className="text-muted-foreground">—</span>) },
            ]}
          />
        )}
      </Card>
      {editing && units.data && <ItemDialog item={editing === 'new' ? null : editing} units={units.data} cats={cats.data ?? []} groups={groups.data ?? []} onClose={() => setEditing(null)}
        onVariants={(p) => { setEditing(null); setVariantsOf(p); }} />}
      {variantsOf && <VariantsDialog product={variantsOf} onClose={() => setVariantsOf(null)} />}
    </>
  );
}

interface ConvRow { key: number; unitId: string; qty: string; perUnitId: string }
interface CodeRow { key: number; barcode: string; unitId: string; qty: string }
interface OptRow { key: number; name: string; values: string }
let keySeq = 1;

export function ItemDialog({ item, units, cats, groups, onClose, onVariants }: {
  item: Item | null; units: Unit[]; cats: Category[]; groups: AccountGroup[]; onClose: () => void;
  /** After saving a product with options: go on to its sizes/colours. */
  onVariants: (product: Item) => void;
}) {
  const create = useCreateItem();
  const update = useUpdateItem();
  const active = units.filter((u) => u.isActive);
  const byCode = (c: string) => units.find((u) => u.code === c)?.id ?? '';
  const defaults = useInvSettings().data?.itemDefaults;
  const [code, setCode] = useState(item?.code ?? '');
  const [name, setName] = useState(item?.name ?? '');
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? '');
  const [groupId, setGroupId] = useState(item?.accountGroupId ?? '');
  const [groupTouched, setGroupTouched] = useState(!!item);
  const [barcode, setBarcode] = useState(item?.barcode ?? '');
  const [baseUnitId, setBaseUnitId] = useState(item?.baseUnitId ?? byCode('pcs'));
  const [stockMode, setStockMode] = useState<StockMode>(item?.stockMode ?? 'stocked');
  const [genericName, setGenericName] = useState(item?.genericName ?? '');
  const [tracking, setTracking] = useState<Tracking>(item?.tracking ?? defaults?.tracking ?? 'none');
  const [hasExpiry, setHasExpiry] = useState(item?.hasExpiry ?? defaults?.hasExpiry ?? false);
  const stocked = stockMode === 'stocked';
  const [shelfLife, setShelfLife] = useState(item?.shelfLifeDays ? String(item.shelfLifeDays) : '');
  const [reorder, setReorder] = useState(item?.reorderLevel ? qty(item.reorderLevel, 6).replace(/,/g, '') : '');
  const [weight, setWeight] = useState(item?.weight ? qty(item.weight, 6).replace(/,/g, '') : '');
  const [purchaseUnitId, setPurchaseUnitId] = useState(item?.purchaseUnitId ?? '');
  const [salesUnitId, setSalesUnitId] = useState(item?.salesUnitId ?? '');
  const [isActive, setIsActive] = useState(item?.isActive ?? true);
  const [convs, setConvs] = useState<ConvRow[]>(() => (item?.conversions ?? []).map((c) => ({ key: keySeq++, ...c })));
  const [price, setPrice] = useState(item?.salePrice ? String(Number(item.salePrice)) : '');
  const [vatCode, setVatCode] = useState(item?.vatCode ?? '');
  const [makeIfShort, setMakeIfShort] = useState(item?.makeIfShort ?? false);
  const [codes, setCodes] = useState<CodeRow[]>(() => (item?.extraBarcodes ?? []).map((b) => ({ key: keySeq++, barcode: b.barcode, unitId: b.unitId ?? '', qty: b.qty ?? '' })));
  const [withVariants, setWithVariants] = useState(!!item?.hasVariants);
  const [opts, setOpts] = useState<OptRow[]>(() => (item?.variantOptions ?? [{ name: 'Size', values: [] }, { name: 'Colour', values: [] }]).map((o) => ({ key: keySeq++, name: o.name, values: o.values.join(', ') })));
  const [tried, setTried] = useState(false);
  const taxCodes = useTaxCodes();
  /** A size/colour shares everything but its code, barcodes, price and reorder level with its product. */
  const isVariant = !!item?.parentId;
  const product = withVariants;
  const parsedOpts = opts.map((o) => ({ name: o.name.trim(), values: [...new Set(o.values.split(',').map((v) => v.trim()).filter(Boolean))] })).filter((o) => o.name || o.values.length);

  const base = units.find((u) => u.id === baseUnitId);
  /** A new item starts with what its category (or the one above) says. Existing items keep their settings. */
  const pickCategory = (id: string) => {
    setCategoryId(id);
    const e = cats.find((c) => c.id === id)?.effective;
    if (!e) return;
    if (!groupTouched || (item && !groupId)) setGroupId(e.accountGroupId ?? '');
    if (item) return;
    const mode = e.stockMode ?? stockMode;
    if (e.stockMode) setStockMode(e.stockMode);
    if (e.baseUnitId && e.baseUnitId !== baseUnitId) { setBaseUnitId(e.baseUnitId); setConvs([]); }
    if (mode === 'stocked') {
      if (e.makeIfShort !== null) setMakeIfShort(e.makeIfShort);
      if (e.tracking) setTracking(e.tracking);
      if (e.hasExpiry !== null) setHasExpiry(e.hasExpiry);
    } else { setTracking('none'); setHasExpiry(false); }
  };
  const { factors, problems } = useMemo(() => previewFactors(baseUnitId, convs, units), [baseUnitId, convs, units]);
  const usable = active.filter((u) => factors.has(u.id));
  const unitOpts = (list: Unit[]) => list.map((u) => ({ value: u.id, label: `${u.code} · ${u.name}`, hint: u.category === 'pack' ? 'Pack' : UNIT_CATEGORY_LABELS[u.category] }));
  const setConv = (key: number, patch: Partial<ConvRow>) => setConvs((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const serialOk = !base || base.category === 'count' || base.category === 'pack';
  const errors = {
    code: !item && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(code) ? 'Letters, digits, dot, dash or underscore' : undefined,
    name: !name.trim() ? 'Required' : undefined,
    serial: tracking === 'serial' && !serialOk ? 'Serial-numbered items are counted in pieces: choose pcs as the stock unit' : undefined,
    convs: convs.some((c, i) => !c.unitId || !c.perUnitId || problems[i]) ? 'Finish or remove the conversions marked below' : undefined,
    price: price && !/^\d{1,15}(\.\d{1,4})?$/.test(price) ? 'A price like 120 or 99.50' : undefined,
    codes: codes.some((c) => !/^\S{1,60}$/.test(c.barcode.trim())) ? 'Each barcode: no spaces, up to 60 characters' : undefined,
    opts: product && (!parsedOpts.length || parsedOpts.some((o) => !o.name || !o.values.length)) ? 'Name each option and list its values, e.g. Size: S, M, L' : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);
  const busy = create.isPending || update.isPending;

  const submit = () => {
    setTried(true);
    if (!valid) return;
    const conversions = convs.map((c) => ({ unitId: c.unitId, qty: c.qty, perUnitId: c.perUnitId }));
    const own = {
      name: name.trim(), barcode: product ? null : barcode.trim() || null, reorderLevel: reorder || null, salePrice: price || null,
      extraBarcodes: product ? [] : codes.map((c) => ({ barcode: c.barcode.trim(), unitId: c.unitId || null, qty: c.qty || null })),
    };
    const shared = {
      categoryId: categoryId || null, accountGroupId: groupId || null, stockMode, genericName: genericName.trim() || null,
      hasExpiry: stocked && hasExpiry, shelfLifeDays: stocked && hasExpiry && shelfLife ? Number(shelfLife) : null,
      purchaseUnitId: purchaseUnitId || null, salesUnitId: salesUnitId || null, conversions, vatCode: vatCode || null, makeIfShort: stocked && makeIfShort,
      weight: stocked && weight ? weight : null,
    };
    const after = (saved: Item) => (saved.hasVariants && (!item || !item.hasVariants || saved.variantCount === 0) ? onVariants(saved) : onClose());
    if (item) update.mutate({ id: item.id, ...own, ...(isVariant ? {} : shared), ...(item.hasVariants ? { variantOptions: parsedOpts } : {}), isActive }, { onSuccess: after });
    else create.mutate({ code: code.trim(), baseUnitId, tracking: stocked ? tracking : 'none', ...own, ...shared, description: null, ...(product ? { variantOptions: parsedOpts } : {}) }, { onSuccess: after });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={item ? `Edit ${item.name}` : 'New item'} description="Stock is kept in the stock unit. Add conversions so it can also be bought, sold or used in other units." wide>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" required error={tried ? errors.code : undefined}><Input value={code} onChange={(e) => setCode(e.target.value)} disabled={!!item} placeholder="e.g. OIL-SOY" autoFocus={!item} /></Field>
          <Field label="Name" required error={tried ? errors.name : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Soybean oil" /></Field>
          {isVariant && (
            <p className="rounded-lg bg-muted/50 p-3 text-sm text-muted-foreground sm:col-span-2">
              A variant of <b>{item!.parentName}</b> ({item!.variantLabel}). Category, kind, units, expiry and VAT are set on the product; here you set its own code, barcodes, price and reorder level.
            </p>
          )}
          {!isVariant && <>
          <Field label="Category" hint={cats.length ? 'New items take its defaults: kind, unit, tracking, expiry, account group.' : 'Add categories under Inventory › Categories.'}>
            <Select value={categoryId || '_'} onValueChange={(v) => pickCategory(v === '_' ? '' : v)}
              options={[{ value: '_', label: 'No category' }, ...categoryOptions(cats.filter((c) => c.isActive || c.id === categoryId))]} />
          </Field>
          <Field label="Account group" hint={groupId ? 'Where its stock, cost and sales go in the books.' : "Uses the book's default accounts."}>
            <Select value={groupId || '_'} onValueChange={(v) => { setGroupTouched(true); setGroupId(v === '_' ? '' : v); }}
              options={[{ value: '_', label: 'Default accounts' }, ...groups.filter((g) => g.isActive || g.id === groupId).map((g) => ({ value: g.id, label: g.name, hint: g.code }))]} />
          </Field>
          </>}
          {!product && <Field label="Barcode" hint="Scan it into the box."><Input value={barcode} onChange={(e) => setBarcode(e.target.value)} /></Field>}
          <Field label="Selling price" error={tried ? errors.price : undefined} hint={product ? 'Sizes and colours start with this price; each can have its own.' : 'For one sales unit. The register says whether prices include VAT.'}>
            <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} placeholder="optional" className="tabular" />
          </Field>
          {!isVariant && <>
          <Field label="VAT code" hint={!vatCode ? (cats.find((c) => c.id === categoryId)?.effective.vatCode ? `From the category: ${cats.find((c) => c.id === categoryId)!.effective.vatCode}` : 'None set') : undefined}>
            <Select value={vatCode || '_'} onValueChange={(v) => setVatCode(v === '_' ? '' : v)}
              options={[{ value: '_', label: 'As the category' }, ...(taxCodes.data ?? []).filter((t) => t.isActive || t.code === vatCode).map((t) => ({ value: t.code, label: t.name, hint: t.code }))]} />
          </Field>
          <Field label="Kind" hint={stockMode === 'made_on_sale' ? 'No stock of its own: selling it uses up its recipe (a dish, a peg, a cocktail).' : stockMode === 'service' ? 'Never in stock: delivery, corkage, labour.' : 'Bought or made, kept in a store and counted.'}>
            <Select value={stockMode} onValueChange={(v) => { setStockMode(v as StockMode); if (v !== 'stocked') { setTracking('none'); setHasExpiry(false); } }}
              options={(Object.keys(STOCK_MODE_LABELS) as StockMode[]).map((m) => ({ value: m, label: STOCK_MODE_LABELS[m] }))} />
          </Field>
          <Field label="Generic name" hint="Medicines: the active ingredient. Search finds it too."><Input value={genericName} onChange={(e) => setGenericName(e.target.value)} placeholder="optional, e.g. Paracetamol 500 mg" /></Field>
          </>}
          {!isVariant && <>
          <Field label="Stock unit" required hint={item ? 'Fixed once the item exists.' : 'Balances and costs are kept in this unit.'}>
            <Select value={baseUnitId} onValueChange={(v) => { setBaseUnitId(v); setConvs([]); }} options={unitOpts(active)} disabled={!!item} />
          </Field>
          <Field label="Tracking" error={tried ? errors.serial : undefined} hint={item ? 'Fixed once the item exists.' : undefined}>
            <Select value={tracking} onValueChange={(v) => setTracking(v as Tracking)} disabled={!!item || !stocked}
              options={(Object.keys(TRACKING_LABELS) as Tracking[]).map((t) => ({ value: t, label: TRACKING_LABELS[t], hint: t === 'batch' ? 'Each receipt has a batch or lot number' : t === 'serial' ? 'Each piece has its own number (phones, machines)' : undefined }))} />
          </Field>
          </>}
        </div>

        {!isVariant && (!item || item.hasVariants) && (
          <div className="mt-5 rounded-lg border p-3 sm:p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-medium">Sold in sizes, colours…</div>
                <div className="text-xs text-muted-foreground">Each combination becomes an item of its own, with its own code, barcode, price and stock. This one holds no stock.</div>
              </div>
              <Switch checked={withVariants} onCheckedChange={setWithVariants} disabled={!!item} aria-label="Sold in sizes or colours" />
            </div>
            {withVariants && (
              <div className="mt-3 space-y-2">
                {opts.map((o, i) => (
                  <div key={o.key} className="grid grid-cols-[8rem_1fr_auto] items-center gap-2">
                    <Input value={o.name} onChange={(e) => setOpts((os) => os.map((x) => (x.key === o.key ? { ...x, name: e.target.value } : x)))} placeholder="Option" aria-label={`Option ${i + 1} name`} disabled={!!item} />
                    <Input value={o.values} onChange={(e) => setOpts((os) => os.map((x) => (x.key === o.key ? { ...x, values: e.target.value } : x)))} placeholder="Values, comma separated: S, M, L" aria-label={`Option ${i + 1} values`} />
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove option" disabled={!!item || opts.length <= 1} onClick={() => setOpts((os) => os.filter((x) => x.key !== o.key))}><Trash2 /></Button>
                  </div>
                ))}
                {!item && opts.length < 3 && <Button type="button" variant="outline" size="sm" onClick={() => setOpts((os) => [...os, { key: keySeq++, name: '', values: '' }])}><Plus /> Add option</Button>}
                {item && <p className="text-xs text-muted-foreground">Values can be added; ones a variant uses can't be removed.</p>}
                {tried && errors.opts && <p className="text-xs text-destructive">{errors.opts}</p>}
                {item && <Button type="button" variant="outline" size="sm" onClick={() => onVariants(item)}><Layers /> Sizes &amp; colours ({item.variantCount})</Button>}
              </div>
            )}
          </div>
        )}

        {!isVariant && (
        <div className="mt-5 rounded-lg border p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium">Unit conversions</div>
              <div className="text-xs text-muted-foreground">
                {base ? <>Units of the same kind as {base.code} work already{base.category !== 'pack' ? ` (${active.filter((u) => u.category === base.category && u.id !== base.id).map((u) => u.code).join(', ') || 'none'})` : ''}. Add others, e.g. 1 l = 0.92 kg, then 1 bottle = 750 ml.</> : 'Choose the stock unit first.'}
              </div>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setConvs((cs) => [...cs, { key: keySeq++, unitId: '', qty: '', perUnitId: baseUnitId }])} disabled={!base}><Plus /> Add conversion</Button>
          </div>
          {convs.length > 0 && (
            <div className="mt-3 space-y-2">
              {convs.map((c, i) => {
                const f = factors.get(c.unitId);
                const shown = problems[i] === null && c.unitId && c.perUnitId && f && c.perUnitId !== baseUnitId ? `= ${qty(f, 6)} ${base?.code}` : null;
                const before = previewFactors(baseUnitId, convs.slice(0, i), units).factors;
                return (
                  <div key={c.key} className="grid grid-cols-[auto_1fr_auto] items-start gap-2 sm:grid-cols-[auto_10rem_auto_8rem_10rem_1fr_auto] sm:items-center">
                    <span className="pt-2 text-sm text-muted-foreground sm:pt-0">1</span>
                    <Select value={c.unitId} onValueChange={(v) => setConv(c.key, { unitId: v })} placeholder="unit" aria-invalid={tried && !c.unitId}
                      options={unitOpts(active.filter((u) => u.id !== baseUnitId))} />
                    <span className="hidden text-sm text-muted-foreground sm:inline">=</span>
                    <Input inputMode="decimal" value={c.qty} onChange={(e) => setConv(c.key, { qty: e.target.value })} placeholder="qty" aria-invalid={tried && !!problems[i]} className="col-start-2 tabular sm:col-start-auto" />
                    <Select value={c.perUnitId} onValueChange={(v) => setConv(c.key, { perUnitId: v })} placeholder="of unit"
                      options={unitOpts(active.filter((u) => before.has(u.id) && u.id !== c.unitId))} className="col-start-2 sm:col-start-auto" />
                    <span className={`col-start-2 text-xs sm:col-start-auto ${problems[i] ? 'text-destructive' : 'text-muted-foreground'}`}>{problems[i] ?? shown}</span>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove conversion" onClick={() => setConvs((cs) => cs.filter((x) => x.key !== c.key))} className="col-start-3 row-start-1 sm:col-start-auto sm:row-start-auto"><Trash2 /></Button>
                  </div>
                );
              })}
            </div>
          )}
          {tried && errors.convs && <p className="mt-2 text-xs text-destructive">{errors.convs}</p>}
          {usable.length > 1 && <p className="mt-3 text-xs text-muted-foreground">Can be counted in: {usable.map((u) => u.code).join(', ')}</p>}
        </div>
        )}

        {!product && (
          <div className="mt-5 rounded-lg border p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium">More barcodes</div>
                <div className="text-xs text-muted-foreground">The maker's code, or a carton barcode: scanning it sells or receives that quantity.</div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setCodes((cs) => [...cs, { key: keySeq++, barcode: '', unitId: '', qty: '' }])}><Plus /> Add barcode</Button>
            </div>
            {codes.length > 0 && (
              <div className="mt-3 space-y-2">
                {codes.map((c) => (
                  <div key={c.key} className="grid grid-cols-[1fr_6rem_8rem_auto] items-center gap-2">
                    <Input value={c.barcode} onChange={(e) => setCodes((cs) => cs.map((x) => (x.key === c.key ? { ...x, barcode: e.target.value } : x)))} placeholder="Barcode" aria-label="Barcode" />
                    <Input inputMode="decimal" value={c.qty} onChange={(e) => setCodes((cs) => cs.map((x) => (x.key === c.key ? { ...x, qty: e.target.value } : x)))} placeholder="Qty 1" aria-label="Quantity per scan" className="tabular" />
                    <Select value={c.unitId || '_'} onValueChange={(v) => setCodes((cs) => cs.map((x) => (x.key === c.key ? { ...x, unitId: v === '_' ? '' : v } : x)))}
                      options={[{ value: '_', label: 'Sales unit' }, ...unitOpts(usable)]} aria-label="Unit" />
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove barcode" onClick={() => setCodes((cs) => cs.filter((x) => x.key !== c.key))}><Trash2 /></Button>
                  </div>
                ))}
                {tried && errors.codes && <p className="text-xs text-destructive">{errors.codes}</p>}
              </div>
            )}
          </div>
        )}

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          {!isVariant && <>
          <Field label="Buy in" hint="Default unit on stock in."><Select value={purchaseUnitId || '_'} onValueChange={(v) => setPurchaseUnitId(v === '_' ? '' : v)} options={[{ value: '_', label: 'Stock unit' }, ...unitOpts(usable)]} /></Field>
          <Field label="Sell / issue in" hint="Default unit on stock out."><Select value={salesUnitId || '_'} onValueChange={(v) => setSalesUnitId(v === '_' ? '' : v)} options={[{ value: '_', label: 'Stock unit' }, ...unitOpts(usable)]} /></Field>
          <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
            <div><div className="text-sm font-medium">Has an expiry date</div><div className="text-xs text-muted-foreground">Expired stock can't be sold; it goes first when it is about to expire.</div></div>
            <Switch checked={stocked && hasExpiry} onCheckedChange={setHasExpiry} disabled={!stocked} aria-label="Has an expiry date" />
          </div>
          {stocked && hasExpiry ? (
            <Field label="Shelf life (days)" hint="Fills the expiry from the manufacturing or production date."><Input inputMode="numeric" value={shelfLife} onChange={(e) => setShelfLife(e.target.value.replace(/\D/g, ''))} placeholder="optional" /></Field>
          ) : <div className="hidden sm:block" />}
          {stocked && (
            <div className="flex items-start justify-between gap-3 rounded-lg border p-3 sm:col-span-2">
              <div><div className="text-sm font-medium">Make it when there is too little</div><div className="text-xs text-muted-foreground">A sale takes what has been made first; the rest is made from its recipe right then. A store can choose differently under Reorder &amp; shelves.</div></div>
              <Switch checked={makeIfShort} onCheckedChange={setMakeIfShort} aria-label="Make it when there is too little" />
            </div>
          )}
          </>}
          <Field label={`Reorder level${base ? ` (${base.code})` : ''}`} hint="Shown as low stock at or below this."><Input inputMode="decimal" value={reorder} onChange={(e) => setReorder(e.target.value)} placeholder="optional" /></Field>
          {stocked && !isVariant && <Field label={`Weight (kg per ${base?.code ?? 'unit'})`} hint="Spreads freight and duty on supplier bills by weight."><Input inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, ''))} placeholder="optional" /></Field>}
          {item && <label className="flex items-center gap-2 self-end pb-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active</label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy}>{item ? 'Save' : 'Add item'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
