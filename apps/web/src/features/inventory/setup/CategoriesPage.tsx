import { FolderTree, Plus, Tags, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  ACCOUNT_GROUP_NATURE_LABELS, type AccountGroupNature, CATEGORY_COLORS, STOCK_MODE_LABELS, type StockMode, TRACKING_LABELS, type Tracking,
} from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, Checkbox, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select,
  TabsContent, TabsList, TabsRoot, TabsTrigger,
} from '@/components/ui';
import { cn } from '@/lib/utils';
import {
  type AccountGroup, type Category, type Unit, useAccountGroups, useCategories, useCreateAccountGroup, useCreateCategory, useDeleteCategory, useUnits,
  useUpdateAccountGroup, useUpdateCategory,
} from '../api';
import { useTaxCodes } from '@/features/accounting/api';
import { categoryOptions, CategoryDot, treeOrder, WithInventory } from '../shared';

export function CategoriesPage() {
  return <WithInventory><Categories /></WithInventory>;
}

function Categories() {
  const [tab, setTab] = useState(() => (location.hash === '#groups' ? 'groups' : 'categories'));
  return (
    <>
      <PageHeader
        title="Categories & account groups"
        description="Categories sort items for people: a tree with colours for the sales screen. Account groups decide where an item's money goes in the books. They are set separately."
      />
      <TabsRoot value={tab} onValueChange={(v) => { setTab(v); history.replaceState(null, '', v === 'groups' ? '#groups' : '#'); }}>
        <TabsList className="mb-3">
          <TabsTrigger value="categories"><FolderTree className="size-4" /> Categories</TabsTrigger>
          <TabsTrigger value="groups"><Tags className="size-4" /> Account groups</TabsTrigger>
        </TabsList>
        <TabsContent value="categories"><CategoryTree /></TabsContent>
        <TabsContent value="groups"><GroupList /></TabsContent>
      </TabsRoot>
    </>
  );
}

/* ------------------------------ categories ------------------------------ */

function CategoryTree() {
  const q = useCategories();
  const groups = useAccountGroups();
  const units = useUnits();
  const canManage = useCan('inventory.item:manage');
  const [editing, setEditing] = useState<{ cat: Category | null; parentId?: string } | null>(null);
  const [inactive, setInactive] = useState(false);
  const groupName = new Map((groups.data ?? []).map((g) => [g.id, g.name]));
  const rows = treeOrder(q.data ?? []).filter((c) => inactive || c.isActive);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={inactive} onCheckedChange={(v) => setInactive(v === true)} /> Show inactive</label>
        {canManage && <Button onClick={() => setEditing({ cat: null })}><Plus /> New category</Button>}
      </div>
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <DataTable
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={canManage ? (r) => setEditing({ cat: r }) : undefined}
          empty={<EmptyState icon={<FolderTree />} title="No categories yet" description={canManage ? 'Start with the big groups (Medicine, Food, Drinks), then add sub-categories under them.' : undefined} action={canManage ? <Button onClick={() => setEditing({ cat: null })}><Plus /> New category</Button> : undefined} />}
          columns={[
            { key: 'name', header: 'Category', cell: (r) => (
              <div className="flex min-w-0 items-center gap-2" style={{ paddingLeft: `${r.depth * 1.25}rem` }}>
                <CategoryDot color={r.effective.color} icon={r.icon} />
                <span className={cn('truncate', r.depth === 0 && 'font-medium')}>{r.name}</span>
                {!r.isActive && <Badge tone="outline">Inactive</Badge>}
              </div>
            ) },
            { key: 'group', header: 'Account group', hideOnMobile: true, cell: (r) => {
              const g = r.effective.accountGroupId;
              if (!g) return <span className="text-muted-foreground">—</span>;
              return <span className={r.accountGroupId ? '' : 'text-muted-foreground'} title={r.accountGroupId ? undefined : 'From the category above'}>{groupName.get(g) ?? '?'}</span>;
            } },
            { key: 'defaults', header: 'New items start as', hideOnMobile: true, cell: (r) => <Defaults c={r} units={units.data ?? []} /> },
            { key: 'items', header: 'Items', numeric: true, cell: (r) => <span className="tabular">{r.itemCount || '—'}</span> },
            { key: 'add', header: '', cell: (r) => canManage && r.depth < 5 ? (
              <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setEditing({ cat: null, parentId: r.id }); }}><Plus /> Sub-category</Button>
            ) : null },
          ]}
        />
      )}
      {editing && <CategoryDialog cat={editing.cat} parentId={editing.parentId} all={q.data ?? []} groups={groups.data ?? []} units={units.data ?? []} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function Defaults({ c, units }: { c: Category; units: Unit[] }) {
  const e = c.effective;
  const bits: string[] = [];
  if (e.stockMode && e.stockMode !== 'stocked') bits.push(e.stockMode === 'service' ? 'Service' : 'Made when sold');
  if (e.baseUnitId) bits.push(units.find((u) => u.id === e.baseUnitId)?.code ?? '');
  if (e.tracking && e.tracking !== 'none') bits.push(e.tracking === 'batch' ? 'Batch' : 'Serial');
  if (e.hasExpiry) bits.push('Expiry');
  if (e.vatCode) bits.push(`VAT ${e.vatCode}`);
  return bits.length ? <div className="flex flex-wrap gap-1">{bits.map((b) => <Badge key={b} tone="outline">{b}</Badge>)}</div> : <span className="text-muted-foreground">—</span>;
}

const INHERIT = '_';
const tri = (v: boolean | null | undefined) => (v === true ? 'yes' : v === false ? 'no' : INHERIT);

function CategoryDialog({ cat, parentId: initialParent, all, groups, units, onClose }: {
  cat: Category | null; parentId?: string; all: Category[]; groups: AccountGroup[]; units: Unit[]; onClose: () => void;
}) {
  const create = useCreateCategory();
  const update = useUpdateCategory();
  const remove = useDeleteCategory();
  const [name, setName] = useState(cat?.name ?? '');
  const [parentId, setParentId] = useState(cat?.parentId ?? initialParent ?? '');
  const [color, setColor] = useState(cat?.color ?? '');
  const [icon, setIcon] = useState(cat?.icon ?? '');
  const [sort, setSort] = useState(String(cat?.sort ?? 0));
  const [groupId, setGroupId] = useState(cat?.accountGroupId ?? '');
  const [baseUnitId, setBaseUnitId] = useState(cat?.baseUnitId ?? '');
  const [stockMode, setStockMode] = useState<string>(cat?.stockMode ?? INHERIT);
  const [tracking, setTracking] = useState<string>(cat?.tracking ?? INHERIT);
  const [expiry, setExpiry] = useState(tri(cat?.hasExpiry));
  const [short, setShort] = useState(tri(cat?.makeIfShort));
  const [vatCode, setVatCode] = useState(cat?.vatCode ?? '');
  const taxCodes = useTaxCodes();
  const [isActive, setIsActive] = useState(cat?.isActive ?? true);
  const [tried, setTried] = useState(false);
  const parent = all.find((c) => c.id === parentId);
  // a category can't go under itself or anything under it
  const below = new Set<string>();
  if (cat) { below.add(cat.id); for (const c of treeOrder(all)) if (c.parentId && below.has(c.parentId)) below.add(c.id); }
  const inheritedHint = (v: string | null | undefined) => (parent ? (v ? `From ${parent.name}: ${v}` : `Nothing set above`) : 'Leave blank for no default');
  const pe = parent?.effective;
  const busy = create.isPending || update.isPending;
  const submit = () => {
    setTried(true);
    if (!name.trim()) return;
    const body = {
      name: name.trim(), parentId: parentId || null, color: color || null, icon: icon.trim() || null, sort: Number(sort) || 0,
      accountGroupId: groupId || null, baseUnitId: baseUnitId || null,
      stockMode: stockMode === INHERIT ? null : (stockMode as StockMode), tracking: tracking === INHERIT ? null : (tracking as Tracking),
      hasExpiry: expiry === INHERIT ? null : expiry === 'yes', makeIfShort: short === INHERIT ? null : short === 'yes', vatCode: vatCode.trim() || null,
    };
    if (cat) update.mutate({ id: cat.id, ...body, isActive }, { onSuccess: onClose });
    else create.mutate(body, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={cat ? `Edit ${cat.name}` : parent ? `New category under ${parent.name}` : 'New category'} description="Blank defaults are taken from the category above. They fill in new items; existing items keep what they have." wide>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required error={tried && !name.trim() ? 'Required' : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Antibiotics" autoFocus /></Field>
          <Field label="Under">
            <Select value={parentId || INHERIT} onValueChange={(v) => setParentId(v === INHERIT ? '' : v)}
              options={[{ value: INHERIT, label: 'Top level' }, ...categoryOptions(all.filter((c) => !below.has(c.id) && c.depth < 5))]} />
          </Field>
          <Field label="Colour" hint={!color && pe?.color ? `From ${parent!.name}` : 'Tiles on the sales screen'}>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => setColor('')} aria-label="No colour" aria-pressed={!color}
                className={cn('size-7 rounded-full border-2 bg-[repeating-linear-gradient(45deg,transparent,transparent_3px,var(--color-border)_3px,var(--color-border)_5px)]', !color ? 'border-foreground' : 'border-transparent')} />
              {CATEGORY_COLORS.map((c) => (
                <button key={c} type="button" onClick={() => setColor(c)} aria-label={`Colour ${c}`} aria-pressed={color === c}
                  className={cn('size-7 rounded-full border-2', color === c ? 'border-foreground' : 'border-transparent')} style={{ background: c }} />
              ))}
            </div>
          </Field>
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="Icon" hint="An emoji or short mark, e.g. 💊 🍺 🍞"><Input value={icon} onChange={(e) => setIcon(e.target.value)} maxLength={8} /></Field>
            <Field label="Order"><Input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} /></Field>
          </div>
        </div>
        <div className="mt-5 rounded-lg border p-3 sm:p-4">
          <div className="mb-3 text-sm font-medium">Defaults for new items</div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Account group" hint={!groupId ? inheritedHint(groups.find((g) => g.id === pe?.accountGroupId)?.name) : 'Where their money goes in the books'}>
              <Select value={groupId || INHERIT} onValueChange={(v) => setGroupId(v === INHERIT ? '' : v)}
                options={[{ value: INHERIT, label: parent ? 'As above' : 'None' }, ...groups.filter((g) => g.isActive || g.id === groupId).map((g) => ({ value: g.id, label: g.name, hint: g.code }))]} />
            </Field>
            <Field label="Kind" hint={stockMode === INHERIT ? inheritedHint(pe?.stockMode ? STOCK_MODE_LABELS[pe.stockMode] : null) : undefined}>
              <Select value={stockMode} onValueChange={setStockMode}
                options={[{ value: INHERIT, label: parent ? 'As above' : 'Not set' }, ...(Object.keys(STOCK_MODE_LABELS) as StockMode[]).map((m) => ({ value: m, label: STOCK_MODE_LABELS[m] }))]} />
            </Field>
            <Field label="Stock unit" hint={!baseUnitId ? inheritedHint(units.find((u) => u.id === pe?.baseUnitId)?.code) : undefined}>
              <Select value={baseUnitId || INHERIT} onValueChange={(v) => setBaseUnitId(v === INHERIT ? '' : v)}
                options={[{ value: INHERIT, label: parent ? 'As above' : 'Not set' }, ...units.filter((u) => u.isActive).map((u) => ({ value: u.id, label: `${u.code} · ${u.name}` }))]} />
            </Field>
            <Field label="Tracking" hint={tracking === INHERIT ? inheritedHint(pe?.tracking ? TRACKING_LABELS[pe.tracking] : null) : undefined}>
              <Select value={tracking} onValueChange={setTracking}
                options={[{ value: INHERIT, label: parent ? 'As above' : 'Not set' }, ...(Object.keys(TRACKING_LABELS) as Tracking[]).map((t) => ({ value: t, label: TRACKING_LABELS[t] }))]} />
            </Field>
            <Field label="Expiry date" hint={expiry === INHERIT ? inheritedHint(pe?.hasExpiry === null || pe?.hasExpiry === undefined ? null : pe.hasExpiry ? 'has expiry' : 'no expiry') : undefined}>
              <Select value={expiry} onValueChange={setExpiry} options={[{ value: INHERIT, label: parent ? 'As above' : 'Not set' }, { value: 'yes', label: 'Has an expiry date' }, { value: 'no', label: 'No expiry' }]} />
            </Field>
            <Field label="When sold out" hint={short === INHERIT ? inheritedHint(pe?.makeIfShort === null || pe?.makeIfShort === undefined ? null : pe.makeIfShort ? 'make from the recipe' : 'sell only what is made') : 'For new items kept in stock that have a recipe'}>
              <Select value={short} onValueChange={setShort} options={[{ value: INHERIT, label: parent ? 'As above' : 'Not set' }, { value: 'yes', label: 'Make the rest from the recipe' }, { value: 'no', label: 'Sell only what is made' }]} />
            </Field>
            <Field label="VAT code" hint={!vatCode ? inheritedHint(pe?.vatCode) : undefined}>
              <Select value={vatCode || INHERIT} onValueChange={(v) => setVatCode(v === INHERIT ? '' : v)}
                options={[
                  { value: INHERIT, label: parent ? 'As above' : 'None' },
                  ...(taxCodes.data ?? []).filter((t) => t.isActive || t.code === vatCode).map((t) => ({ value: t.code, label: t.name, hint: t.code })),
                  // a code typed before VAT codes were set up stays selectable
                  ...(vatCode && !(taxCodes.data ?? []).some((t) => t.code === vatCode) ? [{ value: vatCode, label: vatCode, hint: 'not in VAT codes' }] : []),
                ]} />
            </Field>
          </div>
        </div>
        {cat && <label className="mt-4 flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active (inactive categories are not offered for new items)</label>}
        <DialogFooter>
          {cat && cat.itemCount === 0 && !all.some((c) => c.parentId === cat.id) && (
            <Button variant="ghost" className="mr-auto text-destructive" loading={remove.isPending} onClick={() => remove.mutate(cat.id, { onSuccess: onClose })}><Trash2 /> Delete</Button>
          )}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={busy}>{cat ? 'Save' : 'Add category'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------ account groups ------------------------------ */

function GroupList() {
  const q = useAccountGroups();
  const canManage = useCan('inventory.item:manage');
  const [editing, setEditing] = useState<AccountGroup | 'new' | null>(null);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
        <p className="text-sm text-muted-foreground">Each company book maps these to its accounts under Accounting › Settings › Item accounts.</p>
        {canManage && <Button onClick={() => setEditing('new')}><Plus /> New account group</Button>}
      </div>
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <DataTable
          rows={q.data}
          rowKey={(r) => r.id}
          onRowClick={canManage ? (r) => setEditing(r) : undefined}
          empty={<EmptyState icon={<Tags />} title="No account groups yet" description="Without groups every item uses the book's default accounts. Add groups such as Medicines, Liquor, Finished goods, Raw material, Services." action={canManage ? <Button onClick={() => setEditing('new')}><Plus /> New account group</Button> : undefined} />}
          columns={[
            { key: 'name', header: 'Account group', cell: (r) => (
              <div className="min-w-0">
                <div className="font-medium">{r.name} {!r.isActive && <Badge tone="outline">Inactive</Badge>}</div>
                <div className="text-xs text-muted-foreground">{r.code}{r.description ? ` · ${r.description}` : ''}</div>
              </div>
            ) },
            { key: 'nature', header: 'For', cell: (r) => <Badge tone={r.nature === 'service' ? 'primary' : 'outline'}>{ACCOUNT_GROUP_NATURE_LABELS[r.nature]}</Badge> },
            { key: 'items', header: 'Items', numeric: true, cell: (r) => <span className="tabular">{r.itemCount || '—'}</span> },
          ]}
        />
      )}
      {editing && <GroupDialog group={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function GroupDialog({ group, onClose }: { group: AccountGroup | null; onClose: () => void }) {
  const create = useCreateAccountGroup();
  const update = useUpdateAccountGroup();
  const [code, setCode] = useState(group?.code ?? '');
  const [name, setName] = useState(group?.name ?? '');
  const [nature, setNature] = useState<AccountGroupNature>(group?.nature ?? 'goods');
  const [description, setDescription] = useState(group?.description ?? '');
  const [sort, setSort] = useState(String(group?.sort ?? 0));
  const [isActive, setIsActive] = useState(group?.isActive ?? true);
  const [tried, setTried] = useState(false);
  const codeErr = !group && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(code) ? 'Letters, digits, dot, dash or underscore' : undefined;
  const submit = () => {
    setTried(true);
    if (codeErr || !name.trim()) return;
    const body = { name: name.trim(), nature, description: description.trim() || null, sort: Number(sort) || 0 };
    if (group) update.mutate({ id: group.id, ...body, isActive }, { onSuccess: onClose });
    else create.mutate({ code: code.trim(), ...body }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={group ? `Edit ${group.name}` : 'New account group'} description="Items in one group share their accounts: stock, cost of sales, sales, consumption, write-off.">
        <div className="grid gap-4">
          <div className="grid grid-cols-[8rem_1fr] gap-3">
            <Field label="Code" required error={tried ? codeErr : undefined}><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!group} placeholder="MED" autoFocus={!group} /></Field>
            <Field label="Name" required error={tried && !name.trim() ? 'Required' : undefined}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Medicines" /></Field>
          </div>
          <Field label="For" hint={nature === 'service' ? 'Sales and expense only; never in stock.' : 'Kept in stock or made when sold: stock and cost of sales too.'}>
            <Select value={nature} onValueChange={(v) => setNature(v as AccountGroupNature)} options={(Object.keys(ACCOUNT_GROUP_NATURE_LABELS) as AccountGroupNature[]).map((n) => ({ value: n, label: ACCOUNT_GROUP_NATURE_LABELS[n] }))} />
          </Field>
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" /></Field>
            <Field label="Order"><Input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value.replace(/\D/g, ''))} /></Field>
          </div>
          {group && <label className="flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active</label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending}>{group ? 'Save' : 'Add group'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
