import { useQuery } from '@tanstack/react-query';
import Decimal from 'decimal.js';
import {
  ArrowLeft, Banknote, Camera, ChevronDown, ChevronUp, CloudOff, Ellipsis, FileClock, Folder, Loader2, LogOut, Minus, PauseCircle, Plus, Printer, RefreshCw, ScanLine, Search, Star, Store, Trash2, Undo2, UserRound, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { useCan } from '@/auth/session';
import { cameraScanSupported, CameraScanner } from '@/components/scanner';
import {
  Badge, Button, Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, ErrorState, Input, Skeleton,
} from '@/components/ui';
import { PartyPicker } from '@/features/parties/PartyPicker';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { Bootstrap, CatalogItem, RegisterRow } from '../api';
import { kv, receipts } from './db';
import { CashDialog, CloseShiftDialog, HeldDialog, OpenShiftDialog, PayDialog, ReceiptsDialog, ReturnDialog, shiftReportHtml, VariantDialog } from './dialogs';
import { printHtml, printReceipt, type ReceiptData } from './receipt';
import { flush, useSyncState } from './sync';
import { type SaleData, type Till, useTill } from './useTill';

const D = (v: Decimal.Value | null | undefined) => new Decimal(v || 0);
const money = (v: Decimal.Value) => formatMoney(v);

/* ================================================================ register picker */

/** Choose the till to sell on. The list is kept on the device so it opens offline too. */
export function PosRegistersPage() {
  const q = useQuery({
    queryKey: ['sales', 'registers', 'pos'],
    queryFn: async () => {
      try {
        const rows = await api<RegisterRow[]>('/v1/sales/registers', { keepSession: true });
        await kv.set('registers', rows);
        return rows;
      } catch (err) {
        const kept = await kv.get<RegisterRow[]>('registers');
        if (kept) return kept;
        throw err;
      }
    },
    retry: false,
  });
  const mine = (q.data ?? []).filter((r) => r.canUse);
  return (
    <div className="min-h-dvh bg-muted/40 p-4 sm:p-8">
      <div className="mx-auto max-w-3xl">
        <div className="mb-6 flex items-center gap-3">
          <Button asChild variant="ghost" size="icon" aria-label="Back to Hisabi"><Link to="/"><ArrowLeft /></Link></Button>
          <h1 className="text-2xl font-semibold">Point of sale</h1>
        </div>
        {q.isPending ? <Skeleton className="h-32" /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !mine.length ? (
          <EmptyState icon={<Store />} title="No register for you" description="A manager adds registers (tills) in Sales › Registers and gives you the Cashier role for the shop." />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {mine.map((r) => (
              <Link key={r.id} to={`/pos/${r.id}`} className="rounded-xl border bg-card p-5 shadow-sm transition-colors hover:border-primary">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-lg font-semibold">{r.name}</div>
                    <div className="text-sm text-muted-foreground">{r.code} · {r.warehouseName}</div>
                  </div>
                  {r.openShift ? <Badge tone="success">Open · {r.openShift.number}</Badge> : <Badge>Closed</Badge>}
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ================================================================ the till */

export function TillPage() {
  const { registerId = '' } = useParams();
  const till = useTill(registerId);
  const navigate = useNavigate();
  if (till.loading && !till.boot) {
    return <div className="flex h-dvh items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>;
  }
  if (!till.boot) {
    return (
      <div className="mx-auto max-w-md pt-24">
        <ErrorState error={till.loadError ?? new Error('This register has not been opened on this device yet; connect once to load it.')} onRetry={() => void till.reload()} />
        <div className="text-center"><Button variant="link" onClick={() => navigate('/pos')}>Choose another register</Button></div>
      </div>
    );
  }
  return <Till till={till} />;
}

function Till({ till }: { till: Till }) {
  const navigate = useNavigate();
  const canReturn = useCan('sales.sale:return');
  const register = till.register!;
  const [dialog, setDialog] = useState<null | 'pay' | 'cash' | 'close' | 'return' | 'held' | 'receipts'>(null);
  const [product, setProduct] = useState<CatalogItem | null>(null);
  const [last, setLast] = useState<ReceiptData | null>(null);
  const [closedShift, setClosedShift] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const done = (r: ReceiptData) => {
    setDialog(null);
    setLast(r);
    printReceipt(r);
    searchRef.current?.focus();
  };

  // F2 search, F4 hold, F9 pay
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialog) return;
      if (e.key === 'F2') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'F4') { e.preventDefault(); void till.hold(); }
      if (e.key === 'F9' && till.cart.lines.length) { e.preventDefault(); setDialog('pay'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, till]);

  const pick = useCallback((it: CatalogItem, opts?: { unitId?: string | null; qty?: string | null }) => {
    if (it.hasVariants) setProduct(it);
    else till.addItem(it, opts);
  }, [till]);

  if (!till.shift) {
    return (
      <div className="flex h-dvh flex-col bg-muted/40">
        <TopBar till={till} onMenu={() => undefined} minimal />
        {closedShift ? <ShiftClosed shiftId={closedShift} onNew={() => setClosedShift(null)} /> : <OpenShiftDialog till={till} />}
      </div>
    );
  }

  const ready = till.cart.lines.length > 0 && till.cart.lines.every((l) => D(l.qty).gt(0) && l.price !== '');
  return (
    <div className="flex h-dvh flex-col bg-muted/40">
      <TopBar till={till} onMenu={(d) => setDialog(d)} canReturn={canReturn} onExit={() => navigate('/pos')} />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] md:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] xl:grid-cols-[minmax(0,1fr)_minmax(380px,440px)]">
        <Catalog till={till} onPick={pick} searchRef={searchRef} soldTick={last?.number ?? ''} />
        <CartPanel till={till} onPay={() => setDialog('pay')} ready={ready} last={last} className="hidden md:flex" />
      </div>
      <PhoneBill till={till} onPay={() => setDialog('pay')} ready={ready} last={last} />
      <VariantDialog product={product} variants={product ? till.boot!.catalog.items.filter((i) => i.parentId === product.id) : []}
        onPick={(v) => { till.addItem(v); setProduct(null); searchRef.current?.focus(); }} onClose={() => setProduct(null)} />
      <PayDialog till={till} open={dialog === 'pay'} onClose={() => setDialog(null)} onDone={done} />
      <CashDialog till={till} open={dialog === 'cash'} onClose={() => setDialog(null)} />
      <CloseShiftDialog till={till} open={dialog === 'close'} onClose={() => setDialog(null)} onClosed={(id) => { setDialog(null); setClosedShift(id); }} />
      {canReturn && <ReturnDialog till={till} open={dialog === 'return'} onClose={() => setDialog(null)} onDone={done} />}
      <HeldDialog till={till} open={dialog === 'held'} onClose={() => setDialog(null)} />
      <ReceiptsDialog registerId={register.id} open={dialog === 'receipts'} onClose={() => setDialog(null)} />
    </div>
  );
}

/* ---------------------------------------------------------------- top bar */

function TopBar({ till, onMenu, minimal, canReturn, onExit }: {
  till: Till; onMenu: (d: 'cash' | 'close' | 'return' | 'held' | 'receipts') => void; minimal?: boolean; canReturn?: boolean; onExit?: () => void;
}) {
  const sync = useSyncState();
  const navigate = useNavigate();
  const r = till.register!;
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card px-2 sm:px-4">
      <Button variant="ghost" size="icon" aria-label="Registers" onClick={() => (onExit ?? (() => navigate('/pos')))()}><ArrowLeft /></Button>
      <div className="min-w-0">
        <div className="truncate font-semibold leading-tight">{r.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          {[r.code, r.warehouseName !== r.name ? r.warehouseName : null, till.shift ? `Shift ${till.shift.number ?? '(new)'}` : null].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-1">
        <button type="button" onClick={() => void flush()} title={sync.error ?? undefined}
          className={cn('flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium',
            sync.needsSignIn ? 'bg-destructive/12 text-destructive' : !sync.online ? 'bg-warning/20' : sync.pending ? 'bg-accent text-accent-foreground' : 'bg-success/15 text-success')}>
          {sync.syncing ? <Loader2 className="size-3.5 animate-spin" /> : !sync.online ? <CloudOff className="size-3.5" /> : <RefreshCw className="size-3.5" />}
          {sync.needsSignIn ? 'Sign in to send' : !sync.online ? `Offline${sync.pending ? ` · ${sync.pending} to send` : ''}` : sync.pending ? `${sync.pending} to send` : 'All sent'}
        </button>
        {sync.rejected > 0 && <Badge tone="danger" title="Refused by the server; a manager sees them in Sales › Shifts">{sync.rejected} refused</Badge>}
        {!till.fresh && <Badge tone="warning" title="Prices and stock as of the last time the till was online">Saved catalog</Badge>}
        {!minimal && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Till menu"><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => onMenu('held')}><PauseCircle /> Held bills ({till.held.length})</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onMenu('receipts')}><FileClock /> Receipts on this till</DropdownMenuItem>
              {canReturn && <DropdownMenuItem onSelect={() => onMenu('return')}><Undo2 /> Return goods</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => onMenu('cash')}><Banknote /> Cash in or out</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void till.reload()}><RefreshCw /> Reload prices and stock</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive onSelect={() => onMenu('close')}><LogOut /> Close shift</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </header>
  );
}

/* ---------------------------------------------------------------- catalog */

type Cat = Bootstrap['catalog']['categories'][number];
const POPULAR = '__popular';

function Catalog({ till, onPick, searchRef, soldTick }: {
  till: Till; onPick: (it: CatalogItem, o?: { unitId?: string | null; qty?: string | null }) => void; searchRef: React.RefObject<HTMLInputElement | null>; soldTick: string;
}) {
  const { catalog } = till.boot!;
  const [search, setSearch] = useState('');
  /** Row one picks a category (or Popular), row two one of its sub-categories. */
  const [cat, setCat] = useState<string | null>(null);
  const [sub, setSub] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [popular, setPopular] = useState<string[]>([]);

  // what this till sells most, from the receipts kept on the device (works offline)
  const registerId = till.register!.id;
  useEffect(() => {
    let live = true;
    void receipts.recent(registerId, 300).then((rs) => {
      const n = new Map<string, number>();
      for (const r of rs) {
        const d = r.data as SaleData | undefined;
        if (d?.kind !== 'sale') continue;
        for (const l of d.lines) n.set(l.itemId, (n.get(l.itemId) ?? 0) + 1);
      }
      if (live) setPopular([...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([id]) => id));
    });
    return () => { live = false; };
  }, [registerId, soldTick]);

  const variantsOf = useMemo(() => {
    const m = new Map<string, CatalogItem[]>();
    for (const i of catalog.items) if (i.parentId) m.set(i.parentId, [...(m.get(i.parentId) ?? []), i]);
    return m;
  }, [catalog.items]);
  const kids = useMemo(() => {
    const k = new Map<string | null, Cat[]>();
    for (const c of catalog.categories) k.set(c.parentId, [...(k.get(c.parentId) ?? []), c]);
    return k;
  }, [catalog.categories]);
  const under = useCallback((id: string) => {
    const out = new Set<string>();
    const walk = (x: string) => { out.add(x); (kids.get(x) ?? []).forEach((c) => walk(c.id)); };
    walk(id);
    return out;
  }, [kids]);
  // the tiles show what this till sells. A till with its own categories shows everything in them, including
  // ask-price services such as alterations; otherwise, items with a price (a product, when one of its sizes
  // has one). Raw materials and other companies' goods stay out of the way, though a scan still finds them.
  const menu = till.register!.categoryIds;
  const priced = useMemo(() => {
    if (menu.length) {
      const onMenu = menu.reduce((s, c) => { under(c).forEach((x) => s.add(x)); return s; }, new Set<string>());
      const ids = new Set(catalog.items.filter((i) => !i.parentId && i.categoryId && onMenu.has(i.categoryId)).map((i) => i.id));
      return ids.size ? ids : null;
    }
    const ids = new Set(catalog.items.filter((i) => i.salePrice !== null && !i.hasVariants).map((i) => i.parentId ?? i.id));
    return ids.size ? ids : null;
  }, [catalog.items, menu, under]);
  const sellable = useCallback((i: CatalogItem) => !i.parentId && (!priced || priced.has(i.id)), [priced]);
  /** How many sellable items sit in each category (and below it). */
  const counts = useMemo(() => {
    const parent = new Map(catalog.categories.map((c) => [c.id, c.parentId]));
    const out = new Map<string, number>();
    for (const i of catalog.items) {
      if (!sellable(i)) continue;
      for (let c = i.categoryId; c; c = parent.get(c) ?? null) out.set(c, (out.get(c) ?? 0) + 1);
    }
    return out;
  }, [catalog, sellable]);
  const childrenOf = useCallback((id: string | null) => (kids.get(id) ?? []).filter((c) => counts.has(c.id)).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name)), [kids, counts]);
  const tops = childrenOf(null);
  const byCat = useMemo(() => new Map(catalog.categories.map((c) => [c.id, c])), [catalog.categories]);
  const colorOf = (it: CatalogItem) => {
    for (let c = it.categoryId; c; c = byCat.get(c)?.parentId ?? null) { const col = byCat.get(c)?.color; if (col) return col; }
    return null;
  };

  /** What is on the bill already, per tile (a product counts its sizes). */
  const inCart = useMemo(() => {
    const m = new Map<string, Decimal>();
    for (const l of till.cart.lines) {
      const it = till.items.get(l.itemId);
      for (const id of [l.itemId, it?.parentId].filter((x): x is string => !!x)) m.set(id, (m.get(id) ?? D(0)).plus(l.qty || 0));
    }
    return m;
  }, [till.cart.lines, till.items]);

  const subs = cat && cat !== POPULAR ? childrenOf(cat) : [];
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (s) return catalog.items.filter((i) => i.name.toLowerCase().includes(s) || i.code.toLowerCase().includes(s) || i.barcode === search.trim()).slice(0, 200);
    if (cat === POPULAR) {
      const byId = new Map(catalog.items.map((i) => [i.id, i]));
      return [...new Set(popular.map((id) => { const it = byId.get(id); return it?.parentId ? byId.get(it.parentId) : it; }).filter((x): x is CatalogItem => !!x))];
    }
    // a category shows everything filed under it; a sub-category narrows that down
    const inCat = sub ? under(sub) : cat ? under(cat) : null;
    return catalog.items.filter((i) => sellable(i) && (!inCat || (i.categoryId !== null && inCat.has(i.categoryId)))).slice(0, 300);
  }, [catalog.items, search, cat, sub, under, sellable, popular]);

  /** A scanned or typed code: barcode (one unit, or a pack), else the item code. */
  const scan = (raw: string) => {
    const code = raw.trim();
    if (!code) return false;
    const lc = code.toLowerCase();
    for (const it of catalog.items) {
      if (it.barcode === code) { onPick(it); return true; }
      const extra = it.barcodes.find((b) => b.barcode === code);
      if (extra) { onPick(it, { unitId: extra.unitId, qty: extra.qty }); return true; }
    }
    const byCode = catalog.items.find((i) => i.code.toLowerCase() === lc);
    if (byCode) { onPick(byCode); return true; }
    return false;
  };
  const onEnter = () => {
    if (scan(search)) { setSearch(''); return; }
    if (shown.length === 1) { onPick(shown[0]!); setSearch(''); return; }
    if (!shown.length) toast.error(`Nothing found for ${search.trim()}`);
  };
  const pickCat = (id: string | null) => { setCat(id); setSub(null); setSearch(''); };
  const hasPopular = popular.length >= 4;

  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 pb-24 md:pb-3">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" />
            <Input ref={searchRef} autoFocus className="h-12 pl-10 text-base" placeholder="Scan a barcode, or type a name or code (F2)" value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); onEnter(); }
                // Esc clears the search, then the sub-category, then the category
                if (e.key === 'Escape') { if (search) setSearch(''); else if (sub) setSub(null); else setCat(null); }
              }} />
            {search && <button type="button" aria-label="Clear the search" className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:bg-muted" onClick={() => setSearch('')}><X className="size-4" /></button>}
          </div>
          {cameraScanSupported() && <Button variant="outline" size="icon" className="size-12" aria-label="Scan with the camera" onClick={() => setCamera(true)}><Camera /></Button>}
        </div>
        {camera && <CameraScanner keepOpen onCode={(c) => { if (!scan(c)) toast.error(`Not found: ${c}`); }} onClose={() => setCamera(false)} />}
        {search ? (
          <p className="text-sm text-muted-foreground">{shown.length ? `${shown.length} found in all items for “${search.trim()}”; Enter adds the only match` : ''}</p>
        ) : tops.length > 0 && (
          <div className="-mx-3 shrink-0 space-y-2 border-b px-3 pb-3">
            {/* row 1: categories */}
            <div role="tablist" aria-label="Categories" className="flex gap-2 overflow-x-auto pb-1">
              <CatButton active={!cat} onClick={() => pickCat(null)} icon={<Folder className="size-4" />}>All</CatButton>
              {hasPopular && <CatButton active={cat === POPULAR} onClick={() => pickCat(POPULAR)} icon={<Star className="size-4" />}>Popular</CatButton>}
              {tops.map((c) => <CatButton key={c.id} active={cat === c.id} color={c.color} onClick={() => pickCat(c.id)}>{c.name}</CatButton>)}
            </div>
            {/* row 2: its sub-categories, when it has any */}
            {subs.length > 0 && (
              <div role="tablist" aria-label="Sub-categories" className="flex gap-2 overflow-x-auto pb-1">
                <SubButton active={!sub} onClick={() => setSub(null)}>All {byCat.get(cat!)?.name}</SubButton>
                {subs.map((c) => <SubButton key={c.id} active={sub === c.id} onClick={() => setSub(c.id)} count={counts.get(c.id)}>{c.name}</SubButton>)}
              </div>
            )}
          </div>
        )}
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2.5 overflow-y-auto pb-2 xl:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]">
          {shown.map((it) => {
            const vs = variantsOf.get(it.id);
            const stock = it.hasVariants ? (vs ?? []).reduce((t, v) => t.plus(v.onHand ?? 0), D(0)) : it.onHand === null ? null : D(it.onHand);
            const prices = it.hasVariants ? (vs ?? []).map((v) => v.salePrice).filter((p): p is string => p !== null).map(D) : [];
            const price = it.hasVariants ? (prices.length ? `${prices.some((p) => !p.eq(prices[0]!)) ? 'from ' : ''}${money(Decimal.min(...prices))}` : '') : it.salePrice !== null ? money(it.salePrice) : null;
            const color = colorOf(it);
            const qty = inCart.get(it.id);
            const unit = it.units.find((u) => u.unitId === (it.salesUnitId ?? it.baseUnitId));
            const left = stock && unit ? stock.div(unit.factor || 1).toDecimalPlaces(1, Decimal.ROUND_DOWN) : stock;
            const out = stock !== null && stock.lte(0);
            return (
              <button key={it.id} type="button" onClick={() => onPick(it)}
                aria-label={`${it.name}${price ? `, ${price}` : ''}${qty ? `, ${qty.toString()} on the bill` : ''}`}
                className={cn('relative flex min-h-28 flex-col overflow-hidden rounded-xl border bg-card p-3 pt-3.5 text-left shadow-xs transition hover:border-primary hover:shadow-sm active:scale-[0.97]',
                  qty && 'border-primary ring-1 ring-primary', out && 'opacity-55')}>
                <span aria-hidden className="absolute inset-x-0 top-0 h-1.5" style={{ background: color ?? 'var(--color-border)' }} />
                {qty && <span className="absolute top-2 right-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground tabular-nums">{qty.toDecimalPlaces(2).toString()}</span>}
                <span className={cn('line-clamp-2 text-[15px] leading-snug font-medium', qty && 'pr-7')}>{it.name}</span>
                {it.variantLabel && !it.hasVariants && !it.name.includes(it.variantLabel) && <span className="text-xs text-muted-foreground">{it.variantLabel}</span>}
                {it.hasVariants && <span className="text-xs text-muted-foreground">{vs?.length ?? 0} sizes / colours</span>}
                <span className="mt-auto flex items-end justify-between gap-1 pt-2">
                  {price ? <span className="text-base font-semibold tabular-nums">{price}</span> : <span className="text-sm font-medium text-warning">Ask price</span>}
                  {left !== null && (
                    <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums', out ? 'bg-destructive/12 text-destructive' : left.lte(5) ? 'bg-warning/20 text-foreground' : 'text-muted-foreground')}>
                      {out ? 'Out' : `${left.toString()} left`}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          {!shown.length && <p className="col-span-full p-6 text-center text-sm text-muted-foreground">{search ? 'Nothing matches. Check the spelling, or scan the barcode.' : 'Nothing to sell here yet.'}</p>}
        </div>
      </div>
    </section>
  );
}

/** Row one: a category, in its colour. */
function CatButton({ active, color, icon, onClick, children }: { active: boolean; color?: string | null; icon?: React.ReactNode; onClick: () => void; children: React.ReactNode }) {
  const c = color ?? 'var(--color-primary)';
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={cn('flex h-12 shrink-0 items-center gap-2 rounded-xl border-2 px-4 text-[15px] font-semibold whitespace-nowrap transition-colors', active ? 'text-white shadow-sm' : 'bg-card hover:bg-muted')}
      style={active ? { background: c, borderColor: c } : { borderColor: `color-mix(in oklab, ${c} 35%, transparent)` }}>
      {icon ?? <span className="size-3 rounded-full" style={{ background: active ? 'white' : c }} />}{children}
    </button>
  );
}

/** Row two: a sub-category of the chosen one. */
function SubButton({ active, count, onClick, children }: { active: boolean; count?: number; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={cn('flex h-10 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-medium whitespace-nowrap', active ? 'border-foreground bg-foreground text-background' : 'bg-card hover:bg-muted')}>
      {children}{count !== undefined && <span className={cn('text-xs tabular-nums', active ? 'opacity-70' : 'text-muted-foreground')}>{count}</span>}
    </button>
  );
}

/* ---------------------------------------------------------------- the bill */

function CartPanel({ till, onPay, ready, last, className }: { till: Till; onPay: () => void; ready: boolean; last: ReceiptData | null; className?: string }) {
  const { cart, priced, items, register } = till;
  const [customer, setCustomer] = useState(false);
  const [discount, setDiscount] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const listEnd = useRef<HTMLLIElement>(null);
  const count = cart.lines.length;
  // a new line scrolls into view; one without a price opens to type it
  useEffect(() => { listEnd.current?.scrollIntoView({ block: 'nearest' }); }, [count]);
  // a line without a price opens to type it, and stays open while it is typed
  const unpriced = cart.lines.find((l) => l.price === '')?.key ?? null;
  useEffect(() => { if (unpriced) setPicked(unpriced); }, [unpriced]);
  const open = picked ?? unpriced;
  const maxPct = D(register?.maxDiscountPct);
  const overLimit = priced && D(priced.gross).gt(0) && D(priced.discount).gt(D(priced.gross).times(maxPct).div(100).plus('0.005'));
  const pieces = cart.lines.reduce((t, l) => t.plus(l.qty || 0), D(0));
  return (
    <aside className={cn('min-h-0 flex-col border-l bg-card', className)}>
      <div className="flex items-center gap-1 border-b p-2">
        <Button variant={cart.partyId || cart.customerName ? 'secondary' : 'ghost'} className="min-w-0 flex-1 justify-start" onClick={() => setCustomer(true)}>
          <UserRound /> <span className="truncate">{cart.partyName || cart.customerName || 'Walk-in customer'}</span>
        </Button>
        <Button variant="ghost" disabled={!count} onClick={() => void till.hold()} title="Put this bill aside and start another (F4)"><PauseCircle /> Hold</Button>
        <ConfirmClear disabled={!count} onClear={till.clear} />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {cart.lines.map((l) => {
          const it = items.get(l.itemId);
          const unit = it?.units.find((u) => u.unitId === l.unitId);
          const isOpen = open === l.key;
          const short = it?.onHand != null && D(it.onHand).lt(D(l.qty || 0).times(unit?.factor ?? 1));
          const minus = () => (D(l.qty).lte(1) ? till.removeLine(l.key) : till.updateLine(l.key, { qty: D(l.qty).minus(1).toString() }));
          return (
            <li key={l.key} className={cn('border-b', isOpen && 'bg-muted/50')}>
              <div className="flex items-center gap-2 px-3 py-2.5">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setPicked(isOpen ? null : l.key)} aria-expanded={isOpen} title="Change the price or give a discount">
                  <div className="line-clamp-2 font-medium leading-snug">{it?.name ?? l.itemId}{it?.variantLabel && !it.name.includes(it.variantLabel) ? <span className="font-normal text-muted-foreground"> · {it.variantLabel}</span> : null}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {l.price === '' ? <span className="font-medium text-warning">Type the price</span> : <>{money(l.price)} / {unit?.code}</>}
                    {!D(l.discount || 0).isZero() && <span className="text-success"> · −{money(l.discount)}</span>}
                    {short && <span className="text-destructive"> · only {D(it!.onHand).toString()} here</span>}
                  </div>
                </button>
                <div className="flex items-center rounded-lg border bg-card">
                  <button type="button" aria-label={D(l.qty).lte(1) ? `Remove ${it?.name}` : 'One less'} onClick={minus} className="flex size-9 items-center justify-center rounded-l-lg hover:bg-muted">
                    {D(l.qty).lte(1) ? <Trash2 className="size-4 text-muted-foreground" /> : <Minus className="size-4" />}
                  </button>
                  <input className="h-9 w-11 bg-transparent text-center text-sm font-semibold tabular-nums outline-none" inputMode="decimal" value={l.qty} aria-label={`Quantity of ${it?.name}`}
                    onChange={(e) => /^\d*\.?\d{0,3}$/.test(e.target.value) && till.updateLine(l.key, { qty: e.target.value })} onFocus={(e) => e.target.select()} />
                  <button type="button" aria-label="One more" onClick={() => till.updateLine(l.key, { qty: D(l.qty || 0).plus(1).toString() })} className="flex size-9 items-center justify-center rounded-r-lg hover:bg-muted"><Plus className="size-4" /></button>
                </div>
                <span className="w-20 text-right font-semibold tabular-nums">{l.price !== '' ? money(D(l.qty || 0).times(l.price).minus(l.discount || 0).toFixed(2)) : ''}</span>
              </div>
              {isOpen && (
                <div className="flex flex-wrap items-end gap-2 px-3 pb-3">
                  <label className="flex flex-col text-xs text-muted-foreground">Price / {unit?.code}
                    <Input autoFocus={l.price === ''} className={cn('mt-1 h-10 w-28 text-right tabular-nums', l.price === '' && 'border-warning')} inputMode="decimal" value={l.price}
                      onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && till.updateLine(l.key, { price: e.target.value })} />
                  </label>
                  <label className="flex flex-col text-xs text-muted-foreground">Discount
                    <Input className="mt-1 h-10 w-24 text-right tabular-nums" inputMode="decimal" value={D(l.discount).isZero() ? '' : l.discount} placeholder="0"
                      onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && till.updateLine(l.key, { discount: e.target.value || '0' })} />
                  </label>
                  <Button variant="ghost" className="ml-auto text-destructive" onClick={() => { till.removeLine(l.key); setPicked(null); }}><Trash2 /> Remove</Button>
                  {l.price !== '' && <Button variant="outline" onClick={() => setPicked(null)}>Done</Button>}
                </div>
              )}
            </li>
          );
        })}
        <li ref={listEnd} />
        {!count && (
          <li className="flex flex-col items-center p-8 text-center text-sm text-muted-foreground">
            <ScanLine className="mb-2 size-10 opacity-40" />
            <span className="font-medium text-foreground">No items yet</span>
            Tap an item or scan a barcode.
            {till.held.length > 0 && <span className="mt-2">{till.held.length} bill{till.held.length === 1 ? '' : 's'} on hold (menu › Held bills)</span>}
            {last && (
              <div className="mt-5 w-full rounded-lg bg-muted p-3 text-left text-foreground">
                <div className="text-xs text-muted-foreground">Last sale {last.number}</div>
                <div className="flex items-center justify-between"><span className="font-semibold">{money(last.due)}</span>{D(last.change).gt(0) && <span>Change <b className="text-lg">{money(last.change)}</b></span>}</div>
                <Button variant="link" size="sm" className="px-0" onClick={() => printReceipt(last)}><Printer /> Print again</Button>
              </div>
            )}
          </li>
        )}
      </ul>
      {priced && count > 0 && (
        <div className="space-y-1 border-t px-3 py-2.5 text-sm">
          <Row label={`Subtotal · ${pieces.toDecimalPlaces(3).toString()} item${pieces.eq(1) ? '' : 's'}`} value={priced.gross} />
          <div className="flex items-center justify-between">
            <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => setDiscount(true)}>{D(priced.discount).isZero() ? '+ Add discount' : 'Discount'}</button>
            {!D(priced.discount).isZero() && <span className={cn('tabular-nums', overLimit ? 'text-destructive' : 'text-success')}>−{money(priced.discount)}</span>}
          </div>
          {overLimit && <p className="text-xs text-destructive">More than {maxPct.toString()}% off: needs a manager's sign-in, or the sale will be refused.</p>}
          {!D(priced.serviceCharge).isZero() && <Row label={`Service charge ${register!.serviceChargePct}%`} value={priced.serviceCharge} />}
          {!D(priced.vat).isZero() && <Row label={register!.pricesIncludeVat ? 'VAT (included)' : 'VAT'} value={priced.vat} />}
          {!D(priced.rounding).isZero() && <Row label="Rounding" value={priced.rounding} />}
        </div>
      )}
      <div className="border-t p-3">
        <Button size="lg" className="h-16 w-full justify-between px-5 text-lg" disabled={!ready} onClick={onPay}>
          <span className="flex items-center gap-2"><Banknote className="size-5" /> Pay <kbd className="rounded bg-primary-foreground/15 px-1.5 text-xs font-normal">F9</kbd></span>
          <span className="text-2xl font-semibold tabular-nums">{priced && count ? money(priced.due) : ''}</span>
        </Button>
        {count > 0 && !ready && <p className="mt-1.5 text-center text-xs text-warning">Type the price of every item to take payment.</p>}
      </div>
      <CustomerDialog till={till} open={customer} onClose={() => setCustomer(false)} />
      <DiscountDialog till={till} open={discount} onClose={() => setDiscount(false)} />
    </aside>
  );
}

/** Clearing a bill asks first: a stray tap shouldn't lose it. */
function ConfirmClear({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 3000); return () => clearTimeout(t); }, [sure]);
  return sure
    ? <Button variant="destructive" onClick={() => { onClear(); setSure(false); }}>Clear bill?</Button>
    : <Button variant="ghost" size="icon" aria-label="Clear the bill" disabled={disabled} onClick={() => setSure(true)}><Trash2 /></Button>;
}

/** Phones: the items take the screen; the bill is a bar at the bottom that opens full screen. */
function PhoneBill({ till, onPay, ready, last }: { till: Till; onPay: () => void; ready: boolean; last: ReceiptData | null }) {
  const [open, setOpen] = useState(false);
  const count = till.cart.lines.reduce((t, l) => t.plus(l.qty || 0), D(0));
  const due = till.priced && till.cart.lines.length ? money(till.priced.due) : null;
  return (
    <>
      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t bg-card p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_12px_rgb(0_0_0/0.06)] md:hidden">
        <button type="button" onClick={() => setOpen(true)} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted">
          <span className="flex h-9 min-w-9 items-center justify-center rounded-full bg-primary/12 px-2 text-sm font-bold text-primary tabular-nums">{count.toDecimalPlaces(2).toString()}</span>
          <span className="min-w-0"><span className="block text-sm font-medium">View bill</span><span className="block truncate text-xs text-muted-foreground">{till.cart.partyName || till.cart.customerName || 'Walk-in customer'}</span></span>
          <ChevronUp className="ml-auto size-4 text-muted-foreground" />
        </button>
        <Button size="lg" className="h-12 px-5 text-base" disabled={!ready} onClick={onPay}>Pay {due}</Button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 flex flex-col bg-card md:hidden" role="dialog" aria-label="The bill">
          <div className="flex h-12 items-center border-b px-2">
            <Button variant="ghost" onClick={() => setOpen(false)}><ChevronDown /> Back to items</Button>
          </div>
          <CartPanel till={till} onPay={() => { setOpen(false); onPay(); }} ready={ready} last={last} className="flex flex-1 border-l-0" />
        </div>
      )}
    </>
  );
}

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-center justify-between"><span className="text-muted-foreground">{label}</span><span className="tabular-nums">{money(value)}</span></div>
);

function CustomerDialog({ till, open, onClose }: { till: Till; open: boolean; onClose: () => void }) {
  const { cart, setCart } = till;
  const online = useSyncState().online;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Customer" description="A saved customer (needed to sell on account), or just a name and phone for the receipt">
        <div className="space-y-3">
          {online ? (
            <PartyPicker kind="customer" value={cart.partyId} onChange={(id, p) => setCart((c) => ({ ...c, partyId: id, partyName: p?.name ?? null, customerPhone: c.customerPhone || p?.phone || '' }))} />
          ) : <p className="text-xs text-muted-foreground">Offline: saved customers can be picked when the till is back online.</p>}
          <Input placeholder="Name on the receipt" value={cart.customerName} onChange={(e) => setCart((c) => ({ ...c, customerName: e.target.value }))} maxLength={120} />
          <Input placeholder="Phone" inputMode="tel" value={cart.customerPhone} onChange={(e) => setCart((c) => ({ ...c, customerPhone: e.target.value }))} maxLength={30} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setCart((c) => ({ ...c, partyId: null, partyName: null, customerName: '', customerPhone: '' })); onClose(); }}>Walk-in</Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DiscountDialog({ till, open, onClose }: { till: Till; open: boolean; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [pct, setPct] = useState(false);
  useEffect(() => { if (open) { setValue(D(till.cart.discount).isZero() ? '' : till.cart.discount); setPct(false); } }, [open]);
  const base = till.priced ? D(till.priced.gross).minus(till.priced.discount).plus(till.cart.discount || 0) : D(0);
  const amount = pct ? base.times(value || 0).div(100).toDecimalPlaces(2) : D(value || 0);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Discount on the bill" description={`Up to ${till.register?.maxDiscountPct}% without a manager`}>
        <div className="flex gap-2">
          <Input autoFocus inputMode="decimal" className="text-lg" value={value} onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setValue(e.target.value)} />
          <Button variant={pct ? 'outline' : 'default'} onClick={() => setPct(false)}>Amount</Button>
          <Button variant={pct ? 'default' : 'outline'} onClick={() => setPct(true)}>%</Button>
        </div>
        {pct && <p className="mt-2 text-sm text-muted-foreground">= {money(amount)}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => { till.setCart((c) => ({ ...c, discount: '0' })); onClose(); }}>No discount</Button>
          <Button onClick={() => { till.setCart((c) => ({ ...c, discount: Decimal.min(amount, base).toFixed(2) })); onClose(); }}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- after closing */

function ShiftClosed({ shiftId, onNew }: { shiftId: string; onNew: () => void }) {
  const sync = useSyncState();
  const [busy, setBusy] = useState(false);
  const z = async () => {
    setBusy(true);
    try {
      await flush();
      printHtml(shiftReportHtml(await api(`/v1/sales/shifts/${shiftId}`, { keepSession: true })));
    } catch { toast.error('The Z-report needs a connection; print it later from Sales › Shifts.'); } finally { setBusy(false); }
  };
  return (
    <div className="mx-auto mt-16 w-full max-w-sm rounded-xl border bg-card p-6 text-center shadow-sm">
      <h2 className="text-lg font-semibold">Shift closed</h2>
      <p className="mt-1 text-sm text-muted-foreground">{sync.pending ? `${sync.pending} item(s) still to send; keep the till on until they go.` : 'Everything has been sent.'}</p>
      <div className="mt-4 flex flex-col gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void z()}><Printer /> Print Z-report</Button>
        <Button onClick={onNew}>Open a new shift</Button>
      </div>
    </div>
  );
}
