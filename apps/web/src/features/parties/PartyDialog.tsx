import { useState } from 'react';
import type { PartyKind } from '@erp/parties-contracts';
import { useCan } from '@/auth/session';
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Field, Input, Select, Textarea } from '@/components/ui';
import { useTaxCodes, useWithholdingCodes } from '@/features/accounting/api';
import { type Party, useCreateParty, usePartyGroups, useUpdateParty } from './api';

const NONE = '_';
const money = /^\d{1,15}(\.\d{1,2})?$/;

/** Add or edit a customer/supplier. `kind` decides which role a new party starts with. */
export function PartyDialog({ party, kind, onClose, onSaved }: { party: Party | null; kind?: PartyKind; onClose: () => void; onSaved?: (p: Party) => void }) {
  const create = useCreateParty();
  const update = useUpdateParty();
  const groups = usePartyGroups();
  const taxes = useTaxCodes();
  const withholding = useWithholdingCodes();
  const canGroups = useCan('parties.group:manage');
  const [name, setName] = useState(party?.name ?? '');
  const [nameLocal, setNameLocal] = useState(party?.nameLocal ?? '');
  const [code, setCode] = useState(party?.code ?? '');
  const [isCustomer, setIsCustomer] = useState(party ? party.isCustomer : kind !== 'supplier');
  const [isSupplier, setIsSupplier] = useState(party ? party.isSupplier : kind === 'supplier');
  const [customerGroupId, setCustomerGroupId] = useState(party?.customerGroupId ?? '');
  const [supplierGroupId, setSupplierGroupId] = useState(party?.supplierGroupId ?? '');
  const [contactName, setContactName] = useState(party?.contactName ?? '');
  const [phone, setPhone] = useState(party?.phone ?? '');
  const [email, setEmail] = useState(party?.email ?? '');
  const [address, setAddress] = useState(party?.address ?? '');
  const [city, setCity] = useState(party?.city ?? '');
  const [taxId, setTaxId] = useState(party?.taxId ?? '');
  const [creditDays, setCreditDays] = useState(String(party?.creditDays ?? 0));
  const [creditLimit, setCreditLimit] = useState(party?.creditLimit ? String(Number(party.creditLimit)) : '');
  const [vatCode, setVatCode] = useState(party?.vatCode ?? '');
  const [vdsCode, setVdsCode] = useState(party?.vdsCode ?? '');
  const [tdsCode, setTdsCode] = useState(party?.tdsCode ?? '');
  const [notes, setNotes] = useState(party?.notes ?? '');
  const [isActive, setIsActive] = useState(party?.isActive ?? true);
  const [tried, setTried] = useState(false);

  const groupOptions = (k: PartyKind, current: string) => (groups.data ?? []).filter((g) => g.kind === k && (g.isActive || g.id === current)).map((g) => ({ value: g.id, label: g.name, hint: g.code }));
  const firstGroup = (k: PartyKind) => (groups.data ?? []).find((g) => g.kind === k && g.isActive)?.id ?? '';
  const errors = {
    name: !name.trim() ? 'Required' : undefined,
    role: !isCustomer && !isSupplier ? 'Tick customer, supplier or both' : undefined,
    code: code && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(code) ? 'Letters, digits, dot, dash or underscore' : undefined,
    days: !/^\d{1,3}$/.test(creditDays) || Number(creditDays) > 365 ? '0 to 365' : undefined,
    limit: creditLimit && !money.test(creditLimit) ? 'An amount, e.g. 500000' : undefined,
    email: email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? 'Enter a valid email' : undefined,
  };
  const submit = () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const body = {
      name: name.trim(), nameLocal: nameLocal.trim() || null, isCustomer, isSupplier,
      customerGroupId: isCustomer ? customerGroupId || firstGroup('customer') || null : null,
      supplierGroupId: isSupplier ? supplierGroupId || firstGroup('supplier') || null : null,
      contactName: contactName.trim() || null, phone: phone.trim() || null, email: email.trim() || null, address: address.trim() || null, city: city.trim() || null,
      taxId: taxId.trim() || null, creditDays: Number(creditDays) || 0, creditLimit: creditLimit || null, vatCode: vatCode || null, vdsCode: isSupplier ? vdsCode || null : null, tdsCode: isSupplier ? tdsCode || null : null, notes: notes.trim() || null,
    };
    const done = (p: Party) => { onSaved?.(p); onClose(); };
    if (party) update.mutate({ id: party.id, ...body, isActive }, { onSuccess: done });
    else create.mutate({ ...body, ...(code.trim() ? { code: code.trim() } : {}) }, { onSuccess: done });
  };
  const err = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={party ? `Edit ${party.name}` : `New ${kind === 'supplier' ? 'supplier' : 'customer'}`} description="Only people and businesses you deal with on account need a record; walk-in cash customers do not." wide>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required error={err('name')}><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rahman Distributors" autoFocus /></Field>
          <div className="grid grid-cols-[8rem_1fr] gap-3">
            <Field label="Code" error={err('code')} hint={party ? undefined : 'Blank: next number'}><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} disabled={!!party} placeholder="auto" /></Field>
            <Field label="Name in Bangla"><Input value={nameLocal} onChange={(e) => setNameLocal(e.target.value)} placeholder="optional" lang="bn" /></Field>
          </div>
        </div>

        <div className="mt-4 grid gap-4 rounded-lg border p-3 sm:grid-cols-2 sm:p-4">
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={isCustomer} onCheckedChange={(v) => setIsCustomer(v === true)} /> Customer (buys from us)</label>
            {isCustomer && (
              <Field label="Customer group" hint={canGroups ? 'Decides the receivable account' : undefined}>
                <Select value={customerGroupId || firstGroup('customer')} onValueChange={setCustomerGroupId} options={groupOptions('customer', customerGroupId)} />
              </Field>
            )}
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={isSupplier} onCheckedChange={(v) => setIsSupplier(v === true)} /> Supplier (sells to us)</label>
            {isSupplier && (
              <Field label="Supplier group" hint={canGroups ? 'Decides the payable account' : undefined}>
                <Select value={supplierGroupId || firstGroup('supplier')} onValueChange={setSupplierGroupId} options={groupOptions('supplier', supplierGroupId)} />
              </Field>
            )}
          </div>
          {err('role') && <p className="text-xs text-destructive sm:col-span-2">{err('role')}</p>}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Contact person"><Input value={contactName} onChange={(e) => setContactName(e.target.value)} /></Field>
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="01XXXXXXXXX" /></Field>
          <Field label="Email" error={err('email')}><Input value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" /></Field>
          <Field label="BIN / tax number" hint="VAT registration, printed on invoices"><Input value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="000000000-0000" /></Field>
          <Field label="Address"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
          <Field label="City / district"><Input value={city} onChange={(e) => setCity(e.target.value)} /></Field>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <Field label="Credit days" error={err('days')} hint="0 = cash or on receipt"><Input value={creditDays} onChange={(e) => setCreditDays(e.target.value.replace(/\D/g, ''))} inputMode="numeric" /></Field>
          <Field label="Credit limit" error={err('limit')} hint={isCustomer ? 'Blank = no limit' : 'Customers only'}><Input value={creditLimit} onChange={(e) => setCreditLimit(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" disabled={!isCustomer} /></Field>
          <Field label="VAT code" hint="Used when the item has none">
            <Select value={vatCode || NONE} onValueChange={(v) => setVatCode(v === NONE ? '' : v)}
              options={[{ value: NONE, label: 'From the item' }, ...(taxes.data ?? []).filter((t) => t.isActive || t.code === vatCode).map((t) => ({ value: t.code, label: t.name, hint: t.code }))]} />
          </Field>
        </div>
        {isSupplier && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {(['vds', 'tds'] as const).map((k) => {
              const v = k === 'vds' ? vdsCode : tdsCode;
              const set = k === 'vds' ? setVdsCode : setTdsCode;
              return (
                <Field key={k} label={k === 'vds' ? 'VAT deducted at source (VDS)' : 'Tax deducted at source (TDS)'} hint="Filled in on this supplier's bills">
                  <Select value={v || NONE} onValueChange={(x) => set(x === NONE ? '' : x)}
                    options={[{ value: NONE, label: 'None' }, ...(withholding.data ?? []).filter((w) => w.kind === k && (w.isActive || w.code === v)).map((w) => ({ value: w.code, label: w.name, hint: `${w.code} · ${w.rate}%` }))]} />
                </Field>
              );
            })}
          </div>
        )}
        <div className="mt-4"><Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} /></Field></div>
        {party && <label className="mt-4 flex items-center gap-2 text-sm"><Checkbox checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} /> Active (inactive parties cannot be used in new entries)</label>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending}>{party ? 'Save' : 'Add'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
