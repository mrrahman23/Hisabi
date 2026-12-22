import { Building2, ListChecks, Plus, Star, Warehouse as WarehouseIcon } from 'lucide-react';
import { Link } from 'react-router';
import { useState } from 'react';
import { LOCATION_KIND_LABELS, type LocationKind } from '@erp/org-contracts';
import { BUSINESS_TYPE_LABELS, type BusinessType, TRANSFER_RECEIPT_LABELS, type TransferReceipt, UNIT_CATEGORIES, UNIT_CATEGORY_LABELS, type UnitCategory } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, CardHeader, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { type Unit, type Warehouse, useCreateUnit, useInvSettings, useSetDefaultStore, useUnits, useUpdateInvSettings, useUpdateUnit, useWarehouses } from '../api';
import { qty, WithInventory } from '../shared';

const REF: Record<Exclude<UnitCategory, 'pack'>, string> = { mass: 'kg', volume: 'l', count: 'pcs', length: 'm' };

export function UnitsStoresPage() {
  return <WithInventory><UnitsStores /></WithInventory>;
}

function UnitsStores() {
  const units = useUnits();
  const stores = useWarehouses();
  const canManage = useCan('inventory.setup:manage');
  const [unitDlg, setUnitDlg] = useState(false);
  const canOrg = useCan('org.structure:read');
  const setDefault = useSetDefaultStore();
  const toggleUnit = useUpdateUnit();
  return (
    <>
      <PageHeader title="Units & stores" description="Units of the same kind convert automatically (1 g = 0.001 kg). Packs like bottle or box are set per item." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Stores" description="The showrooms, warehouses, shops and kitchens of your organization that hold stock."
            actions={canOrg && <Button size="sm" variant="outline" asChild><Link to="/admin/organization"><Building2 /> Organization</Link></Button>} />
          {stores.isPending ? <ListSkeleton rows={2} /> : stores.isError ? <ErrorState error={stores.error} /> : (
            <div className="divide-y">
              {groupByBranch(stores.data).map((g) => (
                <div key={g.key}>
                  <div className="bg-muted/30 px-4 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground sm:px-5">{g.label}</div>
                  <ul className="divide-y">
                    {g.stores.map((w) => (
                      <li key={w.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                        <WarehouseIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                          <span className="font-medium">{w.name}</span> <span className="text-xs text-muted-foreground">{w.code} · {LOCATION_KIND_LABELS[w.kind as LocationKind] ?? w.kind}</span>
                          {w.address && <span className="block truncate text-xs text-muted-foreground">{w.address}</span>}
                        </span>
                        {!w.isActive && <Badge tone="danger">Inactive</Badge>}
                        {w.isDefault ? <Badge tone="outline">Default</Badge> : canManage && w.isActive && (
                          <Button size="sm" variant="ghost" title="Use for new documents" loading={setDefault.isPending && setDefault.variables === w.id} onClick={() => setDefault.mutate(w.id)}><Star /> Default</Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className="px-4 py-3 text-xs text-muted-foreground sm:px-5">To add or rename a store, add a location that holds stock under Administration › Organization.</p>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Units" actions={canManage && <Button size="sm" variant="outline" onClick={() => setUnitDlg(true)}><Plus /> Add unit</Button>} />
          {units.isPending ? <ListSkeleton /> : units.isError ? <ErrorState error={units.error} /> : (
            <div className="divide-y">
              {UNIT_CATEGORIES.map((cat) => {
                const list = units.data.filter((u) => u.category === cat);
                if (!list.length) return null;
                return (
                  <div key={cat} className="px-4 py-3 sm:px-5">
                    <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{UNIT_CATEGORY_LABELS[cat]}</div>
                    <div className="flex flex-wrap gap-2">
                      {list.map((u) => (
                        <button key={u.id} type="button" disabled={!canManage} title={u.isActive ? 'Click to turn off' : 'Click to turn on'}
                          onClick={() => toggleUnit.mutate({ id: u.id, isActive: !u.isActive })}
                          className={`rounded-full border px-3 py-1 text-sm ${u.isActive ? 'bg-card' : 'bg-muted text-muted-foreground line-through'}`}>
                          <span className="font-medium">{u.code}</span>
                          <span className="text-muted-foreground"> {u.name}{u.ratio && u.category !== 'pack' && u.ratio !== '1.0000000000' && Number(u.ratio) !== 1 ? ` = ${qty(u.ratio, 6)} ${REF[u.category as keyof typeof REF]}` : ''}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>
      <SettingsCard canManage={canManage} />
      {unitDlg && <UnitDialog onClose={() => setUnitDlg(false)} />}
    </>
  );
}

function SettingsCard({ canManage }: { canManage: boolean }) {
  const q = useInvSettings();
  const save = useUpdateInvSettings();
  if (!q.data) return null;
  const s = q.data;
  return (
    <Card className="mt-4">
      <CardHeader title="How you work" description={s.hint}
        actions={<Button size="sm" variant="outline" asChild><Link to="/inventory/reorder"><ListChecks /> Reorder levels</Link></Button>} />
      <div className="grid gap-4 px-4 pb-4 sm:grid-cols-2 sm:px-5 sm:pb-5">
        <Field label="Business type" hint="Adds the units this trade uses and sets defaults for new items.">
          <Select value={s.businessType} disabled={!canManage || save.isPending} onValueChange={(v) => save.mutate({ businessType: v as BusinessType })}
            options={(Object.keys(BUSINESS_TYPE_LABELS) as BusinessType[]).map((b) => ({ value: b, label: BUSINESS_TYPE_LABELS[b] }))} />
        </Field>
        <Field label="Transfers wait to be received" hint="When they do, stock is on the way until the receiving store confirms what arrived.">
          <Select value={s.transferReceipt} disabled={!canManage || save.isPending} onValueChange={(v) => save.mutate({ transferReceipt: v as TransferReceipt })}
            options={(Object.keys(TRANSFER_RECEIPT_LABELS) as TransferReceipt[]).map((t) => ({ value: t, label: TRANSFER_RECEIPT_LABELS[t] }))} />
        </Field>
      </div>
    </Card>
  );
}

function UnitDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateUnit();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<UnitCategory>('pack');
  const [ratio, setRatio] = useState('');
  const [decimals, setDecimals] = useState('0');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Add unit" description="A pack unit (jar, sack, roll) is set per item. A weight, volume, count or length unit converts by its ratio.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate({ code, name, category, ratio: category === 'pack' ? null : ratio, decimals: Number(decimals) }, { onSuccess: onClose }); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code" required><Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. jar, maund" autoFocus /></Field>
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Jar, Maund" /></Field>
            <Field label="Kind"><Select value={category} onValueChange={(v) => setCategory(v as UnitCategory)} options={UNIT_CATEGORIES.map((c) => ({ value: c, label: UNIT_CATEGORY_LABELS[c] }))} /></Field>
            {category !== 'pack' && <Field label={`1 ${code || 'unit'} = how many ${REF[category]}?`} required><Input inputMode="decimal" value={ratio} onChange={(e) => setRatio(e.target.value)} placeholder="e.g. 37.3242" /></Field>}
            <Field label="Decimals shown"><Select value={decimals} onValueChange={setDecimals} options={['0', '1', '2', '3', '4', '6'].map((d) => ({ value: d, label: d }))} /></Field>
          </div>
          <DialogFooter><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={create.isPending}>Add unit</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function groupByBranch(stores: Warehouse[]) {
  const multiCompany = new Set(stores.map((s) => s.companyId)).size > 1;
  const groups = new Map<string, { key: string; label: string; stores: Warehouse[] }>();
  for (const s of stores) {
    const key = s.branchId ?? '_';
    const label = [multiCompany ? s.companyName : null, s.branchName ?? 'No branch'].filter(Boolean).join(' › ');
    groups.set(key, { key, label, stores: [...(groups.get(key)?.stores ?? []), s] });
  }
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export type { Unit };
