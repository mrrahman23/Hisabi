import { Target } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, DialogContent, DialogFooter, Field, Input } from '@/components/ui';
import { money } from '@/features/accounting/shared';
import { useSales, useSalesGoal, useSetSalesGoal } from './api';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * This month's register sales so far (after returns), measured against the month's goal when one is set, else last month's total.
 */
export function useMonthSales(enabled = true) {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const prevStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const prevEnd = new Date(today.getFullYear(), today.getMonth(), 0);
  const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  const month = iso(start).slice(0, 7);
  // amounts net of returns (what the sales page shows); the count is of sales only
  const cur = useSales({ from: iso(start), to: iso(today), limit: 1 });
  const curSales = useSales({ from: iso(start), to: iso(today), kind: 'sale', limit: 1 });
  const prev = useSales({ from: iso(prevStart), to: iso(prevEnd), limit: 1 });
  const goal = useSalesGoal(month, enabled);
  const now = Number(cur.data?.amount ?? 0), last = Number(prev.data?.amount ?? 0);
  const goalAmount = goal.data?.amount ? Number(goal.data.amount) : null;
  const target = goalAmount ?? (last > 0 ? last : null);
  return {
    ready: !!cur.data && !!curSales.data && !!prev.data && !goal.isPending,
    month, monthName: start.toLocaleDateString('en-GB', { month: 'long' }), prevName: prevStart.toLocaleDateString('en-GB', { month: 'long' }),
    now, count: curSales.data?.total ?? 0, amountText: cur.data?.amount ?? '0', last, goal: goalAmount, target,
    against: goalAmount !== null ? ('goal' as const) : target !== null ? ('last' as const) : null,
    share: target ? now / target : 0,
    daysLeft: end.getDate() - today.getDate(),
  };
}

/** Set or clear the month's sales goal. */
export function GoalDialog({ month, monthName, current, suggest, onClose }: { month: string; monthName: string; current: number | null; suggest?: number; onClose: () => void }) {
  const save = useSetSalesGoal();
  const [v, setV] = useState(current ? String(current) : suggest ? String(Math.round(suggest)) : '');
  const ok = /^\d{1,15}(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Sales goal for ${monthName}`} description="Register sales for the whole business. The dashboard and the sales page measure the month against it.">
        <Field label="Goal" hint={suggest ? `Last month: ${money(suggest.toFixed(2))}` : undefined}>
          <Input inputMode="decimal" value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. 500000" autoFocus className="tabular" />
        </Field>
        <DialogFooter>
          {current !== null && <Button variant="ghost" className="sm:mr-auto" loading={save.isPending} onClick={() => save.mutate({ month, amount: null }, { onSuccess: onClose })}>Clear goal</Button>}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!ok} loading={save.isPending} onClick={() => save.mutate({ month, amount: v.trim() }, { onSuccess: onClose })}><Target /> Save goal</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
