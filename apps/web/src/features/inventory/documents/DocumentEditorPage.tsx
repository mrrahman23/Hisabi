import { Decimal } from 'decimal.js';
import { ArrowDownToLine, ArrowUpFromLine, Factory, Plus, ScanLine, Trash2, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { DOC_TYPE_LABELS, ENTERED_DOC_TYPES, type EnteredDocType as DocType, ISSUE_PURPOSE_LABELS, type IssuePurpose, lineDirection, STOCK_OUT_PURPOSES } from '@erp/inventory-contracts';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Textarea } from '@/components/ui';
import { DateInput } from '@/features/accounting/shared';
import { PartyPicker } from '@/features/parties/PartyPicker';
import { cn } from '@/lib/utils';
import { type Doc, fetchPlan, type Item, useCreateDocument, useDocument, useItems, useLots, useRecipes, useStock, useRequest, type StockRequest, useUpdateDocument, useWarehouses, type Warehouse } from '../api';
import { ItemPicker, qty, storeOptions, useDefaultStoreId, WithInventory } from '../shared';

interface Line {
  key: number; direction: 'in' | 'out'; itemId: string; unitId: string; qty: string; rate: string; price: string;
  batchNo: string; expiryDate: string; mfgDate: string; serials: string[]; lotId: string;
}
let seq = 1;
const blank = (direction: 'in' | 'out'): Line => ({ key: seq++, direction, itemId: '', unitId: '', qty: '', rate: '', price: '', batchNo: '', expiryDate: '', mfgDate: '', serials: [], lotId: '' });
const today = () => new Date().toISOString().slice(0, 10);
const num = (v: string) => { try { return v.trim() ? new Decimal(v) : null; } catch { return null; } };

const HELP: Record<DocType, string> = {
  opening: 'Stock you already had when you started, at its cost.',
  receipt: 'Stock coming in: purchases, returns from customers, goods from another branch.',
  issue: 'Stock going out. Batches with the earliest expiry go first unless you pick one; expired stock can only go out as damage.',
  transfer: 'Move stock between stores. Batch, expiry and cost move with it.',
  adjustment: 'Correct the count after a stock take: add what was found, remove what was lost.',
  production: 'Make finished goods from a recipe: the components go out, the finished item comes in at their cost.',
};

export function DocumentEditorPage() {
  return <WithInventory><EditorLoader /></WithInventory>;
}

function EditorLoader() {
  const { type, id } = useParams();
  const [params] = useSearchParams();
  const doc = useDocument(id);
  const request = useRequest(type === 'transfer' && !id ? params.get('request') ?? undefined : undefined);
  const items = useItems();
  const stores = useWarehouses();
  if (id && doc.isPending) return <Card><ListSkeleton /></Card>;
  if (doc.isError) return <Card><ErrorState error={doc.error} /></Card>;
  if (items.isPending || stores.isPending || (request.fetchStatus !== 'idle' && request.isPending)) return <Card><ListSkeleton /></Card>;
  if (items.isError || stores.isError) return <Card><ErrorState error={items.error ?? stores.error} /></Card>;
  const docType = (doc.data?.docType ?? type) as DocType;
  if (!ENTERED_DOC_TYPES.includes(docType)) return <Card><EmptyState title="Unknown document type" /></Card>;
  if (doc.data && doc.data.status !== 'draft') return <Card><EmptyState title="Only drafts can be edited" description="Cancel a posted document and enter it again." /></Card>;
  return <Editor key={`${docType}-${id ?? 'new'}`} docType={docType} draft={doc.data} items={items.data} stores={stores.data.filter((s) => s.isActive)} request={request.data} />;
}

function Editor({ docType, draft, items, stores, request }: { docType: DocType; draft: Doc | undefined; items: Item[]; stores: Warehouse[]; request?: StockRequest | undefined }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const canPost = useCan('inventory.document:post');
  const create = useCreateDocument();
  const update = useUpdateDocument();
  const recipes = useRecipes();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const defStore = useDefaultStoreId(stores);
  const orgDefault = stores.find((s) => s.isDefault)?.id;

  const [date, setDate] = useState(draft?.date ?? today());
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? request?.fromWarehouseId ?? params.get('store') ?? defStore);
  const [toWarehouseId, setToWarehouseId] = useState(draft?.toWarehouseId ?? request?.warehouseId ?? (orgDefault && orgDefault !== defStore ? orgDefault : stores.find((s) => s.id !== defStore)?.id) ?? '');
  const requestId = draft?.requestId ?? request?.id ?? null;
  const [purpose, setPurpose] = useState<IssuePurpose>(draft?.purpose ?? (params.get('purpose') as IssuePurpose | null) ?? 'sale');
  const [partyName, setPartyName] = useState(draft?.partyName ?? '');
  const [partyId, setPartyId] = useState<string | null>(draft?.partyId ?? null);
  const [reference, setReference] = useState(draft?.reference ?? request?.number ?? '');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [recipeId, setRecipeId] = useState(draft?.recipeId ?? params.get('recipe') ?? '');
  const [makeQty, setMakeQty] = useState('');
  const [extraCost, setExtraCost] = useState(draft && Number(draft.extraCost) ? draft.extraCost : '');
  const [lines, setLines] = useState<Line[]>(() => draft?.lines.map((l) => ({
    key: seq++, direction: l.direction, itemId: l.itemId, unitId: l.unitId, qty: qty(l.qty, 6).replace(/,/g, ''), rate: l.rate ? new Decimal(l.rate).toDecimalPlaces(4).toString() : '',
    price: l.price ?? '', batchNo: l.batchNo ?? '', expiryDate: l.expiryDate ?? '', mfgDate: l.mfgDate ?? '', serials: l.serials, lotId: l.lotId ?? '',
  })) ?? (request
    ? request.lines.filter((l) => Number(l.outstandingQty) > 0).map((l) => ({ ...blank('out'), itemId: l.itemId, unitId: l.unitId, qty: l.outstandingQty }))
    : null) ?? (docType === 'production' ? [] : [blank(lineDirection(docType, { direction: docType === 'adjustment' ? 'in' : undefined }))]));
  const stock = useStock({ warehouseId });
  const onHand = useMemo(() => new Map((stock.data?.rows ?? []).map((r) => [r.itemId, r.qty])), [stock.data]);

  const setLine = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const recipe = recipes.data?.find((r) => r.id === recipeId);
  useEffect(() => { if (recipe && !makeQty && !draft) setMakeQty(qty(recipe.outputQty, 6).replace(/,/g, '')); }, [recipe, makeQty, draft]);

  const fillFromRecipe = async () => {
    if (!recipe || !num(makeQty)) return;
    try {
      const plan = await fetchPlan(recipe.id, { qty: makeQty, unitId: recipe.outputUnitId, warehouseId });
      setLines([
        ...plan.components.map((c) => ({ ...blank('out'), itemId: c.itemId, unitId: c.unitId, qty: c.qty })),
        { ...blank('in'), itemId: plan.outputItemId, unitId: plan.unitId, qty: plan.qty },
      ]);
      const short = plan.components.filter((c) => c.short);
      if (short.length) toast.warning(`Not enough in this store: ${short.map((c) => c.itemName).join(', ')}`);
    } catch { /* toasted by the api layer */ }
  };

  const inValue = lines.filter((l) => l.direction === 'in').reduce((s, l) => s.plus((num(l.qty) ?? new Decimal(0)).times(num(l.rate) ?? 0)), new Decimal(0));
  const filled = lines.filter((l) => l.itemId);
  const save = (post: boolean) => {
    const body = {
      date, warehouseId, toWarehouseId: docType === 'transfer' ? toWarehouseId : null, purpose: docType === 'issue' ? purpose : null,
      partyId: partyKind ? partyId : null, partyName: (partyKind && partyId) ? null : partyName || null, reference: reference || null, notes: notes || null, recipeId: docType === 'production' ? recipeId || null : null,
      extraCost: docType === 'production' && extraCost ? extraCost : null, requestId: docType === 'transfer' ? requestId : null, post,
      lines: filled.map((l) => ({
        direction: l.direction, itemId: l.itemId, unitId: l.unitId, qty: l.qty, rate: l.direction === 'in' && l.rate ? l.rate : null, price: l.price || null,
        batchNo: l.batchNo || null, expiryDate: l.direction === 'in' && l.expiryDate ? l.expiryDate : null, mfgDate: l.direction === 'in' && l.mfgDate ? l.mfgDate : null,
        serials: l.serials, lotId: l.direction === 'out' && l.lotId ? l.lotId : null, notes: null,
      })),
    };
    const done = (d: Doc) => navigate(`/inventory/documents/${d.id}`, { replace: true });
    if (draft) update.mutate({ id: draft.id, ...body }, { onSuccess: done });
    else create.mutate({ docType, ...body }, { onSuccess: done });
  };
  const busy = create.isPending || update.isPending;
  const storeOpts = storeOptions(stores);
  /** Receipts and returns are from a supplier, sales to a customer; other documents take a plain name. */
  const partyKind = docType === 'receipt' || (docType === 'issue' && purpose === 'return') ? 'supplier' as const : docType === 'issue' && purpose === 'sale' ? 'customer' as const : null;
  const partyLabel = docType === 'receipt' || docType === 'opening' ? 'Supplier / from' : docType === 'issue' ? (purpose === 'sale' ? 'Customer' : purpose === 'return' ? 'Supplier' : 'Given to') : null;

  return (
    <>
      <PageHeader title={`${draft ? 'Edit draft · ' : ''}${DOC_TYPE_LABELS[docType]}`} description={request ? `Sends the stock ${request.warehouseName} asked for in ${request.number}. Quantities still outstanding are filled in.` : HELP[docType]} />
      <Card className="p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={docType === 'transfer' ? 'From store' : 'Store'} required><Select value={warehouseId} onValueChange={setWarehouseId} options={storeOpts} /></Field>
          {docType === 'transfer' && <Field label="To store" required><Select value={toWarehouseId} onValueChange={setToWarehouseId} options={storeOpts.filter((s) => s.value !== warehouseId)} placeholder={stores.length < 2 ? 'Add a second store first' : 'Choose…'} /></Field>}
          <Field label="Date" required><DateInput value={date} onChange={setDate} className="sm:w-full" /></Field>
          {docType === 'issue' && <Field label="Reason"><Select value={purpose} onValueChange={(v) => setPurpose(v as IssuePurpose)} options={STOCK_OUT_PURPOSES.map((p) => ({ value: p, label: ISSUE_PURPOSE_LABELS[p] }))} /></Field>}
          {partyLabel && partyKind && (
            <Field label={partyLabel}>
              <PartyPicker kind={partyKind} value={partyId} onChange={(id) => setPartyId(id)} placeholder={`Choose ${partyKind}…`} />
              {!partyId && <Input className="mt-1.5" value={partyName} onChange={(e) => setPartyName(e.target.value)} maxLength={150} placeholder={partyKind === 'customer' ? 'or type a name (walk-in)' : 'or type a name'} aria-label={`${partyLabel} name`} />}
            </Field>
          )}
          {partyLabel && !partyKind && <Field label={partyLabel}><Input value={partyName} onChange={(e) => setPartyName(e.target.value)} maxLength={150} /></Field>}
          <Field label="Reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Invoice, challan, order no." maxLength={100} /></Field>
        </div>
        {docType === 'production' && (
          <div className="mt-4 grid gap-3 rounded-lg border bg-muted/30 p-3 sm:grid-cols-[1fr_9rem_auto] sm:items-end">
            <Field label="Recipe">
              <Select value={recipeId} onValueChange={setRecipeId} placeholder={recipes.data?.length ? 'Choose recipe…' : 'No recipes yet'}
                options={(recipes.data ?? []).filter((r) => r.isActive).map((r) => ({ value: r.id, label: r.name, hint: `makes ${qty(r.outputQty)} ${byId.get(r.outputItemId)?.units.find((u) => u.unitId === r.outputUnitId)?.code ?? ''} ${byId.get(r.outputItemId)?.name ?? ''}` }))} />
            </Field>
            <Field label={`Quantity to make${recipe ? ` (${byId.get(recipe.outputItemId)?.units.find((u) => u.unitId === recipe.outputUnitId)?.code ?? ''})` : ''}`}>
              <Input inputMode="decimal" value={makeQty} onChange={(e) => setMakeQty(e.target.value)} className="tabular" />
            </Field>
            <Button variant="outline" onClick={() => void fillFromRecipe()} disabled={!recipe || !num(makeQty)}><Factory /> Fill from recipe</Button>
          </div>
        )}
      </Card>

      <Card className="mt-4">
        <div className="flex items-center justify-between border-b px-4 py-3 sm:px-5">
          <div className="font-medium">Items</div>
          <div className="text-xs text-muted-foreground">{filled.length} line{filled.length === 1 ? '' : 's'}</div>
        </div>
        {lines.length === 0 && <EmptyState title="No lines yet" description={docType === 'production' ? 'Choose a recipe and fill from it, or add lines yourself.' : undefined} />}
        <ul className="divide-y">
          {lines.map((l, i) => (
            <LineEditor key={l.key} n={i + 1} line={l} docType={docType} purpose={purpose} item={byId.get(l.itemId)} items={items} warehouseId={warehouseId}
              available={onHand.get(l.itemId)} onChange={(p) => setLine(l.key, p)} onRemove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
          ))}
        </ul>
        <div className="flex flex-wrap gap-2 border-t px-4 py-3 sm:px-5">
          {docType === 'adjustment' || docType === 'production' ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blank(docType === 'production' ? 'out' : 'in')])}><Plus /> {docType === 'production' ? 'Add component' : 'Add stock'}</Button>
              <Button variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blank(docType === 'production' ? 'in' : 'out')])} disabled={docType === 'production' && lines.some((l) => l.direction === 'in')}>
                <Plus /> {docType === 'production' ? 'Add finished item' : 'Remove stock'}
              </Button>
            </>
          ) : <Button variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blank(lineDirection(docType, {}))])}><Plus /> Add item</Button>}
        </div>
      </Card>

      <Card className="mt-4 p-4 sm:p-5">
        <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Notes"><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></Field>
            {docType === 'production' && <Field label="Extra cost" hint="Labour, gas, power… added to the finished goods' cost."><Input inputMode="decimal" value={extraCost} onChange={(e) => setExtraCost(e.target.value)} className="tabular" placeholder="0.00" /></Field>}
          </div>
          <div className="flex flex-col items-stretch gap-3 md:items-end">
            {(docType === 'receipt' || docType === 'opening') && <div className="text-right"><div className="text-xs text-muted-foreground">Total value</div><div className="text-xl font-semibold tabular">{qty(inValue, 2)}</div></div>}
            {docType !== 'receipt' && docType !== 'opening' && <p className="max-w-xs text-right text-xs text-muted-foreground">Value is worked out from the cost of the batches used when you post.</p>}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => save(false)} loading={busy} disabled={!filled.length}>Save draft</Button>
              {canPost && <Button onClick={() => save(true)} loading={busy} disabled={!filled.length}>Save &amp; post</Button>}
            </div>
          </div>
        </div>
      </Card>
    </>
  );
}

function LineEditor({ n, line: l, docType, purpose, item, items, warehouseId, available, onChange, onRemove }: {
  n: number; line: Line; docType: DocType; purpose: IssuePurpose; item: Item | undefined; items: Item[]; warehouseId: string; available: string | undefined;
  onChange: (p: Partial<Line>) => void; onRemove: () => void;
}) {
  const unit = item?.units.find((u) => u.unitId === l.unitId);
  const q = num(l.qty);
  const baseQty = q && unit ? q.times(unit.factor) : null;
  const pick = (it: Item) => onChange({ itemId: it.id, unitId: (l.direction === 'in' ? it.purchaseUnitId : it.salesUnitId) ?? it.baseUnitId, batchNo: '', lotId: '', serials: [], expiryDate: '' });
  const tag: ReactNode = docType === 'adjustment' || docType === 'production'
    ? (
      <button type="button" disabled={docType === 'production'} onClick={() => onChange({ direction: l.direction === 'in' ? 'out' : 'in', lotId: '', serials: [] })}
        className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', l.direction === 'in' ? 'bg-success/15 text-success' : 'bg-destructive/10 text-destructive')}>
        {l.direction === 'in' ? <ArrowDownToLine className="size-3" /> : <ArrowUpFromLine className="size-3" />}
        {docType === 'production' ? (l.direction === 'in' ? 'Makes' : 'Uses') : l.direction === 'in' ? 'Add' : 'Remove'}
      </button>
    ) : null;
  const short = l.direction === 'out' && baseQty && available !== undefined && baseQty.gt(available);
  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="grid gap-2 md:grid-cols-[1.5rem_minmax(0,1fr)_8rem_7rem_9rem_2rem] md:items-start">
        <span className="hidden pt-2.5 text-sm text-muted-foreground md:block">{n}</span>
        <div className="min-w-0">
          <ItemPicker items={items} value={l.itemId} onChange={pick} allowMadeOnSale={docType === 'issue'} />
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {tag}
            {item?.stockMode === 'made_on_sale' && <Badge tone="primary">Made when sold: its recipe goes out</Badge>}
            {item && item.stockMode === 'stocked' && <span>In {l.direction === 'out' || docType === 'transfer' ? 'this store' : 'stock'}: <span className={cn('tabular', short && 'font-medium text-destructive')}>{qty(available ?? 0)} {item.baseUnitCode}</span></span>}
            {item?.tracking === 'batch' && <Badge tone="outline">Batch</Badge>}
            {item?.tracking === 'serial' && <Badge tone="outline">Serial</Badge>}
            {item?.hasExpiry && <Badge tone="warning">Expiry</Badge>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 md:contents">
          <div>
            <Input inputMode="decimal" value={l.qty} onChange={(e) => onChange({ qty: e.target.value })} placeholder="Qty" className="text-right tabular" aria-label="Quantity" />
            {baseQty && unit && !unit.isBase && <div className="mt-1 text-right text-xs text-muted-foreground tabular">= {qty(baseQty, 6)} {item?.baseUnitCode}</div>}
          </div>
          <Select value={l.unitId} onValueChange={(v) => onChange({ unitId: v })} options={(item?.units ?? []).map((u) => ({ value: u.unitId, label: u.code, hint: u.isBase ? 'stock unit' : `= ${qty(u.factor, 6)} ${item?.baseUnitCode}` }))} placeholder="unit" />
        </div>
        {l.direction === 'in' && docType !== 'production' ? (
          <div>
            <Input inputMode="decimal" value={l.rate} onChange={(e) => onChange({ rate: e.target.value })} placeholder={docType === 'adjustment' ? 'Avg cost' : 'Cost / unit'} className="text-right tabular" aria-label="Cost per unit" />
            {q && num(l.rate) && <div className="mt-1 text-right text-xs text-muted-foreground tabular">{qty(q.times(num(l.rate)!), 2)}</div>}
          </div>
        ) : docType === 'issue' && purpose === 'sale' ? (
          <Input inputMode="decimal" value={l.price} onChange={(e) => onChange({ price: e.target.value })} placeholder="Price / unit" className="text-right tabular" aria-label="Selling price per unit" />
        ) : <div className="hidden md:block" />}
        <Button variant="ghost" size="icon-sm" aria-label={`Remove line ${n}`} onClick={onRemove} className="hidden md:inline-flex md:mt-1.5"><Trash2 /></Button>
      </div>
      {item && (item.tracking !== 'none' || item.hasExpiry) && (
        <div className="mt-2 md:ml-8">
          {l.direction === 'in'
            ? <InDetails line={l} item={item} baseQty={baseQty} onChange={onChange} />
            : <OutDetails line={l} item={item} warehouseId={warehouseId} baseQty={baseQty} allowExpired={docType !== 'issue' || purpose === 'damage' || purpose === 'return'} onChange={onChange} />}
        </div>
      )}
      <Button variant="ghost" size="sm" onClick={onRemove} className="mt-1 text-muted-foreground md:hidden"><Trash2 /> Remove</Button>
    </li>
  );
}

/** Batch, expiry and serial numbers for stock coming in. */
function InDetails({ line: l, item, baseQty, onChange }: { line: Line; item: Item; baseQty: Decimal | null; onChange: (p: Partial<Line>) => void }) {
  const [text, setText] = useState(l.serials.join('\n'));
  const need = baseQty?.isInteger() ? baseQty.toNumber() : null;
  return (
    <div className="grid gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-3">
      {item.tracking === 'batch' && <Field label="Batch / lot no." required><Input value={l.batchNo} onChange={(e) => onChange({ batchNo: e.target.value })} /></Field>}
      {item.hasExpiry && <Field label="Mfg. date"><DateInput value={l.mfgDate} onChange={(v) => onChange({ mfgDate: v })} className="sm:w-full" /></Field>}
      {item.hasExpiry && (
        <Field label="Expiry date" required={!item.shelfLifeDays} hint={item.shelfLifeDays ? `Blank = ${l.mfgDate ? 'mfg. date' : 'document date'} + ${item.shelfLifeDays} days` : undefined}>
          <DateInput value={l.expiryDate} onChange={(v) => onChange({ expiryDate: v })} className="sm:w-full" />
        </Field>
      )}
      {item.tracking === 'serial' && (
        <div className="sm:col-span-3">
          <Field label={`Serial numbers (${l.serials.length}${need !== null ? ` of ${need}` : ''})`} hint="One per line, or separated by commas. A scanner that ends with Enter works.">
            <Textarea rows={3} value={text} onChange={(e) => { setText(e.target.value); onChange({ serials: e.target.value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) }); }}
              aria-invalid={need !== null && l.serials.length > 0 && l.serials.length !== need} className="font-mono text-sm" />
          </Field>
        </div>
      )}
    </div>
  );
}

/** Which batch, lot or serials leave; default is earliest expiry first. */
function OutDetails({ line: l, item, warehouseId, baseQty, allowExpired, onChange }: {
  line: Line; item: Item; warehouseId: string; baseQty: Decimal | null; allowExpired: boolean; onChange: (p: Partial<Line>) => void;
}) {
  const lots = useLots({ itemId: item.id, warehouseId }, !!warehouseId);
  const [scan, setScan] = useState('');
  const list = lots.data ?? [];
  const day = today();
  const expired = (e: string | null) => !!e && e < day;
  if (item.tracking === 'serial') {
    const inStock = list.filter((x) => x.serialNo && !l.serials.includes(x.serialNo));
    const add = (s: string) => {
      const hit = list.find((x) => x.serialNo?.toLowerCase() === s.trim().toLowerCase());
      if (!hit) { toast.error(`Serial ${s} is not in stock in this store`); return; }
      if (expired(hit.expiryDate) && !allowExpired) { toast.error(`Serial ${s} has expired`); return; }
      if (!l.serials.includes(hit.serialNo!)) onChange({ serials: [...l.serials, hit.serialNo!] });
    };
    const need = baseQty?.isInteger() ? baseQty.toNumber() : null;
    return (
      <div className="rounded-lg bg-muted/40 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <ScanLine className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input value={scan} onChange={(e) => setScan(e.target.value)} placeholder="Scan or type a serial, Enter" className="pl-8 font-mono text-sm"
              list={`serials-${l.key}`} onKeyDown={(e) => { if (e.key === 'Enter' && scan.trim()) { e.preventDefault(); add(scan); setScan(''); } }} />
            <datalist id={`serials-${l.key}`}>{inStock.slice(0, 200).map((x) => <option key={x.id} value={x.serialNo!} />)}</datalist>
          </div>
          <span className={cn('text-xs', need !== null && l.serials.length !== need ? 'text-destructive' : 'text-muted-foreground')}>
            {l.serials.length}{need !== null ? ` of ${need}` : ''} picked · {inStock.length} more in stock
          </span>
        </div>
        {l.serials.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {l.serials.map((s) => (
              <span key={s} className="inline-flex items-center gap-1 rounded-full border bg-card px-2 py-0.5 font-mono text-xs">
                {s}<button type="button" aria-label={`Remove ${s}`} onClick={() => onChange({ serials: l.serials.filter((x) => x !== s) })}><X className="size-3" /></button>
              </span>
            ))}
          </div>
        )}
      </div>
    );
  }
  const options = [
    { value: '_auto', label: 'Automatic: earliest expiry first', hint: allowExpired ? undefined : 'Skips expired batches' },
    ...list.map((x) => ({
      value: x.id,
      label: `${x.batchNo ?? 'No batch'} · ${qty(x.qtyLeft)} ${x.baseUnitCode}`,
      hint: [x.expiryDate ? `${expired(x.expiryDate) ? 'EXPIRED' : 'exp.'} ${x.expiryDate}` : null, `received ${x.receivedDate}`].filter(Boolean).join(' · '),
    })),
  ];
  const chosen = list.find((x) => x.id === l.lotId);
  return (
    <div className="grid gap-2 rounded-lg bg-muted/40 p-3 sm:grid-cols-[minmax(0,22rem)_1fr] sm:items-center">
      <Select value={l.lotId || '_auto'} onValueChange={(v) => onChange({ lotId: v === '_auto' ? '' : v, batchNo: '' })} options={options} />
      <span className="text-xs text-muted-foreground">
        {chosen ? (expired(chosen.expiryDate) && !allowExpired ? <span className="text-destructive">This batch has expired: choose Damage as the reason, or another batch.</span> : `Takes from batch ${chosen.batchNo ?? '—'} only.`)
          : `${list.length} batch${list.length === 1 ? '' : 'es'} in this store${list.some((x) => expired(x.expiryDate)) ? `, ${list.filter((x) => expired(x.expiryDate)).length} expired` : ''}.`}
      </span>
    </div>
  );
}
