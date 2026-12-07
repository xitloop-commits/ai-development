/**
 * OptionChainLadder — live NIFTY 50 option chain for the NewDesk (T199).
 *
 * Expiry tabs (current week + next 5, current week default) over a ladder of
 * ATM ± 20 strikes drawn HIGH → LOW. Strike on the left; each strike is a
 * block of two lines — CE on top, PE below — read left to right. Plain
 * English on screen (decided with Partha 2026-12-05).
 *
 * Data, fastest first:
 *   - Dhan live feed (per leg, instant): positions (OI), yesterday's OI and
 *     close, price, traded today, best buy / sell.   → useTicksVersion
 *   - Live NIFTY index tick: "Nifty now" + which strike is ATM. Falls back to
 *     put-call parity — Dhan's chain spot was seen 1,900 pts off.
 *   - Chain request every 5 s: strike list + leg IDs + fear level (IV, not on
 *     the live feed), and fallbacks for anything a leg hasn't ticked yet
 *     (incl. yesterday's close when the feed's prev-close packet is missing).
 *   - Server chain memory every 30 s: positions 5 / 15 min ago, IV at open.
 *
 * The ladder scrolls (82 lines): it opens centred on ATM, re-centres on an
 * expiry switch, never jumps mid-scroll; the ATM button jumps back.
 * Alerts (SUDDEN MOVE / BIG JUMP) go to the right-hand Alerts panel.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '@/lib/trpc';
import { useAlerts } from '@/contexts/AlertContext';
import { useFeedSubscriptions, type SubscribeInstrument } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import {
  ALERT_COOLDOWN_MS,
  BUILDUP_LABEL,
  expiryLabel,
  isNseSessionIST,
  isSuddenMove,
  istToday,
  ladderWindow,
  marketLean,
  maxPain,
  parityForward,
  pickExpiries,
  type Buildup,
} from '@/lib/chainLadder';

// NIFTY 50 index on Dhan.
const NIFTY_UNDERLYING = '13';
const NIFTY_SEGMENT = 'IDX_I';
const FNO = 'NSE_FNO';

// ─── Formatting (plain, Indian units) ─────────────────────────────
const fmtStrike = (n: number) => n.toLocaleString('en-IN');
const fmtSpot = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function fmtQty(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e5) return `${(n / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return `${Math.round(n)}`;
}
const fmtSigned = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmtQty(Math.abs(n));
const fmtPct = (x: number) => `${x > 0 ? '+' : ''}${x.toFixed(1)}%`;
/** "<1m", "12m", "1h 05m" — how long a label has held. */
export function fmtMins(m: number): string {
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const tone = (n: number | null | undefined) => (n == null || n === 0 ? 'text-muted-foreground' : n > 0 ? 'text-bullish' : 'text-bearish');

// ─── One option leg, merged from chain + live tick + memory ───────
export interface LegView {
  id?: string;
  oi: number;
  /** Positions at the day open (= yesterday's close OI). */
  openOI: number;
  ltp: number;
  /** Yesterday's closing price (live feed only; 0 until it arrives). */
  prevClose: number;
  volume: number;
  bid: number;
  ask: number;
  iv: number;
  ivOpen: number | null;
  oi5: number | null;
  oi15: number | null;
  buildup: Buildup | null;
  /** Whole minutes the "who is acting" label has stayed the same. */
  actingMin: number | null;
  /** 1–3 when this leg is among today's top-3 additions on its side. */
  rank: number;
}

interface ChainRow {
  strike: number;
  callOI: number; callOIChange: number; callLTP: number; callVolume: number; callIV: number; callSecurityId?: string; callPrevClose?: number;
  putOI: number; putOIChange: number; putLTP: number; putVolume: number; putIV: number; putSecurityId?: string; putPrevClose?: number;
}

type Memory = Record<string, {
  oi5: number | null; oi15: number | null; ivOpen: number | null;
  acting?: Buildup | null; actingSince?: number | null;
}>;

function buildLeg(r: ChainRow, side: 'ce' | 'pe', mem: Memory | undefined): LegView {
  const c = side === 'ce';
  const id = c ? r.callSecurityId : r.putSecurityId;
  const restOI = c ? r.callOI : r.putOI;
  const restChg = c ? r.callOIChange : r.putOIChange;
  const t = id ? getTickFromStore(FNO, id) : undefined;
  const oi = t && t.oi > 0 ? t.oi : restOI;
  const openOI = t && t.prevOI > 0 ? t.prevOI : restOI - restChg;
  const ltp = t && t.ltp > 0 ? t.ltp : c ? r.callLTP : r.putLTP;
  // Live feed's prev-close packet first; the chain's previous_close_price
  // otherwise (Dhan didn't send the packet off-hours, 2026-12-05).
  const prevClose = t && t.prevClose > 0 ? t.prevClose : (c ? r.callPrevClose : r.putPrevClose) ?? 0;
  const m = id ? mem?.[id] : undefined;
  return {
    id,
    oi,
    openOI,
    ltp,
    prevClose,
    volume: t && t.volume > 0 ? t.volume : c ? r.callVolume : r.putVolume,
    bid: t?.bidPrice ?? 0,
    ask: t?.askPrice ?? 0,
    iv: c ? r.callIV : r.putIV,
    ivOpen: m?.ivOpen ?? null,
    oi5: m?.oi5 ?? null,
    oi15: m?.oi15 ?? null,
    // Last 5 minutes, not the whole day; worked out by the server each
    // minute so it can also say how long it has held (Partha 2026-12-07).
    buildup: m?.acting ?? null,
    actingMin: m?.acting && m.actingSince ? Math.max(0, Math.floor((Date.now() - m.actingSince) / 60_000)) : null,
    rank: 0,
  };
}

/** Mark today's top-3 additions on one side (rank 1 = most added). */
function rankTop3(legs: LegView[]): void {
  legs
    .filter((l) => l.oi - l.openOI > 0)
    .sort((a, b) => b.oi - b.openOI - (a.oi - a.openOI))
    .slice(0, 3)
    .forEach((l, i) => { l.rank = i + 1; });
}

/** Same numbers → same object, so unchanged lines skip their redraw. */
function sameLeg(a: LegView, b: LegView): boolean {
  return a.id === b.id && a.oi === b.oi && a.openOI === b.openOI && a.ltp === b.ltp
    && a.prevClose === b.prevClose && a.volume === b.volume && a.bid === b.bid && a.ask === b.ask
    && a.iv === b.iv && a.ivOpen === b.ivOpen && a.oi5 === b.oi5 && a.oi15 === b.oi15
    && a.buildup === b.buildup && a.actingMin === b.actingMin && a.rank === b.rank;
}

// ─── Layout ───────────────────────────────────────────────────────
// side | bar + who-is-acting | positions | added today | added % | last 5 | last 15 |
// price | price move | traded today | busy-ness | fear level | buy / sell at
const LINE_COLS = '2.25rem minmax(10rem,1fr) 4rem 4.5rem 4rem 4rem 4rem 4rem 4rem 4.5rem 3.5rem 4.5rem 7rem';
const STRIKE_COL = '7.5rem';

const BUILD_TONE: Record<Buildup, string> = {
  buyers_adding: 'bg-[#0f2a19] text-[#4ade80]',
  sellers_adding: 'bg-[#2d1213] text-[#f87171]',
  sellers_leaving: 'bg-[#0c2330] text-[#38bdf8]',
  buyers_leaving: 'bg-[#2d2209] text-[#fbbf24]',
};

/** How long a label pulses after "who is acting" changes (3 pulses). */
export const PULSE_MS = 3000;

/**
 * Pulses the "who is acting" label when it changes on this line (Partha
 * 2026-12-07: attention goes to the label, not the bar). The first reading
 * after page load or a leg switch never pulses.
 */
function useLabelPulse(id: string | undefined, label: Buildup | null) {
  const prev = useRef<{ id?: string; label: Buildup | null }>({ id, label });
  const [pulse, setPulse] = useState<number | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = { id, label };
    if (p.id !== id || p.label === label || !label) return;
    setPulse((n) => (n ?? 0) + 1);
  }, [id, label]);
  useEffect(() => {
    if (pulse == null) return;
    const t = setTimeout(() => setPulse(null), PULSE_MS);
    return () => clearTimeout(t);
  }, [pulse]);
  return pulse;
}

function PositionsBar({ leg, side, scale }: { leg: LegView; side: 'ce' | 'pe'; scale: number }) {
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / scale) * 100)).toFixed(2)}%`;
  const lo = Math.min(leg.oi, leg.openOI);
  const hi = Math.max(leg.oi, leg.openOI);
  const added = leg.oi > leg.openOI;
  const solid = side === 'ce' ? 'bg-bullish' : 'bg-bearish';
  const held = side === 'ce' ? 'bg-bullish/35' : 'bg-bearish/35';
  const nearEnd = scale > 0 && hi / scale > 0.78;
  const pulse = useLabelPulse(leg.id, leg.buildup);
  // Just changed (< 1 min, per the server's clock) → keep a light outline.
  const fresh = leg.actingMin === 0;
  return (
    <div className="relative h-[0.6875rem] mx-2.5 rounded-sm bg-secondary/40">
      <div className={`absolute inset-y-0 left-0 rounded-sm ${held}`} style={{ width: pct(lo) }} />
      <div
        className={`absolute inset-y-0 rounded-sm ${added ? solid : 'oi-cut'}`}
        style={{ left: pct(lo), width: pct(hi - lo) }}
      />
      {leg.openOI > 0 && (
        <div className="absolute -top-[3px] -bottom-[3px] w-[2px] bg-foreground/90" style={{ left: pct(leg.openOI) }} />
      )}
      {leg.buildup && (
        <span
          key={pulse != null ? `p${pulse}` : 'still'}
          data-buildup={leg.buildup}
          data-pulse={pulse != null || undefined}
          data-fresh={fresh || undefined}
          className={`absolute z-[1] top-1/2 -translate-y-1/2 whitespace-nowrap rounded-full px-1.5 text-[0.53rem] font-bold leading-[1.3] ${BUILD_TONE[leg.buildup]} ${pulse != null ? 'acting-pulse' : fresh ? 'acting-fresh' : ''}`}
          style={nearEnd ? { right: `calc(${(100 - (hi / scale) * 100).toFixed(2)}% + 6px)` } : { left: `calc(${pct(hi)} + 8px)` }}
        >
          {BUILDUP_LABEL[leg.buildup]}
          {(() => {
            const lean = marketLean(side, leg.buildup);
            return <span data-lean={lean} className={`ml-1 ${lean === 'up' ? 'text-[#4ade80]' : 'text-[#f87171]'}`}>· {lean === 'up' ? 'Up' : 'Down'}</span>;
          })()}
          {leg.actingMin != null && <span data-acting-for className="ml-1 font-normal opacity-80">· {fmtMins(leg.actingMin)}</span>}
        </span>
      )}
    </div>
  );
}

const LegLine = memo(function LegLine({ leg, side, scale }: { leg: LegView; side: 'ce' | 'pe'; scale: number }) {
  const chg = leg.oi - leg.openOI;
  const chgPct = leg.openOI > 0 ? (chg / leg.openOI) * 100 : null;
  const m5 = leg.oi5 == null ? null : leg.oi - leg.oi5;
  const m15 = leg.oi15 == null ? null : leg.oi - leg.oi15;
  const pMove = leg.prevClose > 0 ? ((leg.ltp - leg.prevClose) / leg.prevClose) * 100 : null;
  const ivDir = leg.ivOpen == null || leg.iv === leg.ivOpen ? null : leg.iv > leg.ivOpen ? 1 : -1;
  const n = 'text-right pr-2 tabular-nums whitespace-nowrap';
  return (
    <div
      data-side={side}
      className={`grid items-center h-[1.625rem] text-[0.6875rem] ${side === 'ce' ? 'border-b border-border/25' : ''}`}
      style={{ gridTemplateColumns: LINE_COLS }}
    >
      <div className={`h-full flex items-center justify-center border-r border-border/50 text-[0.5625rem] font-bold tracking-wider ${side === 'ce' ? 'text-bullish/80' : 'text-bearish/80'}`}>
        {side.toUpperCase()}
      </div>
      <PositionsBar leg={leg} side={side} scale={scale} />
      <div className={n}>{fmtQty(leg.oi)}</div>
      <div className={`${n} ${tone(chg)}`}>
        {leg.rank > 0 && <span className="mr-1 rounded-sm bg-warning-amber px-1 text-[0.5rem] font-bold text-black">{leg.rank}</span>}
        {fmtSigned(chg)}
      </div>
      <div className={`${n} ${tone(chgPct)}`}>{chgPct == null ? '—' : fmtPct(chgPct)}</div>
      <div className={`${n} ${tone(m5)}`}>{m5 == null ? '—' : fmtSigned(m5)}</div>
      <div className={`${n} ${tone(m15)}`}>{m15 == null ? '—' : fmtSigned(m15)}</div>
      <div className={n}>{leg.ltp > 0 ? leg.ltp.toFixed(2) : '—'}</div>
      <div className={`${n} ${tone(pMove)}`}>{pMove == null ? '—' : fmtPct(pMove)}</div>
      <div className={n}>{fmtQty(leg.volume)}</div>
      <div className={n}>{leg.oi > 0 ? `${(leg.volume / leg.oi).toFixed(1)}x` : '—'}</div>
      <div className={n}>
        {leg.iv > 0 ? `${leg.iv.toFixed(0)}%` : '—'}
        {ivDir != null && <span className={ivDir > 0 ? 'text-bearish' : 'text-bullish'}> {ivDir > 0 ? '↑' : '↓'}</span>}
      </div>
      <div className={`${n} text-muted-foreground`}>
        {leg.bid > 0 || leg.ask > 0 ? `${leg.bid.toFixed(2)} / ${leg.ask.toFixed(2)}` : '—'}
      </div>
    </div>
  );
});

function SummaryCell({ label, value, cls = '' }: { label: string; value: string; cls?: string }) {
  return (
    <div className="px-3 py-1.5 border-r border-border">
      <div className="text-[0.5rem] uppercase tracking-[0.12em] text-muted-foreground whitespace-nowrap">{label}</div>
      <div className={`text-[0.8125rem] font-bold tabular-nums whitespace-nowrap ${cls}`}>{value}</div>
    </div>
  );
}

const HEADERS = ['Open positions · who is acting (last 5 min)', 'Positions', 'Added today', 'Added %', 'Last 5 min', 'Last 15 min', 'Price', 'Price move', 'Traded today', 'Busy-ness', 'Fear level', 'Buy / Sell at'];

export function OptionChainLadder() {
  const { dispatchAlert } = useAlerts();

  // ── Expiries ──
  const expiryQuery = trpc.broker.expiryList.useQuery(
    { underlying: NIFTY_UNDERLYING, exchangeSegment: NIFTY_SEGMENT },
    { staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const expiries = useMemo(() => pickExpiries(expiryQuery.data ?? [], istToday()), [expiryQuery.data]);
  const [picked, setPicked] = useState<string>('');
  useEffect(() => {
    if (expiries.length && !expiries.includes(picked)) setPicked(expiries[0]);
  }, [expiries, picked]);

  // ── Chain request (strike list, leg IDs, fear level) ──
  const chainQuery = trpc.broker.optionChain.useQuery(
    { underlying: NIFTY_UNDERLYING, expiry: picked, exchangeSegment: NIFTY_SEGMENT },
    { enabled: !!picked, refetchInterval: 5000, refetchOnWindowFocus: false },
  );
  const allRows = (chainQuery.data?.rows ?? []) as ChainRow[];

  // ── Where Nifty is: live index tick, else from option prices ──
  // Index ticks are coalesced (250 ms) and only move the window when the
  // middle strike changes — not on every tick.
  const indexKey = `${NIFTY_SEGMENT}:${NIFTY_UNDERLYING}`;
  useTicksVersion(useMemo(() => [indexKey], [indexKey]), 250);
  const indexTick = getTickFromStore(NIFTY_SEGMENT, NIFTY_UNDERLYING);
  const parity = useMemo(() => parityForward(allRows), [allRows]);
  const spot = indexTick && indexTick.ltp > 0 ? indexTick.ltp : parity;
  const atmStrike = useMemo(() => ladderWindow(allRows, spot, 0).atmStrike, [allRows, spot]);
  const windowRows = useMemo(
    () => (atmStrike == null ? [] : ladderWindow(allRows, atmStrike).rows),
    [allRows, atmStrike],
  );

  // ── Live feed: subscribe every leg in the window (+ the index) ──
  // Keyed on the leg IDs, so a 5 s chain refresh with the same legs keeps the
  // same subscription list (no re-subscribe churn).
  const legSig = windowRows.map((r) => `${r.callSecurityId ?? ''}|${r.putSecurityId ?? ''}`).join(',');
  const contracts = useMemo<SubscribeInstrument[]>(() => {
    const out: SubscribeInstrument[] = [{ securityId: NIFTY_UNDERLYING, exchange: NIFTY_SEGMENT, mode: 'ticker' }];
    for (const pair of legSig ? legSig.split(',') : []) {
      const [ce, pe] = pair.split('|');
      if (ce) out.push({ securityId: ce, exchange: FNO, mode: 'full' });
      if (pe) out.push({ securityId: pe, exchange: FNO, mode: 'full' });
    }
    return out;
  }, [legSig]);
  useFeedSubscriptions(contracts);
  const legIds = useMemo(() => contracts.filter((c) => c.exchange === FNO).map((c) => c.securityId), [contracts]);
  const tickVersion = useTicksVersion(useMemo(() => legIds.map((id) => `${FNO}:${id}`), [legIds]));

  // ── Server chain memory (5 / 15 min ago, IV at open) ──
  const memoryQuery = trpc.broker.chainMemory.useQuery(
    { securityIds: legIds },
    { enabled: legIds.length > 0, refetchInterval: 15_000, refetchOnWindowFocus: false },
  );
  const memory = memoryQuery.data as Memory | undefined;

  // ── Merge into one view per strike, HIGH → LOW ──
  const legCache = useRef(new Map<string, LegView>());
  const blocks = useMemo(() => {
    const list = windowRows.map((r) => ({ strike: r.strike, ce: buildLeg(r, 'ce', memory), pe: buildLeg(r, 'pe', memory) }));
    rankTop3(list.map((b) => b.ce));
    rankTop3(list.map((b) => b.pe));
    // Reuse last render's object when nothing changed → that line skips its redraw.
    const cache = legCache.current;
    const next = new Map<string, LegView>();
    const keep = (l: LegView, key: string) => {
      const old = cache.get(key);
      const v = old && sameLeg(old, l) ? old : l;
      next.set(key, v);
      return v;
    };
    for (const b of list) {
      b.ce = keep(b.ce, `${b.strike}:ce`);
      b.pe = keep(b.pe, `${b.strike}:pe`);
    }
    legCache.current = next;
    return list.reverse();
    // tickVersion: re-merge whenever a leg ticks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowRows, memory, tickVersion]);

  // ── Summary line ──
  const summary = useMemo(() => {
    if (!blocks.length) return null;
    const ceil = blocks.reduce((a, b) => (b.ce.oi > a.ce.oi ? b : a)).strike;
    const floor = blocks.reduce((a, b) => (b.pe.oi > a.pe.oi ? b : a)).strike;
    const ceOI = blocks.reduce((s, b) => s + b.ce.oi, 0);
    const peOI = blocks.reduce((s, b) => s + b.pe.oi, 0);
    const ceAdd = blocks.reduce((s, b) => s + b.ce.oi - b.ce.openOI, 0);
    const peAdd = blocks.reduce((s, b) => s + b.pe.oi - b.pe.openOI, 0);
    const top = Math.max(1, ...blocks.flatMap((b) => [b.ce.oi, b.ce.openOI, b.pe.oi, b.pe.openOI]));
    // Coarse steps, so the biggest strike's every tick doesn't redraw all bars.
    const step = 5 * 10 ** Math.max(0, Math.floor(Math.log10(top)) - 1);
    const scale = Math.ceil(top / step) * step;
    return { ceil, floor, pcr: ceOI > 0 ? peOI / ceOI : 0, ceAdd, peAdd, scale };
  }, [blocks]);
  const magnet = useMemo(() => maxPain(allRows), [allRows]);
  const meaning = !summary || (summary.ceAdd === 0 && summary.peAdd === 0)
    ? '—'
    : summary.peAdd > summary.ceAdd
      ? 'More put sellers today → market leaning UP'
      : 'More call sellers today → market leaning DOWN';

  // ── Alerts: SUDDEN MOVE + BIG JUMP (session only, 15-min cooldown per leg) ──
  const lastAlert = useRef(new Map<string, number>());
  const leaders = useRef<{ expiry: string; ce: number | null; pe: number | null }>({ expiry: '', ce: null, pe: null });
  useEffect(() => {
    if (!blocks.length || !isNseSessionIST()) return;
    const now = Date.now();
    const fire = (key: string, title: string, msg: string) => {
      if (now - (lastAlert.current.get(key) ?? 0) < ALERT_COOLDOWN_MS) return;
      lastAlert.current.set(key, now);
      dispatchAlert('oi_move', title, msg, 'NIFTY 50');
    };
    for (const b of blocks) {
      for (const [side, leg] of [['call', b.ce], ['put', b.pe]] as const) {
        if (leg.id && isSuddenMove(leg.oi, leg.oi5)) {
          fire(`sudden:${leg.id}`, 'SUDDEN MOVE', `${fmtStrike(b.strike)} ${side}: ${fmtSigned(leg.oi - (leg.oi5 ?? 0))} new positions in just 5 minutes`);
        }
      }
    }
    const lead = (side: 'ce' | 'pe') => blocks.find((b) => b[side].rank === 1)?.strike ?? null;
    const ceLead = lead('ce');
    const peLead = lead('pe');
    const prev = leaders.current;
    if (prev.expiry === picked) {
      // Only a CHANGE of leader alerts — never the first reading after load / expiry switch.
      if (ceLead != null && prev.ce != null && ceLead !== prev.ce) {
        const b = blocks.find((x) => x.strike === ceLead)!;
        fire(`jump:ce:${ceLead}`, 'BIG JUMP', `${fmtStrike(ceLead)} call: ${fmtSigned(b.ce.oi - b.ce.openOI)} new positions today — now the most on the call side`);
      }
      if (peLead != null && prev.pe != null && peLead !== prev.pe) {
        const b = blocks.find((x) => x.strike === peLead)!;
        fire(`jump:pe:${peLead}`, 'BIG JUMP', `${fmtStrike(peLead)} put: ${fmtSigned(b.pe.oi - b.pe.openOI)} new positions today — now the most on the put side`);
      }
    }
    leaders.current = { expiry: picked, ce: ceLead, pe: peLead };
  }, [blocks, picked, dispatchAlert]);

  // ── Scroll: centre ATM once per expiry; ATM button jumps back ──
  const scrollRef = useRef<HTMLDivElement>(null);
  const centreOnAtm = useCallback(() => {
    const box = scrollRef.current;
    const atm = box?.querySelector<HTMLElement>('[data-atm]');
    if (!box || !atm) return;
    box.scrollTop = atm.offsetTop - box.clientHeight / 2 + atm.offsetHeight / 2;
  }, []);
  const centredFor = useRef('');
  const hasRows = blocks.length > 0;
  useEffect(() => {
    if (!hasRows || centredFor.current === picked) return;
    centredFor.current = picked;
    centreOnAtm();
  }, [hasRows, picked, centreOnAtm]);

  return (
    <div className="h-full w-full flex flex-col overflow-hidden bg-background">
      {/* Summary line */}
      <div className="flex items-stretch shrink-0 border-b border-border bg-secondary/20 overflow-hidden">
        <SummaryCell label="Nifty now" value={spot > 0 ? fmtSpot(spot) : '—'} />
        <SummaryCell label="Middle strike" value={atmStrike != null ? fmtStrike(atmStrike) : '—'} cls="text-warning-amber" />
        <SummaryCell label="Floor · most put sellers" value={summary ? fmtStrike(summary.floor) : '—'} cls="text-bullish" />
        <SummaryCell label="Ceiling · most call sellers" value={summary ? fmtStrike(summary.ceil) : '—'} cls="text-bearish" />
        <SummaryCell label="Puts for every call" value={summary ? summary.pcr.toFixed(2) : '—'} cls={summary && summary.pcr > 1 ? 'text-bullish' : 'text-bearish'} />
        <SummaryCell label="Expiry magnet" value={magnet != null ? fmtStrike(magnet) : '—'} cls="text-violet-pulse" />
        <SummaryCell label="New call positions today" value={summary ? fmtSigned(summary.ceAdd) : '—'} cls={tone(summary?.ceAdd)} />
        <SummaryCell label="New put positions today" value={summary ? fmtSigned(summary.peAdd) : '—'} cls={tone(summary?.peAdd)} />
        <SummaryCell label="What it means" value={meaning} cls="text-foreground" />
      </div>

      {/* Expiry tabs + ATM jump */}
      <div className="flex items-stretch h-8 shrink-0 border-b border-border">
        <span className="px-3 flex items-center text-[0.625rem] font-bold tracking-wider text-info-cyan uppercase">Nifty 50</span>
        <div className="w-px self-stretch bg-border" />
        {expiries.map((e, i) => {
          const active = e === picked;
          return (
            <button
              key={e}
              data-expiry={e}
              onClick={() => setPicked(e)}
              className={`px-3 flex items-center gap-1 text-[0.625rem] tracking-wider tabular-nums border-r border-border transition-colors ${
                active ? 'bg-secondary/60 text-foreground font-bold' : 'text-muted-foreground hover:text-foreground hover:bg-secondary/30'
              }`}
            >
              {expiryLabel(e)}
              {i === 0 && <span className="text-[0.5rem] text-warning-amber uppercase">this week</span>}
            </button>
          );
        })}
        <div className="flex-1" />
        <button
          onClick={centreOnAtm}
          title="Scroll back to where Nifty is"
          className="px-3 flex items-center text-[0.625rem] font-bold tracking-wider text-info-cyan border-l border-border hover:bg-secondary/30 transition-colors"
        >
          ATM
        </button>
      </div>

      {/* Column headers (scrollbar-gutter keeps them aligned with the rows) */}
      <div
        className="grid shrink-0 h-7 items-center border-b border-border text-[0.5rem] uppercase tracking-wider text-muted-foreground overflow-y-scroll [scrollbar-color:transparent_transparent]"
        style={{ gridTemplateColumns: `${STRIKE_COL} ${LINE_COLS}` }}
      >
        <div className="pl-2">Strike</div>
        <div />
        {HEADERS.map((h, i) => (
          <div key={h} className={i === 0 ? 'pl-2.5' : 'text-right pr-2 leading-tight'}>{h}</div>
        ))}
      </div>

      {/* Strike ladder — one block per strike (CE line over PE line); scrolls */}
      {blocks.length > 0 && summary ? (
        <div ref={scrollRef} data-testid="chain-ladder" className="relative flex-1 min-h-0 overflow-y-scroll">
          {blocks.map((b) => {
            const atm = b.strike === atmStrike;
            const tags: Array<[string, string]> = [];
            if (atm) tags.push(['NIFTY IS HERE', 'bg-warning-amber/20 text-warning-amber']);
            if (b.strike === summary.ceil) tags.push(['CEILING', 'bg-bearish/20 text-bearish']);
            if (b.strike === summary.floor) tags.push(['FLOOR', 'bg-bullish/20 text-bullish']);
            if (b.strike === magnet) tags.push(['EXPIRY MAGNET', 'bg-violet-pulse/20 text-violet-pulse']);
            const ppc = b.ce.oi > 0 ? b.pe.oi / b.ce.oi : 0;
            return (
              <div
                key={b.strike}
                data-strike={b.strike}
                data-atm={atm || undefined}
                className={`relative grid border-b border-border/70 ${atm ? 'bg-warning-amber/[0.07]' : ''}`}
                style={{ gridTemplateColumns: `${STRIKE_COL} 1fr` }}
              >
                <div className="flex flex-col items-center justify-center gap-0.5 border-r border-border/50">
                  <span className={`text-[0.8125rem] tabular-nums ${atm ? 'font-bold text-warning-amber' : 'text-foreground/85'}`}>
                    {fmtStrike(b.strike)}
                  </span>
                  {tags.map(([t, c]) => (
                    <span key={t} className={`rounded-sm px-1 text-[0.5rem] font-bold tracking-wider ${c}`}>{t}</span>
                  ))}
                  <span className="text-[0.5625rem] text-muted-foreground">{ppc.toFixed(1)} puts per call</span>
                </div>
                <div>
                  <LegLine leg={b.ce} side="ce" scale={summary.scale} />
                  <LegLine leg={b.pe} side="pe" scale={summary.scale} />
                </div>
                {b.strike === magnet && (
                  <div className="pointer-events-none absolute inset-x-0 -bottom-px border-b-2 border-dashed border-violet-pulse/70" />
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-[0.6875rem] text-muted-foreground">
          {expiryQuery.isError || chainQuery.isError
            ? 'Option chain unavailable — is the broker connected?'
            : 'Loading option chain…'}
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-0.5 shrink-0 border-t border-border px-3 py-1 text-[0.5625rem] text-muted-foreground">
        <span><i className="inline-block w-4 h-2 align-middle mr-1 rounded-sm bg-bullish/35" />positions from yesterday</span>
        <span><i className="inline-block w-4 h-2 align-middle mr-1 rounded-sm bg-bullish" />new positions today</span>
        <span><i className="inline-block w-4 h-2 align-middle mr-1 rounded-sm oi-cut" />positions closed today</span>
        <span><i className="inline-block w-[2px] h-2.5 align-middle mr-1 bg-foreground/90" />where the day started</span>
        <span><b className="text-foreground">Who is acting</b> what changed in the last 5 min · Up / Down = which way it pushes Nifty · how long · pulses when it changes</span>
        <span><b className="mr-1 rounded-sm bg-warning-amber px-1 text-[0.5rem] text-black">1</b>most added today</span>
        <span><b className="text-bearish">CEILING</b> price may struggle to go above</span>
        <span><b className="text-bullish">FLOOR</b> price may struggle to go below</span>
        <span><b className="text-violet-pulse">EXPIRY MAGNET</b> price often drifts here by expiry</span>
        <span><b className="text-foreground">Fear level</b> how expensive options are (↑ dearer since the open)</span>
      </div>
    </div>
  );
}

export default OptionChainLadder;
