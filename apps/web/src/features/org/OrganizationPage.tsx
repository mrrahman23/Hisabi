import { Building, Building2, ChefHat, Factory, MapPin, Pencil, Plus, ShoppingBag, Store, Warehouse, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { LOCATION_KIND_LABELS, LOCATION_KINDS, type LocationKind } from '@erp/org-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, CardHeader, Checkbox, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select,
} from '@/components/ui';
import {
  type OrgBranch, type OrgCompany, type OrgLocation, useCreateBranch, useCreateCompany, useCreateLocation, useOrgSetup, useOrgTree,
  useUpdateBranch, useUpdateCompany, useUpdateLocation,
} from './api';

export const KIND_ICONS: Record<LocationKind, LucideIcon> = {
  warehouse: Warehouse, showroom: Store, shop: ShoppingBag, factory: Factory, kitchen: ChefHat, office: Building, other: MapPin,
};

type Dlg =
  | { t: 'company'; company: OrgCompany | null }
  | { t: 'branch'; companyId: string; branch: OrgBranch | null }
  | { t: 'location'; branchId: string; location: OrgLocation | null }
  | null;

export function OrganizationPage() {
  const tree = useOrgTree();
  const canManage = useCan('org.structure:manage');
  const [dlg, setDlg] = useState<Dlg>(null);
  return (
    <>
      <PageHeader
        title="Organization"
        description="Companies, their branches, and the places inside each branch: warehouses, showrooms, shops, factories, kitchens, offices. Places that hold stock are the stores in Inventory."
        actions={canManage && !!tree.data?.length && <Button onClick={() => setDlg({ t: 'company', company: null })}><Plus /> Add company</Button>}
      />
      {tree.isPending ? <Card><ListSkeleton rows={4} /></Card> : tree.isError ? <ErrorState error={tree.error} onRetry={() => void tree.refetch()} /> : !tree.data.length ? (
        <Setup canManage={canManage} />
      ) : (
        <div className="space-y-4">
          {tree.data.map((c) => (
            <Card key={c.id}>
              <CardHeader
                title={<span className="flex flex-wrap items-center gap-2"><Building2 className="size-4 text-muted-foreground" />{c.name} <span className="text-xs font-normal text-muted-foreground">{c.code}</span>{!c.isActive && <Badge tone="danger">Inactive</Badge>}</span>}
                description={[c.legalName, c.taxId && `Tax ID ${c.taxId}`, c.address].filter(Boolean).join(' · ') || undefined}
                actions={canManage && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setDlg({ t: 'company', company: c })}><Pencil /></Button>
                    <Button size="sm" variant="outline" onClick={() => setDlg({ t: 'branch', companyId: c.id, branch: null })}><Plus /> Branch</Button>
                  </div>
                )}
              />
              {!c.branches.length ? <p className="px-4 py-3 text-sm text-muted-foreground sm:px-5">No branches yet.</p> : (
                <ul className="divide-y">
                  {c.branches.map((b) => (
                    <li key={b.id} className="px-4 py-3 sm:px-5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{b.name}</span>
                        <span className="text-xs text-muted-foreground">{b.code}</span>
                        {!b.isActive && <Badge tone="danger">Inactive</Badge>}
                        {b.address && <span className="truncate text-xs text-muted-foreground">· {b.address}</span>}
                        {canManage && (
                          <span className="ml-auto flex gap-1">
                            <Button size="sm" variant="ghost" aria-label={`Edit ${b.name}`} onClick={() => setDlg({ t: 'branch', companyId: c.id, branch: b })}><Pencil /></Button>
                            <Button size="sm" variant="ghost" onClick={() => setDlg({ t: 'location', branchId: b.id, location: null })}><Plus /> Location</Button>
                          </span>
                        )}
                      </div>
                      {b.locations.length > 0 && (
                        <ul className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                          {b.locations.map((l) => {
                            const Icon = KIND_ICONS[l.kind];
                            return (
                              <li key={l.id}>
                                <button type="button" disabled={!canManage} onClick={() => setDlg({ t: 'location', branchId: b.id, location: l })}
                                  className="flex w-full items-start gap-3 rounded-md border px-3 py-2 text-left enabled:hover:bg-muted/40">
                                  <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium">{l.name} <span className="text-xs font-normal text-muted-foreground">{l.code}</span></span>
                                    <span className="block text-xs text-muted-foreground">{LOCATION_KIND_LABELS[l.kind]}{l.holdsStock ? ' · holds stock' : ''}</span>
                                  </span>
                                  {!l.isActive && <Badge tone="danger">Inactive</Badge>}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}
      {dlg?.t === 'company' && <CompanyDialog company={dlg.company} onClose={() => setDlg(null)} />}
      {dlg?.t === 'branch' && <BranchDialog companyId={dlg.companyId} branch={dlg.branch} onClose={() => setDlg(null)} />}
      {dlg?.t === 'location' && <LocationDialog branchId={dlg.branchId} location={dlg.location} onClose={() => setDlg(null)} />}
    </>
  );
}

function Setup({ canManage }: { canManage: boolean }) {
  const setup = useOrgSetup();
  const [name, setName] = useState('');
  if (!canManage) return <EmptyState icon={<Building2 />} title="No organization yet" description="Ask an administrator to add your company and branches." />;
  return (
    <Card className="mx-auto max-w-lg p-5">
      <h2 className="font-semibold">Start with your company</h2>
      <p className="mt-1 text-sm text-muted-foreground">We add it with a Head office branch. You can add more companies, branches, showrooms and warehouses after.</p>
      <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); setup.mutate({ companyName: name }); }}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Company name" aria-label="Company name" autoFocus />
        <Button type="submit" loading={setup.isPending} disabled={!name.trim()}>Create</Button>
      </form>
    </Card>
  );
}

const Active = ({ value, onChange, note }: { value: boolean; onChange: (v: boolean) => void; note?: string }) => (
  <label className="flex items-center gap-2 text-sm"><Checkbox checked={value} onCheckedChange={(v) => onChange(v === true)} /> Active{note && <span className="text-muted-foreground">({note})</span>}</label>
);

function CompanyDialog({ company, onClose }: { company: OrgCompany | null; onClose: () => void }) {
  const create = useCreateCompany();
  const update = useUpdateCompany();
  const [f, setF] = useState({
    code: company?.code ?? '', name: company?.name ?? '', legalName: company?.legalName ?? '', taxId: company?.taxId ?? '',
    address: company?.address ?? '', phone: company?.phone ?? '', email: company?.email ?? '', isActive: company?.isActive ?? true,
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const submit = () => {
    const { code, isActive, ...rest } = f;
    if (company) update.mutate({ id: company.id, ...rest, isActive }, { onSuccess: onClose });
    else create.mutate({ code, ...rest }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={company ? `Edit ${company.name}` : 'Add company'} description="A separate legal entity: its own trade licence, tax ID and books.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code" required><Input value={f.code} onChange={set('code')} disabled={!!company} placeholder="e.g. CO2" autoFocus={!company} /></Field>
            <Field label="Name" required><Input value={f.name} onChange={set('name')} placeholder="e.g. Padma Foods" /></Field>
            <Field label="Legal name"><Input value={f.legalName} onChange={set('legalName')} /></Field>
            <Field label="Tax ID (BIN / TIN)"><Input value={f.taxId} onChange={set('taxId')} /></Field>
            <Field label="Phone"><Input value={f.phone} onChange={set('phone')} /></Field>
            <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} /></Field>
          </div>
          <Field label="Address"><Input value={f.address} onChange={set('address')} /></Field>
          {company && <Active value={f.isActive} onChange={(isActive) => setF({ ...f, isActive })} />}
          <DialogFooter><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={create.isPending || update.isPending}>{company ? 'Save' : 'Add company'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BranchDialog({ companyId, branch, onClose }: { companyId: string; branch: OrgBranch | null; onClose: () => void }) {
  const create = useCreateBranch();
  const update = useUpdateBranch();
  const [code, setCode] = useState(branch?.code ?? '');
  const [name, setName] = useState(branch?.name ?? '');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [phone, setPhone] = useState(branch?.phone ?? '');
  const [active, setActive] = useState(branch?.isActive ?? true);
  const submit = () => {
    if (branch) update.mutate({ id: branch.id, name, address, phone, isActive: active }, { onSuccess: onClose });
    else create.mutate({ companyId, code, name, address, phone }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={branch ? `Edit ${branch.name}` : 'Add branch'} description="A branch groups the showrooms, warehouses and offices of one area or business unit.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code" required><Input value={code} onChange={(e) => setCode(e.target.value)} disabled={!!branch} placeholder="e.g. CTG" autoFocus={!branch} /></Field>
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chattogram" /></Field>
            <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          </div>
          <Field label="Address"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
          {branch && <Active value={active} onChange={setActive} note="turns off every place in it" />}
          <DialogFooter><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={create.isPending || update.isPending}>{branch ? 'Save' : 'Add branch'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LocationDialog({ branchId, location, onClose }: { branchId: string; location: OrgLocation | null; onClose: () => void }) {
  const create = useCreateLocation();
  const update = useUpdateLocation();
  const [code, setCode] = useState(location?.code ?? '');
  const [name, setName] = useState(location?.name ?? '');
  const [kind, setKind] = useState<LocationKind>(location?.kind ?? 'showroom');
  const [holds, setHolds] = useState<boolean | null>(location?.holdsStock ?? null);
  const [address, setAddress] = useState(location?.address ?? '');
  const [active, setActive] = useState(location?.isActive ?? true);
  const holdsStock = holds ?? kind !== 'office';
  const submit = () => {
    if (location) update.mutate({ id: location.id, name, kind, holdsStock, address, isActive: active }, { onSuccess: onClose });
    else create.mutate({ branchId, code, name, kind, holdsStock, address }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={location ? `Edit ${location.name}` : 'Add location'} description="A place inside the branch. If it holds stock it becomes a store in Inventory.">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Code" required><Input value={code} onChange={(e) => setCode(e.target.value)} disabled={!!location} placeholder="e.g. SR-GUL" autoFocus={!location} /></Field>
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Gulshan Showroom" /></Field>
            <Field label="Kind"><Select value={kind} onValueChange={(v) => setKind(v as LocationKind)} options={LOCATION_KINDS.map((k) => ({ value: k, label: LOCATION_KIND_LABELS[k] }))} /></Field>
          </div>
          <Field label="Address"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={holdsStock} onCheckedChange={(v) => setHolds(v === true)} /> Holds stock (shows as a store in Inventory)</label>
          {location && <Active value={active} onChange={setActive} />}
          <DialogFooter><Button variant="outline" type="button" onClick={onClose}>Cancel</Button><Button type="submit" loading={create.isPending || update.isPending}>{location ? 'Save' : 'Add location'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
