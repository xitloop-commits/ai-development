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
import { unitsOf } from '@shared/unitsPerQty';

const inr = (n: number, sign = true) =>
  `${sign && n > 0 ? '+' : n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
const px = (n: number | null | undefined) => (n == null || !(n > 0) ? '—' : `₹${n.toFixed(2)}`);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (d: string) => { const [, m, dd] = d.split('-'); return `${dd} ${MON[Number(m) - 1]}`; };

/** Summary row of one contract: totals of its lines (live money). */
function groupMoney(ls: LedgerLine[], money: Map<string, LineMoney>) {
  let qty = 0, openQty = 0, invested = 0, profit = 0, charges = 0, buyValue = 0;
  for (const l of ls) {
    const m = money.get(l.id)!;
    qty += l.qty;
    if (l.status === 'OPEN') openQty += l.qty - l.soldQty;
    invested += m.invested;
    profit += m.profit;
    charges += m.charges;
    buyValue += l.buyPrice * l.qty * unitsOf(l.contract);
  }
  return {
    qty, openQty, invested, profit, charges,
    net: profit - charges,
    profitPct: invested > 0 ? (profit / invested) * 100 : 0,
    // Points per unit across the group = profit ÷ qty (bigger lines weigh more).
    points: qty > 0 ? profit / qty : 0,
    avgBuy: qty > 0 ? buyValue / qty : 0,
  };
}

const pts = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}`;
const pct = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(2)}%`;
const tone = (n: number) => (n > 0 ? 'text-bullish' : n < 0 ? 'text-bearish' : 'text-muted-foreground');
const istTime = (ms: number | null) =>
  ms == null ? '' : new Date(ms).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });

// ── OI bar behind each contract's summary row (Partha 2026-12-10) ──
// Calls green from the LEFT, puts red from the RIGHT. Light = OI held since the
// open, solid = added today, grey stripes = left today, white tick = opening OI.
const fmtOI = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e7 ? `${(a / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(1)} L` : a >= 1e3 ? `${(a / 1e3).toFixed(1)} K` : `${a}`;
  return n < 0 ? `−${s}` : s;
};
function oiTitle(v: { oi: number; openOI: number } | undefined): string | undefined {
  if (!v) return undefined;
  const chg = v.oi - v.openOI;
  const p = v.openOI > 0 ? ` (${chg >= 0 ? '+' : '−'}${Math.abs((chg / v.openOI) * 100).toFixed(0)}%)` : '';
  return `OI ${fmtOI(v.oi)} · ${chg >= 0 ? '+' : ''}${fmtOI(chg)} today${p}`;
}
function OiBar({ side, oi, scale }: { side: 'ce' | 'pe'; oi?: { oi: number; openOI: number }; scale: number }) {
  if (!oi || !(scale > 0)) return null;
  const w = (n: number) => `${Math.max(0, Math.min(100, (n / scale) * 100)).toFixed(2)}%`;
  const lo = Math.min(oi.oi, oi.openOI);
  const hi = Math.max(oi.oi, oi.openOI);
  const added = oi.oi > oi.openOI;
  const from = side === 'ce' ? 'left' : 'right';
  const held = side === 'ce' ? 'bg-bullish/20' : 'bg-bearish/20';
  const solid = side === 'ce' ? 'bg-bullish/45' : 'bg-bearish/45';
  return (
    <div data-oi-bar={side} className="absolute inset-0 -z-10 pointer-events-none overflow-hidden">
      <div data-oi-held className={`absolute inset-y-0 ${held}`} style={{ [from]: 0, width: w(lo) }} />
      {hi > lo && (
        <div
          data-oi-change={added ? 'added' : 'left'}
          className={`absolute inset-y-0 ${added ? solid : 'oi-cut opacity-70'}`}
          style={{ [from]: w(lo), width: w(hi - lo) }}
        />
      )}
      {oi.openOI > 0 && <div className="absolute inset-y-0 w-[2px] bg-foreground/60" style={{ [from]: w(oi.openOI) }} />}
    </div>
  );
}

// Partha 2026-12-10: Bought, Charges and Status columns removed; "Now / Sold" renamed "Price".
// Bought shows on hover over Price; the charges breakdown on hover over Net.
const COLS = '2rem 2.25rem 5rem minmax(11rem,1fr) 4.5rem 6rem 6.5rem 6rem 5rem 6.5rem 5.5rem 7rem 5.5rem';
const HEAD = ['', '#', 'Time', 'Contract', 'Lots', 'Avg (strike)', 'Invested', 'Price', 'Points', 'Profit', 'Profit %', 'Net', ''];

export function MyOrders() {
  // ── Day tabs (Partha 2026-12-10): today is live; earlier days are a record ──
  const daysQuery = trpc.myOrders.days.useQuery(undefined, { refetchInterval: 60_000, refetchOnWindowFocus: false });
  const days = daysQuery.data ?? [];
  const today = days[0];
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const live = !pickedDay || pickedDay === today;
  const ledgerQuery = trpc.myOrders.ledger.useQuery(live ? undefined : { day: pickedDay! }, {
    refetchInterval: live ? 1000 : false,
    refetchOnWindowFocus: false,
  });
  const exitMutation = trpc.myOrders.exitLines.useMutation();
  const lines = (ledgerQuery.data?.lines ?? []) as LedgerLine[];
  const openLines = useMemo(() => lines.filter((l) => l.status === 'OPEN'), [lines]);
  const avgs = useMemo(() => openAverages(lines), [lines]);

  // ── Live feed for today's contracts: price (open lines) + OI (summary bars) ──
  // 'full' mode carries OI and yesterday's OI (Partha 2026-12-10: OI bar per contract).
  const feedSig = live ? Array.from(new Set(lines.map((l) => `${l.exchange}:${l.securityId}`))).sort().join(',') : '';
  const contracts = useMemo<SubscribeInstrument[]>(
    () => (feedSig ? feedSig.split(',') : []).map((k) => {
      const [exchange, securityId] = k.split(':');
      return { exchange, securityId, mode: 'full' as const };
    }),
    [feedSig],
  );
  useFeedSubscriptions(contracts);
  const tickVersion = useTicksVersion(useMemo(() => (feedSig ? feedSig.split(',') : []), [feedSig]), 250);

  // OI now vs at the open, per contract; bars share one scale = biggest OI on screen.
  const oiByContract = useMemo(() => {
    const m = new Map<string, { oi: number; openOI: number }>();
    if (!live) return m;
    for (const l of lines) {
      if (m.has(l.securityId)) continue;
      const t = getTickFromStore(l.exchange, l.securityId);
      if (t && t.oi > 0) m.set(l.securityId, { oi: t.oi, openOI: t.prevOI > 0 ? t.prevOI : t.oi });
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, tickVersion, live]);
  const oiScale = useMemo(() => {
    let mx = 0;
    oiByContract.forEach((v) => { mx = Math.max(mx, v.oi, v.openOI); });
    return mx;
  }, [oiByContract]);

  const money = useMemo(() => {
    const m = new Map<string, LineMoney & { ltp: number | null }>();
    for (const l of lines) {
      const ltp = live && l.status === 'OPEN' ? getTickFromStore(l.exchange, l.securityId)?.ltp ?? null : null;
      m.set(l.id, { ...lineMoney(l, ltp), ltp });
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, tickVersion, live]);
  const netOf = useCallback((l: LedgerLine) => money.get(l.id)?.net ?? 0, [money]);

  // ── Selection: hand ticks, hand unticks, optional auto-tick winners ──
  const [autoTick, setAutoTick] = useState(false);
  const [manualOn, setManualOn] = useState<Set<string>>(new Set());
  const [manualOff, setManualOff] = useState<Set<string>>(new Set());
  const selected = useMemo(() => {
    if (!live) return [] as string[];
    const openIds = new Set(openLines.map((l) => l.id));
    const s = new Set<string>();
    if (autoTick) for (const id of winners(openLines, netOf)) if (!manualOff.has(id)) s.add(id);
    manualOn.forEach((id) => s.add(id));
    return Array.from(s).filter((id) => openIds.has(id));
  }, [openLines, autoTick, manualOn, manualOff, netOf, live]);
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
      if (l.status === 'OPEN') openInvested += l.buyPrice * (l.qty - l.soldQty) * unitsOf(l.contract);
    }
    const runningPct = openInvested > 0 ? (running / openInvested) * 100 : 0;
    return { booked, running, charges, net: booked + running - charges, openInvested, runningPct };
  }, [lines, money]);
  const selNow = selected.reduce((s, id) => s + (money.get(id)?.net ?? 0), 0);

  // ── Groups: one per contract, ordered by its first order (Partha 2026-12-10) ──
  const groups = useMemo(() => {
    const by = new Map<string, LedgerLine[]>();
    for (const l of lines) by.set(l.securityId, [...(by.get(l.securityId) ?? []), l]);
    return Array.from(by.entries()).map(([securityId, ls]) => ({ securityId, lines: ls }));
  }, [lines]);
  const seq = useMemo(() => new Map(lines.map((l, i) => [l.id, i + 1])), [lines]);
  // Collapse per contract: a fully-sold contract starts collapsed (Partha 2026-12-10);
  // once the user clicks ▼/▶ their choice sticks for that contract.
  const [collapsed, setCollapsed] = useState<Map<string, boolean>>(new Map());
  const toggleGroup = (ls: LedgerLine[]) => {
    const open = ls.filter((l) => l.status === 'OPEN').map((l) => l.id);
    if (!open.length) return;
    const all = open.every((id) => selectedSet.has(id));
    setManualOn((p) => { const n = new Set(p); open.forEach((id) => (all ? n.delete(id) : n.add(id))); return n; });
    setManualOff((p) => { const n = new Set(p); open.forEach((id) => (all ? n.add(id) : n.delete(id))); return n; });
  };

  const err = ledgerQuery.data?.error ?? (ledgerQuery.isError ? 'server not reachable' : null);

  return (
    <div data-testid="my-orders" className="h-full w-full flex flex-col overflow-hidden bg-background">
      {/* Day tabs */}
      <div className="flex items-stretch h-8 shrink-0 border-b border-border overflow-x-auto">
        {days.map((d, i) => {
          const active = (pickedDay ?? today) === d;
          return (
            <button
              key={d}
              data-day={d}
              onClick={() => setPickedDay(i === 0 ? null : d)}
              className={`px-3 flex items-center gap-1 text-[0.6875rem] tabular-nums border-r border-border whitespace-nowrap ${
                active ? 'bg-secondary/60 text-foreground font-bold' : 'text-muted-foreground hover:text-foreground hover:bg-secondary/30'
              }`}
            >
              {dayLabel(d)}
              {i === 0 && <span className="text-[0.5625rem] text-warning-amber uppercase">today</span>}
            </button>
          );
        })}
      </div>

      {/* Day totals + controls */}
      <div className="flex items-center gap-5 shrink-0 border-b border-border bg-secondary/20 px-3 py-2 text-[0.75rem] tabular-nums">
        <span className="font-bold tracking-wider text-info-cyan uppercase text-[0.625rem]">{live ? 'Today' : dayLabel(pickedDay!)}</span>
        <span>Open <b>{openLines.length}</b></span>
        <span>Closed <b>{lines.length - openLines.length}</b></span>
        <span>Booked <b className={tone(totals.booked)}>{inr(totals.booked)}</b></span>
        <span>Invested (open) <b>{inr(totals.openInvested, false)}</b></span>
        <span>Running <b className={tone(totals.running)}>{inr(totals.running)}</b> <b className={tone(totals.runningPct)}>{pct(totals.runningPct)}</b></span>
        <span>Charges <b>{inr(totals.charges, false)}</b></span>
        <span>NET <b className={`text-[0.875rem] ${tone(totals.net)}`}>{inr(totals.net)}</b></span>
        <div className="flex-1" />
        {live && (<>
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
        </>)}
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
          {live && <input data-testid="tick-all" type="checkbox" checked={allTicked} disabled={!openLines.length} onChange={toggleAll} />}
        </div>
        {HEAD.slice(1).map((h, i) => (
          <div key={i} className={i >= 3 && i <= 11 ? 'text-right pr-3' : 'pl-1'}>{h}</div>
        ))}
      </div>

      {/* Lines */}
      <div data-testid="order-lines" className="flex-1 min-h-0 overflow-y-scroll">
        {lines.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[0.75rem] text-muted-foreground">
            {ledgerQuery.isLoading ? 'Loading orders…' : live ? 'No option orders today yet.' : 'No orders saved for this day.'}
          </div>
        ) : (
          groups.map((g) => {
            const gm = groupMoney(g.lines, money);
            const lot = g.lines[0].contract.lotSize || 1;
            const gOpen = g.lines.filter((l) => l.status === 'OPEN');
            const gTicked = gOpen.length > 0 && gOpen.every((l) => selectedSet.has(l.id));
            const isCollapsed = collapsed.get(g.securityId) ?? gOpen.length === 0;
            const avg = avgs.get(g.securityId) ?? gm.avgBuy;
            const n = 'text-right pr-3 tabular-nums whitespace-nowrap';
            const c = g.lines[0].contract;
            return (
              <div key={g.securityId} data-group={g.securityId}>
                <div
                  data-summary={g.securityId}
                  data-sold={gOpen.length ? undefined : true}
                  className={`relative isolate grid items-center h-8 border-b border-border bg-secondary/40 text-[0.75rem] font-semibold ${
                    // fully sold: dim + grey the numbers only — the OI bar keeps its colours (Partha 2026-12-10)
                    gOpen.length ? '' : '[&>*:not([data-oi-bar])]:opacity-50 [&>*:not([data-oi-bar])]:grayscale'
                  }`}
                  style={{ gridTemplateColumns: COLS }}
                  title={oiTitle(oiByContract.get(g.securityId))}
                >
                  <OiBar side={c.optionType === 'PE' ? 'pe' : 'ce'} oi={oiByContract.get(g.securityId)} scale={oiScale} />
                  <div className="flex justify-center">
                    {live && gOpen.length > 0 && (
                      <input data-testid={`tick-group-${g.securityId}`} type="checkbox" checked={gTicked} onChange={() => toggleGroup(g.lines)} />
                    )}
                  </div>
                  <button
                    className="pl-1 text-muted-foreground text-left"
                    data-testid={`collapse-${g.securityId}`}
                    title={isCollapsed ? 'Show orders' : 'Hide orders'}
                    onClick={() => setCollapsed((p) => new Map(p).set(g.securityId, !isCollapsed))}
                  >
                    {isCollapsed ? '▶' : '▼'}
                  </button>
                  <div className="pl-1 text-[0.625rem] text-muted-foreground">{g.lines.length} order{g.lines.length > 1 ? 's' : ''}</div>
                  <div className={`pl-1 whitespace-nowrap ${c.optionType === 'CE' ? 'text-bullish' : 'text-bearish'}`}>{c.label}</div>
                  <div className={n}>{gm.qty / lot}{gOpen.length ? <span className="text-[0.625rem] text-info-cyan"> · {gm.openQty / lot} open</span> : null}</div>
                  <div data-group-avg className={`${n} text-warning-amber`}>{px(avg)}</div>
                  <div data-group-invested className={n}>{inr(gm.invested, false)}</div>
                  <div className={n} />
                  <div data-group-points className={`${n} ${tone(gm.points)}`} title="Average points per unit across this contract">{pts(gm.points)}</div>
                  <div className={`${n} ${tone(gm.profit)}`}>{inr(gm.profit)}</div>
                  <div data-group-pct className={`${n} ${tone(gm.profitPct)}`}>{pct(gm.profitPct)}</div>
                  <div data-group-net className={`${n} font-bold ${tone(gm.net)}`} title={`Charges ${inr(gm.charges, false)}`}>{inr(gm.net)}</div>
                  <div />
                </div>
                {!isCollapsed && g.lines.map((l) => {
            const i = (seq.get(l.id) ?? 1) - 1;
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
                data-sold={open ? undefined : true}
                onClick={() => open && live && toggleLine(l.id)}
                className={`grid items-center h-8 border-b border-border/40 text-[0.75rem] ${
                  open ? (live ? 'cursor-pointer hover:bg-secondary/30' : '') : 'opacity-35 grayscale' /* sold: dimmed + colours greyed (Partha 2026-12-10) */
                } ${ticked ? 'bg-info-cyan/[0.08]' : ''}`}
                style={{ gridTemplateColumns: COLS }}
              >
                <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                  {open && live && <input type="checkbox" checked={ticked} onChange={() => toggleLine(l.id)} />}
                </div>
                <div className="pl-1 text-muted-foreground tabular-nums">{i + 1}</div>
                <div className="pl-1 tabular-nums text-muted-foreground">{istTime(l.buyTime)}</div>
                <div className={`pl-1 font-semibold whitespace-nowrap ${l.contract.optionType === 'CE' ? 'text-bullish' : 'text-bearish'}`}>
                  {l.contract.label}
                </div>
                <div className={n}>{open && left !== lots ? `${left} of ${lots}` : lots}</div>
                <div data-avg className={`${n} text-warning-amber`} title="Average buy price of the open lines of this strike">
                  {open ? px(avgs.get(l.securityId)) : '—'}
                </div>
                <div data-invested className={n}>{inr(m.invested, false)}</div>
                <div
                  data-price
                  className={n}
                  title={`Bought ${px(l.buyPrice)}${open ? '' : ` · sold ${istTime(l.closedAt).slice(0, 5)}`}`}
                >
                  {open ? px(m.ltp) : px(l.sellPrice)}
                </div>
                <div data-points className={`${n} ${tone(m.points)}`} title="Points gained / lost per unit (before charges)">{pts(m.points)}</div>
                <div className={`${n} ${tone(m.profit)}`}>{inr(m.profit)}</div>
                <div data-pct className={`${n} ${tone(m.profitPct)}`}>{pct(m.profitPct)}</div>
                <div data-net className={`${n} font-bold ${tone(m.net)}`} title={tip}>{inr(m.net)}</div>
                <div className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                  {open && !live && <span className="text-[0.5625rem] font-bold tracking-wider text-info-cyan whitespace-nowrap">STILL OPEN</span>}
                  {open && live && (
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
          })}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

export default MyOrders;
