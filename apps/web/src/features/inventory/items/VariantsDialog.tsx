import { useMemo, useState } from 'react';
import { Badge, Button, Checkbox, Dialog, DialogContent, DialogFooter, EmptyState, Input, ListSkeleton } from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { type Item, useCreateVariants, useItems } from '../api';
import { qty } from '../shared';

type Combo = Record<string, string>;

/** Every combination of the product's option values, in option order (Size × Colour). */
function combinations(options: { name: string; values: string[] }[]): Combo[] {
  return options.reduce<Combo[]>((acc, o) => acc.flatMap((c) => o.values.map((v) => ({ ...c, [o.name]: v }))), [{}]);
}
const keyOf = (options: { name: string }[], c: Combo) => options.map((o) => (c[o.name] ?? '').toLowerCase()).join('\u0001');
const codePart = (v: string) => v.replace(/[^A-Za-z0-9]+/g, '');

interface Draft { pick: boolean; code: string; barcode: string; price: string }

/**
 * A product's sizes and colours as a list of every combination: the ones that exist with their code,
 * price and stock, and the missing ones to tick and add (each gets a code like POLO-RED-M).
 */
export function VariantsDialog({ product, onClose }: { product: Item; onClose: () => void }) {
  const options = useMemo(() => product.variantOptions ?? [], [product.variantOptions]);
  const existing = useItems({ parentId: product.id, includeInactive: true });
  const create = useCreateVariants();
  const combos = useMemo(() => combinations(options), [options]);
  const have = useMemo(() => new Map((existing.data ?? []).map((v) => [keyOf(options, v.variantValues ?? {}), v])), [existing.data, options]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const draft = (k: string): Draft => drafts[k] ?? { pick: !have.size, code: '', barcode: '', price: '' };
  const set = (k: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [k]: { ...draft(k), ...patch } }));
  const missing = combos.filter((c) => !have.has(keyOf(options, c)));
  const picked = missing.filter((c) => draft(keyOf(options, c)).pick);
  const label = (c: Combo) => options.map((o) => c[o.name]).join(' / ');
  const autoCode = (c: Combo) => `${product.code}-${options.map((o) => codePart(c[o.name] ?? '')).join('-')}`.toUpperCase().slice(0, 30);

  const submit = () => {
    if (!picked.length) return;
    create.mutate({
      id: product.id,
      variants: picked.map((c) => {
        const d = draft(keyOf(options, c));
        return { values: c, code: d.code.trim() || null, barcode: d.barcode.trim() || null, salePrice: d.price || null };
      }),
    }, { onSuccess: () => setDrafts({}) });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`${product.name}: sizes & colours`} description={`${options.map((o) => `${o.name}: ${o.values.join(', ')}`).join(' · ')}. Tick the combinations you sell; each gets its own code, barcode, price and stock.`} wide>
        {existing.isPending ? <ListSkeleton /> : !combos.length ? (
          <EmptyState title="No options" description="Give the product options (Size, Colour…) with their values first." />
        ) : (
          <div className="max-h-[60vh] overflow-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted/80 text-left text-xs uppercase tracking-wide text-muted-foreground backdrop-blur">
                <tr>
                  <th className="w-10 px-3 py-2">
                    {missing.length > 0 && (
                      <Checkbox aria-label="Tick all missing" checked={picked.length === missing.length ? true : picked.length ? 'indeterminate' : false}
                        onCheckedChange={(v) => setDrafts((d) => Object.fromEntries([...Object.entries(d), ...missing.map((c) => { const k = keyOf(options, c); return [k, { ...draft(k), pick: v === true }]; })]))} />
                    )}
                  </th>
                  <th className="px-2 py-2">{options.map((o) => o.name).join(' / ')}</th>
                  <th className="px-2 py-2">Code</th>
                  <th className="px-2 py-2">Barcode</th>
                  <th className="w-32 px-2 py-2 text-right">Price</th>
                  <th className="w-24 px-3 py-2 text-right">Stock</th>
                </tr>
              </thead>
              <tbody>
                {combos.map((c) => {
                  const k = keyOf(options, c);
                  const v = have.get(k);
                  if (v) {
                    return (
                      <tr key={k} className="border-t">
                        <td className="px-3 py-2"><Checkbox checked disabled aria-label="Exists" /></td>
                        <td className="px-2 py-2 font-medium">{label(c)} {!v.isActive && <Badge tone="outline">Inactive</Badge>}</td>
                        <td className="px-2 py-2 text-muted-foreground">{v.code}</td>
                        <td className="px-2 py-2 text-muted-foreground">{v.barcode ?? '—'}</td>
                        <td className="px-2 py-2 text-right tabular">{v.salePrice ? formatMoney(v.salePrice, { grouping: 'lakh' }) : '—'}</td>
                        <td className="px-3 py-2 text-right tabular">{qty(v.onHand)} {v.baseUnitCode}</td>
                      </tr>
                    );
                  }
                  const d = draft(k);
                  return (
                    <tr key={k} className="border-t bg-muted/20">
                      <td className="px-3 py-1.5"><Checkbox checked={d.pick} onCheckedChange={(x) => set(k, { pick: x === true })} aria-label={`Add ${label(c)}`} /></td>
                      <td className="px-2 py-1.5 text-muted-foreground">{label(c)}</td>
                      <td className="px-2 py-1.5"><Input value={d.code} onChange={(e) => set(k, { code: e.target.value, pick: true })} placeholder={autoCode(c)} aria-label={`${label(c)} code`} className="h-8" /></td>
                      <td className="px-2 py-1.5"><Input value={d.barcode} onChange={(e) => set(k, { barcode: e.target.value, pick: true })} placeholder="optional" aria-label={`${label(c)} barcode`} className="h-8" /></td>
                      <td className="px-2 py-1.5"><Input inputMode="decimal" value={d.price} onChange={(e) => set(k, { price: e.target.value.replace(/[^\d.]/g, ''), pick: true })}
                        placeholder={product.salePrice ? String(Number(product.salePrice)) : '—'} aria-label={`${label(c)} price`} className="h-8 text-right tabular" /></td>
                      <td className="px-3 py-1.5 text-right text-xs text-muted-foreground">new</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">To change a variant's price, barcode or reorder level later, open it from the item list. To add a size or colour, add the value to the product's options first.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={submit} loading={create.isPending} disabled={!picked.length}>Add {picked.length || ''} variant{picked.length === 1 ? '' : 's'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
