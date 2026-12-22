import { ChefHat, Factory, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, Checkbox, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { type Item, type Recipe, useCreateRecipe, useItems, useRecipes, useUpdateRecipe } from '../api';
import { ItemPicker, qty, WithInventory } from '../shared';

export function RecipesPage() {
  return <WithInventory><Recipes /></WithInventory>;
}

function Recipes() {
  const q = useRecipes();
  const items = useItems();
  const canManage = useCan('inventory.recipe:manage');
  const canProduce = useCan('inventory.document:create');
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Recipe | 'new' | null>(null);
  const byId = new Map((items.data ?? []).map((i) => [i.id, i]));
  const unitCode = (it: Item | undefined, unitId: string) => it?.units.find((u) => u.unitId === unitId)?.code ?? '';
  return (
    <>
      <PageHeader title="Recipes" description="What goes into a finished item. Production uses a recipe to take out the components and add the finished goods."
        actions={canManage && <Button onClick={() => setEditing('new')}><Plus /> New recipe</Button>} />
      <Card>
        {q.isPending || items.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data}
            rowKey={(r) => r.id}
            onRowClick={canManage ? (r) => setEditing(r) : undefined}
            rowActions={canProduce ? (r) => <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); navigate(`/inventory/new/production?recipe=${r.id}`); }}><Factory /> Produce</Button> : undefined}
            empty={<EmptyState icon={<ChefHat />} title="No recipes yet" description="A recipe lists the components for a quantity of a finished item, e.g. 10 cakes = 1 kg flour + 500 g sugar." action={canManage ? <Button onClick={() => setEditing('new')}><Plus /> New recipe</Button> : undefined} />}
            columns={[
              { key: 'name', header: 'Recipe', cell: (r) => <div><div className="font-medium">{r.name} {!r.isActive && <Badge tone="outline">Inactive</Badge>}</div><div className="text-xs text-muted-foreground">{r.code}</div></div> },
              { key: 'makes', header: 'Makes', cell: (r) => { const it = byId.get(r.outputItemId); return `${qty(r.outputQty)} ${unitCode(it, r.outputUnitId)} ${it?.name ?? ''}`; } },
              { key: 'uses', header: 'Uses', hideOnMobile: true, cell: (r) => <span className="text-sm">{r.components.map((c) => { const it = byId.get(c.itemId); return `${qty(c.qty)} ${unitCode(it, c.unitId)} ${it?.name ?? ''}`; }).join(' · ')}</span> },
            ]}
          />
        )}
      </Card>
      {editing && items.data && <RecipeDialog recipe={editing === 'new' ? null : editing} items={items.data} onClose={() => setEditing(null)} />}
    </>
  );
}

interface CompRow { key: number; itemId: string; qty: string; unitId: string }
let seq = 1;

function RecipeDialog({ recipe, items, onClose }: { recipe: Recipe | null; items: Item[]; onClose: () => void }) {
  const create = useCreateRecipe();
  const update = useUpdateRecipe();
  const byId = new Map(items.map((i) => [i.id, i]));
  const [code, setCode] = useState(recipe?.code ?? '');
  const [name, setName] = useState(recipe?.name ?? '');
  const [outputItemId, setOutputItemId] = useState(recipe?.outputItemId ?? '');
  const [outputQty, setOutputQty] = useState(recipe ? qty(recipe.outputQty, 6).replace(/,/g, '') : '1');
  const [outputUnitId, setOutputUnitId] = useState(recipe?.outputUnitId ?? '');
  const [active, setActive] = useState(recipe?.isActive ?? true);
  const [comps, setComps] = useState<CompRow[]>(() => recipe?.components.map((c) => ({ key: seq++, itemId: c.itemId, qty: qty(c.qty, 6).replace(/,/g, ''), unitId: c.unitId })) ?? [{ key: seq++, itemId: '', qty: '', unitId: '' }]);
  const unitOpts = (it: Item | undefined) => (it?.units ?? []).map((u) => ({ value: u.unitId, label: u.code }));
  const setComp = (key: number, p: Partial<CompRow>) => setComps((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));
  const filled = comps.filter((c) => c.itemId);
  const submit = () => {
    const body = { name, outputItemId, outputQty, outputUnitId, notes: null, components: filled.map((c) => ({ itemId: c.itemId, qty: c.qty, unitId: c.unitId, notes: null })) };
    if (recipe) update.mutate({ id: recipe.id, ...body, isActive: active }, { onSuccess: onClose });
    else create.mutate({ code, ...body }, { onSuccess: onClose });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={recipe ? `Edit ${recipe.name}` : 'New recipe'} description="Quantities are for one batch of the recipe; production scales them to what you make." wide>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Code" required><Input value={code} onChange={(e) => setCode(e.target.value)} disabled={!!recipe} placeholder="e.g. CAKE-10" autoFocus={!recipe} /></Field>
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Vanilla cake" /></Field>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_7rem_8rem]">
          <Field label="Makes" required><ItemPicker items={items} value={outputItemId} onChange={(it) => { setOutputItemId(it.id); setOutputUnitId(it.salesUnitId ?? it.baseUnitId); }} placeholder="Finished item…" /></Field>
          <Field label="Quantity" required><Input inputMode="decimal" value={outputQty} onChange={(e) => setOutputQty(e.target.value)} className="tabular" /></Field>
          <Field label="Unit" required><Select value={outputUnitId} onValueChange={setOutputUnitId} options={unitOpts(byId.get(outputItemId))} placeholder="unit" /></Field>
        </div>
        <div className="mt-5">
          <div className="mb-2 text-sm font-medium">Components</div>
          <div className="space-y-2">
            {comps.map((c) => {
              const it = byId.get(c.itemId);
              return (
                <div key={c.key} className="grid grid-cols-[1fr_auto] gap-2 sm:grid-cols-[1fr_7rem_8rem_auto]">
                  <ItemPicker items={items.filter((i) => i.id !== outputItemId)} value={c.itemId} onChange={(x) => setComp(c.key, { itemId: x.id, unitId: x.baseUnitId })} placeholder="Component…" />
                  <Button variant="ghost" size="icon-sm" aria-label="Remove component" onClick={() => setComps((cs) => cs.filter((x) => x.key !== c.key))} className="self-center sm:order-last"><Trash2 /></Button>
                  <Input inputMode="decimal" value={c.qty} onChange={(e) => setComp(c.key, { qty: e.target.value })} placeholder="qty" className="tabular" />
                  <Select value={c.unitId} onValueChange={(v) => setComp(c.key, { unitId: v })} options={unitOpts(it)} placeholder="unit" />
                </div>
              );
            })}
          </div>
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setComps((cs) => [...cs, { key: seq++, itemId: '', qty: '', unitId: '' }])}><Plus /> Add component</Button>
        </div>
        {recipe && <label className="mt-3 flex items-center gap-2 text-sm"><Checkbox checked={active} onCheckedChange={(v) => setActive(v === true)} /> Active</label>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} loading={create.isPending || update.isPending} disabled={!name || !outputItemId || !outputUnitId || !filled.length || (!recipe && !code)}>{recipe ? 'Save' : 'Add recipe'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
