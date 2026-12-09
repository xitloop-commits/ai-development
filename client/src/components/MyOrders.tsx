/**
 * MyOrders — the "My orders" centre screen (T200, agreed with Partha 2026-12-09).
 *
 * Every BUY order on the main Dhan account today is its own line — never
 * averaged with other orders of the same strike — in the order placed.
 * Live profit per line, its own charges, net. Closed lines stay, greyed.
 *
 * Selling (all via the trade engine, server/executor/lineExit.ts):
 *   - Exit on a line: market sell of that whole line, one click, no confirm.
 *   - Tick boxes + "Exit selected": same-contract lines go as ONE sell.
 *   - Clicking a line ticks it + every LATER open line on the same side
 *     (CE / PE) that is not in loss. "Auto-tick winners" (off by default)
 *     ticks lines with net > 0; a line you untick by hand stays unticked.
 * Sells placed outside this screen close the oldest line first (server rule).
 */
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { useFeedSubscriptions, type SubscribeInstrument } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { clickSelect, lineMoney, openAverages, winners, type LedgerLine, type LineMoney } from '@shared/orderLedger';

const inr = (n: number, sign = true) =>
  `${sign && n > 0 ? '+' : n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const px = (n: number | null | undefined) => (n == null || !(n > 0) ? '—' : `₹${n.toFixed(2)}`);
const pct = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`;
const tone = (n: number) => (n > 0 ? 'text-bullish' : n < 0 ? 'text-bearish' : 'text-muted-foreground');
const istTime = (ms: number | null) =>
  ms == null ? '' : new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });

const COLS = '2rem 2.25rem 5.5rem minmax(12rem,1fr) 4rem 5.5rem 6rem 6.5rem 5.5rem 6rem 5rem 5rem 6rem 7rem 4.5rem';
const HEAD = ['', '#', 'Time', 'Contract', 'Lots', 'Bought', 'Avg (strike)', 'Invested', 'Now / Sold', 'Profit', 'Profit %', 'Charges', 'Net', 'Status', ''];

export function MyOrders() {
  const ledgerQuery = trpc.myOrders.ledger.useQuery(undefined, { refetchInterval: 1000, refetchOnWindowFocus: false });
  const exitMutation = trpc.myOrders.exitLines.useMutation();
  const lines = (ledgerQuery.data?.lines ?? []) as LedgerLine[];
  const openLines = useMemo(() => lines.filter((l) => l.status === 'OPEN'), [lines]);
  const avgs = useMemo(() => openAverages(lines), [lines]);

  // ── Live prices for open lines ──
  const openSig = Array.from(new Set(openLines.map((l) => `${l.exchange}:${l.securityId}`))).sort().join(',');
  const contracts = useMemo<SubscribeInstrument[]>(
    () => (openSig ? openSig.split(',') : []).map((k) => {
      const [exchange, securityId] = k.split(':');
      return { exchange, securityId, mode: 'ticker' as const };
    }),
    [openSig],
  );
  useFeedSubscriptions(contracts);
  const tickVersion = useTicksVersion(useMemo(() => (openSig ? openSig.split(',') : []), [openSig]), 250);

  const money = useMemo(() => {
    const m = new Map<string, LineMoney & { ltp: number | null }>();
    for (const l of lines) {
      const ltp = l.status === 'OPEN' ? getTickFromStore(l.exchange, l.securityId)?.ltp ?? null : null;
      m.set(l.id, { ...lineMoney(l, ltp), ltp });
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, tickVersion]);
  const netOf = useCallback((l: LedgerLine) => money.get(l.id)?.net ?? 0, [money]);

  // ── Selection: hand ticks, hand unticks, optional auto-tick winners ──
  const [autoTick, setAutoTick] = useState(false);
  const [manualOn, setManualOn] = useState<Set<string>>(new Set());
  const [manualOff, setManualOff] = useState<Set<string>>(new Set());
  const selected = useMemo(() => {
    const openIds = new Set(openLines.map((l) => l.id));
    const s = new Set<string>();
    if (autoTick) for (const id of winners(openLines, netOf)) if (!manualOff.has(id)) s.add(id);
    manualOn.forEach((id) => s.add(id));
    return Array.from(s).filter((id) => openIds.has(id));
  }, [openLines, autoTick, manualOn, manualOff, netOf]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggleLine = (id: string) => {
    if (selectedSet.has(id)) {
      setManualOn((p) => { const n = new Set(p); n.delete(id); return n; });
      setManualOff((p) => new Set(p).add(id));
      return;
    }
    const ids = clickSelect(lines, id, netOf);
    setManualOn((p) => { const n = new Set(p); ids.forEach((x) => n.add(x)); return n; });
    setManualOff((p) => { const n = new Set(p); ids.forEach((x) => n.delete(x)); return n; });
  };
  const allTicked = openLines.length > 0 && openLines.every((l) => selectedSet.has(l.id));
  const toggleAll = () => {
    if (allTicked) {
      setManualOn(new Set());
      setManualOff(new Set(openLines.map((l) => l.id)));
    } else {
      setManualOn(new Set(openLines.map((l) => l.id)));
      setManualOff(new Set());
    }
  };

  // ── Exit ──
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const exit = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy((p) => { const n = new Set(p); ids.forEach((x) => n.add(x)); return n; });
    try {
      const r = await exitMutation.mutateAsync({ lineIds: ids });
      for (const s of r.sent) toast.success(`Sold ${s.contract} · ${s.lines} line${s.lines > 1 ? 's' : ''} (order ${s.orderId})`);
      for (const e of r.engineExits) toast.success(`Sold ${e.contract} (via trade engine)`);
      for (const f of r.failed) toast.error(`Sell FAILED ${f.contract}: ${f.error}`);
      if (r.skipped.length) toast.message(`${r.skipped.length} line(s) already closed — skipped`);
      setManualOn((p) => { const n = new Set(p); ids.forEach((x) => n.delete(x)); return n; });
    } catch (e: any) {
      toast.error(`Sell not sent: ${e?.message ?? e}`);
    } finally {
      setBusy((p) => { const n = new Set(p); ids.forEach((x) => n.delete(x)); return n; });
      void ledgerQuery.refetch();
    }
  };

  // ── Totals ──
  const totals = useMemo(() => {
    let booked = 0, running = 0, charges = 0, openInvested = 0;
    for (const l of lines) {
      const m = money.get(l.id)!;
      const bookedPart = l.sellPrice != null ? (l.sellPrice - l.buyPrice) * l.soldQty : 0;
      booked += bookedPart;
      running += m.profit - bookedPart;
      charges += m.charges;
      if (l.status === 'OPEN') openInvested += l.buyPrice * (l.qty - l.soldQty);
    }
    const runningPct = openInvested > 0 ? (running / openInvested) * 100 : 0;
    return { booked, running, charges, net: booked + running - charges, openInvested, runningPct };
  }, [lines, money]);
  const selNow = selected.reduce((s, id) => s + (money.get(id)?.net ?? 0), 0);

  const err = ledgerQuery.data?.error ?? (ledgerQuery.isError ? 'server not reachable' : null);

  return (
    <div data-testid="my-orders" className="h-full w-full flex flex-col overflow-hidden bg-background">
      {/* Today's totals + controls */}
      <div className="flex items-center gap-5 shrink-0 border-b border-border bg-secondary/20 px-3 py-2 text-[0.75rem] tabular-nums">
        <span className="font-bold tracking-wider text-info-cyan uppercase text-[0.625rem]">Today</span>
        <span>Open <b>{openLines.length}</b></span>
        <span>Closed <b>{lines.length - openLines.length}</b></span>
        <span>Booked <b className={tone(totals.booked)}>{inr(totals.booked)}</b></span>
        <span>Invested (open) <b>{inr(totals.openInvested, false)}</b></span>
        <span>Running <b className={tone(totals.running)}>{inr(totals.running)}</b> <b className={tone(totals.runningPct)}>{pct(totals.runningPct)}</b></span>
        <span>Charges <b>{inr(totals.charges, false)}</b></span>
        <span>NET <b className={`text-[0.875rem] ${tone(totals.net)}`}>{inr(totals.net)}</b></span>
        <div className="flex-1" />
        <label className="flex items-center gap-1.5 cursor-pointer select-none text-[0.6875rem]">
          <input data-testid="auto-tick" type="checkbox" checked={autoTick} onChange={(e) => setAutoTick(e.target.checked)} />
          Auto-tick winners
        </label>
        <button
          data-testid="exit-selected"
          disabled={!selected.length || busy.size > 0}
          onClick={() => exit(selected)}
          className="rounded px-3 py-1 text-[0.6875rem] font-bold bg-bearish text-white disabled:opacity-40"
        >
          Exit selected ({selected.length}) · <span className="tabular-nums">{inr(selNow)}</span> now
        </button>
      </div>
      {err && (
        <div className="shrink-0 bg-bearish/15 text-bearish px-3 py-1 text-[0.6875rem]">Can't read today's orders from Dhan: {err}</div>
      )}
      {!!ledgerQuery.data?.unmatchedSellQty && (
        <div className="shrink-0 bg-warning-amber/15 text-warning-amber px-3 py-1 text-[0.6875rem]">
          {ledgerQuery.data.unmatchedSellQty} units were sold with no open line to close (sold more than bought).
        </div>
      )}

      {/* Header */}
      <div
        className="grid shrink-0 h-7 items-center border-b border-border text-[0.5625rem] uppercase tracking-wider text-muted-foreground overflow-y-scroll [scrollbar-color:transparent_transparent]"
        style={{ gridTemplateColumns: COLS }}
      >
        <div className="flex justify-center">
          <input data-testid="tick-all" type="checkbox" checked={allTicked} disabled={!openLines.length} onChange={toggleAll} />
        </div>
        {HEAD.slice(1).map((h, i) => (
          <div key={i} className={i >= 3 && i <= 11 ? 'text-right pr-3' : 'pl-1'}>{h}</div>
        ))}
      </div>

      {/* Lines */}
      <div data-testid="order-lines" className="flex-1 min-h-0 overflow-y-scroll">
        {lines.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[0.75rem] text-muted-foreground">
            {ledgerQuery.isLoading ? 'Loading today’s orders…' : 'No option orders today yet.'}
          </div>
        ) : (
          lines.map((l, i) => {
            const m = money.get(l.id)!;
            const open = l.status === 'OPEN';
            const lot = l.contract.lotSize || 1;
            const lots = l.qty / lot;
            const left = (l.qty - l.soldQty) / lot;
            const ticked = selectedSet.has(l.id);
            const tip = l.chargesBreakdown.map((b) => `${b.name}: ₹${b.amount.toFixed(2)}`).join('\n');
            const n = 'text-right pr-3 tabular-nums whitespace-nowrap';
            return (
              <div
                key={l.id}
                data-line={l.id}
                data-status={l.status}
                data-ticked={ticked || undefined}
                onClick={() => open && toggleLine(l.id)}
                className={`grid items-center h-8 border-b border-border/40 text-[0.75rem] ${
                  open ? 'cursor-pointer hover:bg-secondary/30' : 'opacity-45'
                } ${ticked ? 'bg-info-cyan/[0.08]' : ''}`}
                style={{ gridTemplateColumns: COLS }}
              >
                <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                  {open && <input type="checkbox" checked={ticked} onChange={() => toggleLine(l.id)} />}
                </div>
                <div className="pl-1 text-muted-foreground tabular-nums">{i + 1}</div>
                <div className="pl-1 tabular-nums text-muted-foreground">{istTime(l.buyTime)}</div>
                <div className={`pl-1 font-semibold whitespace-nowrap ${l.contract.optionType === 'CE' ? 'text-bullish' : 'text-bearish'}`}>
                  {l.contract.label}
                </div>
                <div className={n}>{open && left !== lots ? `${left} of ${lots}` : lots}</div>
                <div className={n}>{px(l.buyPrice)}</div>
                <div data-avg className={`${n} text-warning-amber`} title="Average buy price of the open lines of this strike">
                  {open ? px(avgs.get(l.securityId)) : '—'}
                </div>
                <div data-invested className={n}>{inr(m.invested, false)}</div>
                <div className={n}>{open ? px(m.ltp) : px(l.sellPrice)}</div>
                <div className={`${n} ${tone(m.profit)}`}>{inr(m.profit)}</div>
                <div data-pct className={`${n} ${tone(m.profitPct)}`}>{pct(m.profitPct)}</div>
                <div className={`${n} text-muted-foreground`} title={tip}>{inr(m.charges, false)}</div>
                <div className={`${n} font-bold ${tone(m.net)}`}>{inr(m.net)}</div>
                <div className="pl-1 text-[0.625rem] font-bold tracking-wider whitespace-nowrap">
                  {open ? <span className="text-info-cyan">OPEN</span> : <span>CLOSED {istTime(l.closedAt).slice(0, 5)}</span>}
                </div>
                <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                  {open && (
                    <button
                      data-testid={`exit-${l.id}`}
                      disabled={busy.has(l.id)}
                      onClick={() => exit([l.id])}
                      className="rounded px-2 py-0.5 text-[0.625rem] font-bold bg-bearish/90 text-white disabled:opacity-40"
                    >
                      {busy.has(l.id) ? '…' : 'Exit'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default MyOrders;
