/**
 * Trade panel — right column of the new main screen (T201, Partha 2026-12-15).
 *
 * CALL on top, PUT below. Each half:
 *   - strike: starts at-the-money; ▲ / ▼ move it 50 points; clicking the call
 *     (left) / put (right) OI on the strike line picks it too;
 *   - expiry: nearest, with a switch for next week's;
 *   - size: % of the Dhan AVAILABLE balance (100/75/50/25/10/5, default 50) →
 *     lots, after a small buffer (charges + 2% price cushion). Balance read at
 *     start and again after every trade closes;
 *   - stop-loss checkbox, OFF by default, with a % box;
 *   - Buy = MARKET, no confirm, Ctrl+click only;
 *   - open trades of that side: #, strike, lots, points, % on capital used,
 *     % on whole capital (balance at day open), profit ₹ — before / after
 *     charges — and Exit (Ctrl+click); "Exit all" for the side (Ctrl+click).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { linesOf, useDeskMarket, type DeskMarket } from '@/lib/deskMarket';
import { useFeedSubscriptions, type SubscribeInstrument } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { istToday, pickExpiries } from '@shared/chainLadder';
import { DEFAULT_CHARGES, DEFAULT_MCX_OPTION_CHARGES, estimateSingleLegCharges, type ChargeRate } from '@shared/chargesEngine';
import { lineMoney, type LedgerLine } from '@shared/orderLedger';
import { unitsOf } from '@shared/unitsPerQty';

import { securedRupees, trailedStop, type TrailInfo } from '@shared/trailStop';
import { journeyToday, ratesOn, type JourneyClose, type JourneyConfig } from '@shared/journey';
import { todayFromLines } from './JourneyPanel';
import { setDayBalance } from './BalanceStrip';

// Instrument (NIFTY / NATURAL GAS) comes from the strike-line tab — see @/lib/deskMarket.
export const PCTS = [100, 75, 50, 25, 10, 5] as const;
export const DEFAULT_PCT = 50;
/** Price cushion: the fill can be a little above the price we saw. */
const CUSHION = 0.02;
export const DEFAULT_SL_PCT = 20;
/** Buy switch — on once the server took MARKET + manual-exit trades (2026-12-15). */
export const BUY_ENABLED = true;

export type Side = 'ce' | 'pe';

/**
 * Keyboard trading (Partha 2026-12-15): Shift + arrow. ONE listener (the panel's) —
 * the old hotkey system broke on several competing listeners.
 */
/**
 * Use Capital keys = first digit of each % (Partha 2026-12-15). Two share a digit, so the key
 * toggles: 1 → 100% ⇄ 10%, 5 → 50% ⇄ 5%; 7 → 75%, 2 → 25%.
 */
export const PCT_KEYS: Record<string, number[]> = { '1': [100, 10], '7': [75], '5': [50, 5], '2': [25] };
/** The % a digit key picks: first of its list, or the next one if already on a % of that key. */
export function pctForKey(digit: string, cur: number): number | null {
  const list = PCT_KEYS[digit];
  if (!list) return null;
  const i = list.indexOf(cur);
  return i < 0 ? list[0] : list[(i + 1) % list.length];
}
export const TRADE_KEYS: Record<string, { side: Side | 'active'; act: 'buy' | 'exit' }> = {
  ArrowUp: { side: 'ce', act: 'buy' },       // Shift+↑ makes CALL active AND buys CALL (Partha 2026-12-15)
  ArrowDown: { side: 'pe', act: 'buy' },     // Shift+↓ makes PUT active AND buys PUT (Partha 2026-12-15)
  ArrowLeft: { side: 'ce', act: 'exit' },
  ArrowRight: { side: 'pe', act: 'exit' },
};
/** What a key press means, or null: Shift + arrow only (no Ctrl/Alt/Meta), never while typing, never a held-key repeat. */
export function tradeKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: EventTarget | null }):
  { side: Side | 'active'; act: 'buy' | 'exit' | 'select' | 'autoExit' | 'super' | 'tsl' | 'help' | 'close' | 'pct' | 'peek'; digit?: string } | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName))) return null;
  if (e.key === '?') return { side: 'active', act: 'help' };       // hold ? = key help
  if (e.key === ' ' && !e.shiftKey) return { side: 'active', act: 'peek' };   // hold Space = order preview
  if (e.key === 'Escape') return { side: 'active', act: 'close' };
  // plain ↑ / ↓ only switch the active side (Partha 2026-12-15) — never an order
  if (!e.shiftKey) {
    if (e.key === 'ArrowUp') return { side: 'ce', act: 'select' };
    if (e.key === 'ArrowDown') return { side: 'pe', act: 'select' };
    // (letters work with Caps Lock too; Partha 2026-12-15)
    if (e.key in PCT_KEYS) return { side: 'active', act: 'pct', digit: e.key };   // 1 / 7 / 5 / 2 = Use Capital %
    if (e.key === 's' || e.key === 'S') return { side: 'active', act: 'super' };    // S = Super order on / off
    if (e.key === 't' || e.key === 'T') return { side: 'active', act: 'tsl' };      // T = SL ⇄ TSL
    if (e.key === 'x' || e.key === 'X') return { side: 'active', act: 'autoExit' }; // X = auto exit at target on / off
    return null;
  }
  return TRADE_KEYS[e.key] ?? null;
}
/** A dropdown / tickbox (not a text box) that holds the cursor. */
function isPickField(t: EventTarget | null): t is HTMLElement {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type);
}
/** True when a trade key was swallowed only because a dropdown / tickbox holds the cursor (Partha 2026-12-15). */
export function pausedKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: EventTarget | null }): boolean {
  if (!isPickField(e.target) || e.key === 'Escape') return false;
  // copy by name: KeyboardEvent fields are getters, a spread would drop them
  return tradeKey({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, target: null }) != null;
}
/** What a buy of this side would send right now (for the Space preview). */
export interface OrderPeek { label: string; name?: string; strike: number; expiry: string; price: number; lots: number; lotSize: number; cost: number }
type KeyActs = Partial<Record<Side, { buy: () => void; exitAll: () => void; peek: OrderPeek }>>;

/** Active side(s) = those with open trades; none open → CALL (Partha 2026-12-15). */
/** Starting active side before ↑ / ↓ is pressed: the side with open trades; none (or both) → CALL. */
export function defaultSide(lines: LedgerLine[]): Side {
  const a = activeSidesOf(lines);
  return a.pe && !a.ce ? 'pe' : 'ce';
}
export function activeSidesOf(lines: LedgerLine[]): Record<Side, boolean> {
  const ce = lines.some((l) => l.status === 'OPEN' && l.contract.optionType === 'CE');
  const pe = lines.some((l) => l.status === 'OPEN' && l.contract.optionType === 'PE');
  return ce || pe ? { ce, pe } : { ce: true, pe: false };
}

// ─── Pure helpers (tested) ────────────────────────────────────────
/**
 * Money the panel may trade with (Partha 2026-12-16: "reserve fund should not be
 * allowed for trading"). Never more than the 250-day planner's trading capital
 * (which leaves the reserve out) minus what is already in open trades — so
 * reserve money still sitting in Dhan, waiting to be withdrawn, is never used.
 * After a withdrawal Dhan's balance drops but the planner capital doesn't, so
 * nothing is counted twice. No planner capital → Dhan's balance as before.
 */
export function tradableBalance(available: number, plannerCapital: number | null, inOpenTrades: number): number {
  if (plannerCapital == null || !(plannerCapital > 0)) return available;
  return Math.max(0, Math.min(available, plannerCapital - inOpenTrades));
}

/**
 * Most lots that fit in `pct`% of the balance, leaving room for the buy's
 * charges and a 2% price cushion (so the order isn't refused for funds).
 */
export function sizeLots(balance: number, pct: number, price: number, lotSize: number, rates: ChargeRate[] = DEFAULT_CHARGES): number {
  const budget = (balance * pct) / 100;
  if (!(budget > 0) || !(price > 0) || !(lotSize > 0)) return 0;
  let n = Math.floor(budget / (price * (1 + CUSHION) * lotSize));
  while (n > 0) {
    const qty = n * lotSize;
    const cost = qty * price * (1 + CUSHION) + estimateSingleLegCharges(price, qty, true, rates).total;
    if (cost <= budget) return n;
    n -= 1;
  }
  return 0;
}

export const atmStrike = (spot: number, step = 50) => (spot > 0 ? Math.round(spot / step) * step : 0);

/** A Ctrl (or ⌘) click — the only way to send an order from this panel. */
export const isOrderClick = (e: { ctrlKey: boolean; metaKey: boolean }) => e.ctrlKey || e.metaKey;

export interface RowMoney {
  points: number;
  profit: number;
  net: number;
  pctUsed: number;
  pctUsedNet: number;
  pctWhole: number | null;
  pctWholeNet: number | null;
  charges: number;
}

export function rowMoney(line: LedgerLine, ltp: number | null, dayOpenBalance: number | null): RowMoney {
  const m = lineMoney(line, ltp);
  const used = m.invested;
  const whole = dayOpenBalance && dayOpenBalance > 0 ? dayOpenBalance : null;
  return {
    points: m.points,
    profit: m.profit,
    net: m.net,
    charges: m.charges,
    pctUsed: used > 0 ? (m.profit / used) * 100 : 0,
    pctUsedNet: used > 0 ? (m.net / used) * 100 : 0,
    pctWhole: whole ? (m.profit / whole) * 100 : null,
    pctWholeNet: whole ? (m.net / whole) * 100 : null,
  };
}

// ─── Formatting ───────────────────────────────────────────────────
const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '');
const rs = (n: number) => `${sign(n)}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
const pc = (n: number | null) => (n == null ? '—' : `${sign(n)}${Math.abs(n).toFixed(2)}%`);
const pts = (n: number) => `${sign(n)}${Math.abs(n).toFixed(2)}`;
/** IST clock time of a ms timestamp: "14:39" (or "14:39:08" with seconds). */
export const hhmm = (ms: number, secs = false) =>
  new Date(ms + 5.5 * 3600_000).toISOString().slice(11, secs ? 19 : 16);
const tone = (n: number | null) => (n == null || n === 0 ? 'text-muted-foreground' : n > 0 ? 'text-bullish' : 'text-bearish');

interface ChainRow {
  strike: number;
  callSecurityId?: string; putSecurityId?: string;
  callLTP: number; putLTP: number;
}

// ─── Panel ────────────────────────────────────────────────────────
/** useState that remembers its value in browser storage; bad / missing saved values fall back to `def`. */
export function useSaved<T>(key: string, def: T, valid: (v: unknown) => boolean): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw == null) return def;
      const parsed = JSON.parse(raw);
      return valid(parsed) ? (parsed as T) : def;
    } catch { return def; }
  });
  const set = useCallback((nv: T) => {
    setV(nv);
    try { window.localStorage.setItem(key, JSON.stringify(nv)); } catch { /* ignore */ }
  }, [key]);
  return [v, set];
}

export function TradePanel({
  lines,
  strikes,
  onStrike,
  showAll = false,
  onShowAll,
}: {
  lines: LedgerLine[];
  /** Picked strike per side (null = follow at-the-money). */
  strikes: Record<Side, number | null>;
  onStrike: (side: Side, strike: number | null) => void;
  /** Strike line "Show all trades" (switch lives in the settings strip). */
  showAll?: boolean;
  onShowAll?: (v: boolean) => void;
}) {
  // Trade settings — ONE set for both CALL and PUT (settings strip, Partha 2026-12-15).
  // Size %, stop loss on/off and stop-loss % survive restarts (browser storage, Partha 2026-12-15).
  // Expiry is NOT saved — it always starts on this week so it can't stick on an old date.
  const [pct, setPct] = useSaved<number>('t201.trade.pct', DEFAULT_PCT, (v) => (PCTS as readonly number[]).includes(v as number));
  // picked expiry (null = nearest); a date that drops off the list falls back to the nearest
  const [pickedExpiry, setPickedExpiry] = useState<string | null>(null);
  // Trade-list toggles (Partha 2026-12-15): which rows show in both halves; remembered.
  const [show, setShow] = useSaved<RowFilter>('t201.trade.rowFilter', DEFAULT_ROWS,
    (v) => !!v && typeof v === 'object' && ['open', 'closed', 'gained', 'lost'].every((k) => typeof (v as any)[k] === 'boolean')
      && (v as RowFilter).open !== (v as RowFilter).closed      // Open ⇄ Closed is one toggle: exactly one on
      && ((v as RowFilter).gained || (v as RowFilter).lost));  // result button: All / Gained / Lost
  // Stop loss is ALWAYS on — no stop, no order (Partha 2026-12-15). Only SL ⇄ TSL and the % are chosen.
  const [slPct, setSlPct] = useSaved<number>('t201.trade.slPct', DEFAULT_SL_PCT,
    (v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 90);
  // SL ⇄ TSL, Target, Super order (Partha 2026-12-15) — remembered.
  const [exits, setExits] = useSaved<ExitSettings>('t201.trade.exits', DEFAULT_EXITS, validExits);
  // Instrument from the strike-line tab (NIFTY / NATURAL GAS, Partha 2026-12-16).
  // The halves, keys and rows show ONLY this instrument's trades; balance / planner use all.
  const market = useDeskMarket();
  const mLines = useMemo(() => linesOf(lines, market.key), [lines, market.key]);
  useEffect(() => { setPickedExpiry(null); }, [market.key]);
  // Underlying now (Nifty index / Natural Gas future) → at-the-money default.
  const undKey = `${market.underlyingSeg}:${market.underlyingId}`;
  useTicksVersion(useMemo(() => [undKey], [undKey]), 1000);
  const idx = market.underlyingId ? getTickFromStore(market.underlyingSeg, market.underlyingId) : undefined;
  const atm = atmStrike(idx?.ltp ?? 0, market.step);

  // Expiries: upcoming ones in THIS month + NEXT month (Partha 2026-12-15), nearest first.
  const expiryQuery = trpc.broker.expiryList.useQuery(
    { underlying: market.underlyingId, exchangeSegment: market.underlyingSeg },
    { enabled: !!market.underlyingId, staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const expiries = useMemo(() => twoMonthExpiries(expiryQuery.data ?? [], istToday()), [expiryQuery.data]);

  // Dhan available balance — at start, then after every trade close.
  const marginQuery = trpc.broker.margin.useQuery({ channel: 'live' }, { refetchOnWindowFocus: false, staleTime: Infinity });
  const balance = marginQuery.data?.available ?? 0;
  const closedCount = useMemo(() => lines.filter((l) => l.status === 'CLOSED').length, [lines]);
  const lastClosed = useRef(closedCount);
  useEffect(() => {
    if (closedCount > lastClosed.current) void marginQuery.refetch();
    lastClosed.current = closedCount;
  }, [closedCount, marginQuery]);
  // Whole capital = Dhan's own START-OF-DAY balance (`sodLimit`, sent as `total`) — Partha 2026-12-16:
  // the old "first balance this browser read today" could stick on a stale early-morning figure.
  // Fallback only when Dhan sends none: the first balance read today (kept for the day).
  const sodBalance = marginQuery.data?.total ?? 0;
  const dayOpenBalance = useMemo(() => {
    const key = `t201.dayOpenBalance.${istToday()}`;
    if (sodBalance > 0) {
      try { window.localStorage.setItem(key, String(sodBalance)); } catch { /* ignore */ }
      return sodBalance;
    }
    if (!(balance > 0)) return null;
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (saved > 0) return saved;
      window.localStorage.setItem(key, String(balance));
    } catch { /* private mode etc. — use the live figure */ }
    return balance;
  }, [balance, sodBalance]);

  const exitMutation = trpc.myOrders.exitLines.useMutation();
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const exit = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    setBusy((b) => new Set([...Array.from(b), ...ids]));
    try {
      const r = await exitMutation.mutateAsync({ lineIds: ids });
      if (r.failed?.length) toast.error(`Exit failed: ${r.failed.map((f: any) => f.error).join('; ')}`);
      else toast.success(`Exit sent (${ids.length} line${ids.length > 1 ? 's' : ''})`);
    } catch (e: any) {
      toast.error(`Exit failed: ${e?.message ?? e}`);
    } finally {
      setBusy((b) => { const n = new Set(b); ids.forEach((i) => n.delete(i)); return n; });
    }
  }, [exitMutation]);

  // Stop loss on trades ALREADY OPEN (Partha 2026-12-15): a settings change is
  // offered to every open panel trade behind a confirm; Cancel puts the setting back.
  const planSl = trpc.executor.planPanelStopLoss.useMutation();
  const applySl = trpc.executor.applyPanelStopLoss.useMutation();
  const appliedSl = useRef(slPct);
  const [slAsk, setSlAsk] = useState<{ slPct: number | null; changes: PanelSlRow[] } | null>(null);
  useEffect(() => {
    if (appliedSl.current === slPct) return;
    // wait for typing in the % box to settle
    const t = setTimeout(async () => {
      const want = slPct;
      try {
        const changes = (await planSl.mutateAsync({ slPct: want })) as PanelSlRow[];
        if (!changes.length) { appliedSl.current = slPct; return; }
        setSlAsk({ slPct: want, changes });
      } catch (e: any) {
        toast.error(`Could not check open trades: ${e?.message ?? e}`);
      }
    }, 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slPct]);
  const confirmSl = async () => {
    if (!slAsk) return;
    try {
      const r = await applySl.mutateAsync({ slPct: slAsk.slPct });
      appliedSl.current = slPct;
      toast.success(`Stop loss updated on ${r.updated.length} open trade${r.updated.length > 1 ? 's' : ''}`);
    } catch (e: any) {
      toast.error(`Stop loss not changed: ${e?.message ?? e}`);
    }
    setSlAsk(null);
  };
  const cancelSl = () => {
    setSlPct(appliedSl.current);
    setSlAsk(null);
  };

  // Today's profit after charges (open trades at the live price) → balance strip colour + day gain %.
  useTicksVersion(useMemo(() => lines.filter((l) => l.status === 'OPEN').map((l) => `${l.exchange}:${l.securityId}`), [lines]), 1000);
  const dayNet = lines.reduce((a, l) => a + lineMoney(l, getTickFromStore(l.exchange, l.securityId)?.ltp ?? null).net, 0);
  // → the top bar's balance section (moved there from this panel, Partha 2026-12-15)
  useEffect(() => { setDayBalance({ dayOpen: dayOpenBalance, now: balance, dayNet: Math.round(dayNet * 100) / 100 }); });
  useEffect(() => () => setDayBalance(null), []);

  const expiry = (pickedExpiry && expiries.includes(pickedExpiry) ? pickedExpiry : expiries[0]) ?? '';
  // Shift+↑ switch to CALL + buy CALL · Shift+↓ switch to PUT + buy PUT · Shift+← exit all CALLs · Shift+→ exit all PUTs.
  const keyActs = useRef<KeyActs>({});
  // Active side: picked with plain ↑ (CALL) / ↓ (PUT); until then the side with open trades, else CALL.
  const [picked, setPicked] = useState<Side | null>(null);
  const [help, setHelp] = useState(false);
  // hold Space → what the next buy would send (Partha 2026-12-15)
  const [peek, setPeek] = useState(false);
  const journeyQ = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  const autoExitOn = (journeyQ.data as { autoExitAtTarget?: boolean } | undefined)?.autoExitAtTarget === true;
  // Reserve guard: size buys from the planner's trading capital, never the reserve.
  const jd = journeyQ.data as { config?: JourneyConfig; closes?: JourneyClose[]; today?: string } | undefined;
  const plan = useMemo(() => {
    if (!jd?.config || !jd.today) return null;
    const st = journeyToday(jd.config, [...(jd.closes ?? []), ...todayFromLines(lines, () => null).closes], jd.today, { net: 0, count: 0 }).state;
    return { capital: st.capital, reserve: st.reserve };
  }, [jd, lines]);
  const inOpen = lines.reduce((a, l) => a + (l.status === 'OPEN' ? l.buyPrice * (l.qty - l.soldQty) * unitsOf(l.contract) : 0), 0);
  const tradable = tradableBalance(balance, plan?.capital ?? null, inOpen);
  const helpRef = useRef(false);
  helpRef.current = help;
  const activeRef = useRef<Side>('ce');
  const autoExitToggle = useRef<(() => void) | null>(null);   // set by the settings strip
  const pctRef = useRef(pct);
  pctRef.current = pct;
  const setPctRef = useRef(setPct);
  setPctRef.current = setPct;
  const exitsRef = useRef(exits);
  exitsRef.current = exits;
  const setExitsRef = useRef(setExits);
  setExitsRef.current = setExits;
  const popupOpen = useRef(false);
  popupOpen.current = slAsk != null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = tradeKey(e);
      if (!k) {
        // never silent: a dropdown / tickbox still has the cursor
        if (!e.repeat && pausedKey(e)) toast.warning('Keys paused — click outside the box first', { id: 'keys-paused' });
        return;
      }
      if (k.act === 'close' && !helpRef.current) return;   // Esc stays free for other dialogs
      e.preventDefault();
      if (k.act === 'peek') { setPeek(true); return; }
      if (k.act === 'help') { setHelp(true); return; }   // shown while ? is held
      if (k.act === 'close') { setHelp(false); return; }
      if (k.act === 'select') { setPicked(k.side as Side); return; }
      if (k.act === 'pct') {
        if (e.repeat) return;
        const next = pctForKey(k.digit!, pctRef.current);
        if (next != null) { setPctRef.current(next); toast.message(`Use Capital ${next}%`); }
        return;
      }
      if (k.act === 'autoExit') {
        if (!e.repeat) autoExitToggle.current?.();
        return;
      }
      if (k.act === 'tsl') {
        if (e.repeat) return;
        const mode = exitsRef.current.slMode === 'SL' ? 'TSL' : 'SL';
        setExitsRef.current({ ...exitsRef.current, slMode: mode });
        toast.message(mode === 'TSL' ? 'Trailing stop loss activated' : 'Stop loss activated');
        return;
      }
      if (k.act === 'super') {
        if (e.repeat) return;
        const on = !exitsRef.current.superOn;
        setExitsRef.current({ ...exitsRef.current, superOn: on });
        toast.message(on ? 'Super order activated' : 'Super order deactivated');
        return;
      }
      if (e.repeat || popupOpen.current) return;   // holding a key never repeats an order
      if (k.act === 'buy' && k.side !== 'active') setPicked(k.side);   // the side bought becomes the active side
      const a = keyActs.current[k.side === 'active' ? activeRef.current : k.side];
      if (a) (k.act === 'buy' ? a.buy : a.exitAll)();
    };
    // Space released / app left → hide the preview
    // ? popup too: closes when the key is let go (Shift may come up first → '/')
    const onUp = (e: KeyboardEvent) => {
      if (e.key === ' ') setPeek(false);
      if (e.key === '?' || e.key === '/') setHelp(false);
    };
    const onBlur = () => { setPeek(false); setHelp(false); };
    // after a pick, hand the cursor back so the trade keys work at once
    const onChange = (e: Event) => { if (isPickField(e.target)) e.target.blur(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('change', onChange, true);
    return () => {
      window.removeEventListener('change', onChange, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
  const activeSide = picked ?? defaultSide(mLines);
  activeRef.current = activeSide;
  const common = { market, lines: mLines, allLines: lines, expiry, atm, balance: tradable, dayOpenBalance, exit, busy, pct, slPct, exits, show, setShow, keyActs };
  return (
    <div data-testid="trade-panel" className="h-full w-full flex flex-col pb-4">
      {/* settings strip at the top, one set for both sides; the balance strip moved to the top bar (Partha 2026-12-15) */}
      <TradeSettings
        lines={lines}
        pct={pct} setPct={setPct}
        expiries={expiries} expiry={expiry} setExpiry={setPickedExpiry}
        slPct={slPct} setSlPct={setSlPct}
        exits={exits} setExits={setExits}
        showAll={showAll} onShowAll={onShowAll}
        autoExitToggle={autoExitToggle}
        tradable={tradable} reserve={plan?.reserve ?? null}
      />
      <Half side="ce" strike={strikes.ce} onStrike={(k) => onStrike('ce', k)} active={activeSide === 'ce'} {...common} />
      <div className="h-px bg-border shrink-0" />
      <Half side="pe" strike={strikes.pe} onStrike={(k) => onStrike('pe', k)} active={activeSide === 'pe'} {...common} />
      {help && <KeyHelp onClose={() => setHelp(false)} />}
      {peek && (
        <OrderPreview
          side={activeSide} o={keyActs.current[activeSide]?.peek} pct={pct} slPct={slPct} exits={exits} autoExit={autoExitOn}
        />
      )}
      {slAsk && <SlConfirm ask={slAsk} busy={applySl.isPending} onConfirm={confirmSl} onCancel={cancelSl} />}
    </div>
  );
}

/** Hold Space: the order the active side's buy key would place, from the settings right now (Partha 2026-12-15). */
function OrderPreview({ side, o, pct, slPct, exits, autoExit }: {
  side: Side; o?: OrderPeek; pct: number; slPct: number; exits: ExitSettings; autoExit: boolean;
}) {
  const isCall = side === 'ce';
  const rows: Array<[string, string]> = o ? [
    ['Side', `${o.label} (${isCall ? 'CE' : 'PE'})`],
    ['Strike', `${o.name ?? 'NIFTY'} ${o.strike.toLocaleString('en-IN')}`],
    ['Expiry', o.expiry ? `${o.expiry.slice(8, 10)}/${o.expiry.slice(5, 7)}/${o.expiry.slice(2, 4)}` : '—'],
    ['Price', o.price > 0 ? `₹${o.price.toFixed(2)}` : '—'],
    ['Use Capital', `${pct}%`],
    ['Lots', `${o.lots} × ${o.lotSize.toLocaleString('en-IN')} = ${(o.lots * o.lotSize).toLocaleString('en-IN')} qty`],
    ['Cost', `₹${o.cost.toLocaleString('en-IN')}`],
    [exits.slMode === 'TSL' ? 'Trailing stop' : 'Stop loss',
      `${slPct}%${o.price > 0 ? ` → ₹${(o.price * (1 - slPct / 100)).toFixed(2)}${exits.slMode === 'TSL' ? ' (trails)' : ''}` : ''}`],
    ['Target', `${exits.tgtPct}%${o.price > 0 ? ` → ₹${(o.price * (1 + exits.tgtPct / 100)).toFixed(2)}` : ''}`],
    ['Super order', exits.superOn ? 'On — Dhan holds stop & target' : 'Off — app watches them'],
    ['Auto exit at target', autoExit ? 'On' : 'Off'],
    ['Order', 'Market · intraday · live'],
  ] : [];
  return (
    <div data-testid="order-preview" className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
      <div className={`pointer-events-auto bg-card border-2 rounded-lg p-4 w-80 shadow-xl text-[0.75rem] ${isCall ? 'border-bullish/60' : 'border-bearish/60'}`}>
        <h3 className="text-sm font-bold text-foreground mb-2">Next order <span className="font-normal text-muted-foreground">({isCall ? 'Shift+↑' : 'Shift+↓'})</span></h3>
        {o ? (
          <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
            {rows.map(([k, v]) => (
              <Fragment key={k}>
                <span className="text-muted-foreground">{k}</span>
                <span data-peek={k} className="text-foreground font-semibold text-right">{v}</span>
              </Fragment>
            ))}
          </div>
        ) : <p className="text-muted-foreground">Loading…</p>}
      </div>
    </div>
  );
}

/** Every trade-panel key (Partha 2026-12-15) — the ? overlay lists these. */
export const KEY_HELP: Array<[string, string]> = [
  ['↑ / ↓', 'Active side: CALL / PUT'],
  ['Shift + ↑', 'Switch to CALL and buy CALL (market, with the settings shown)'],
  ['Shift + ↓', 'Switch to PUT and buy PUT'],
  ['Shift + ←', 'Exit all open CALL trades'],
  ['Shift + →', 'Exit all open PUT trades'],
  ['1 / 7 / 5 / 2', 'Use Capital: 1 = 100% ⇄ 10% · 7 = 75% · 5 = 50% ⇄ 5% · 2 = 25%'],
  ['S', 'Super order on / off'],
  ['T', 'Stop loss ⇄ trailing stop loss'],
  ['X', 'Auto exit at target on / off'],
  ['Space (hold)', 'Show the next order — all its settings'],
  ['? (hold)', 'Show this help'],
];

function KeyHelp({ onClose }: { onClose: () => void }) {
  return (
    <div data-testid="key-help" onClick={onClose} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div onClick={(e) => e.stopPropagation()} className="bg-card border border-border rounded-lg p-4 w-80 shadow-xl text-[0.75rem]">
        <h3 className="text-sm font-bold text-foreground mb-2">Keyboard keys</h3>
        <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {KEY_HELP.map(([k, what]) => (
            <Fragment key={k}>
              <kbd data-help-key className="font-mono font-bold text-info-cyan whitespace-nowrap">{k}</kbd>
              <span className="text-foreground/80">{what}</span>
            </Fragment>
          ))}
        </div>
        <p className="mt-3 text-[0.625rem] text-muted-foreground">Keys don't work while typing in a box / dropdown, or when the bottom bar is blue (app not focused).</p>
      </div>
    </div>
  );
}

/** One open trade's stop-loss change (server: executor.planPanelStopLoss). */
export interface PanelSlRow {
  tradeId: string; label: string; entryPrice: number; ltp: number;
  oldSL: number | null; newSL: number | null; exitsNow: boolean;
}

const px = (n: number | null) => (n == null ? 'none' : n.toFixed(2));

function SlConfirm({ ask, busy, onConfirm, onCancel }: {
  ask: { slPct: number | null; changes: PanelSlRow[] }; busy: boolean; onConfirm: () => void; onCancel: () => void;
}) {
  const n = ask.changes.length;
  const exits = ask.changes.filter((c) => c.exitsNow).length;
  return (
    <div data-testid="sl-confirm" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-card border border-border rounded-lg p-4 max-w-md w-full mx-4 shadow-xl text-[0.6875rem]">
        <h3 className="text-sm font-bold text-foreground mb-2">
          {ask.slPct == null ? `Remove stop loss from ${n} open trade${n > 1 ? 's' : ''}?` : `Set ${ask.slPct}% stop loss on ${n} open trade${n > 1 ? 's' : ''}?`}
        </h3>
        <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 gap-y-0.5 tabular-nums mb-2">
          <span className="text-muted-foreground">Trade</span><span className="text-muted-foreground text-right">Bought</span>
          <span className="text-muted-foreground text-right">Now</span><span className="text-muted-foreground text-right">Stop loss</span>
          {ask.changes.map((c) => (
            <div key={c.tradeId} data-sl-row={c.tradeId} className={`contents ${c.exitsNow ? 'text-bearish font-semibold' : ''}`}>
              <span>{c.label}</span>
              <span className="text-right">{c.entryPrice.toFixed(2)}</span>
              <span className="text-right">{c.ltp.toFixed(2)}</span>
              <span className="text-right">{px(c.oldSL)} → {px(c.newSL)}</span>
            </div>
          ))}
        </div>
        {exits > 0 && (
          <p data-testid="sl-exits-now" className="text-bearish font-semibold mb-2">
            {exits} trade{exits > 1 ? 's are' : ' is'} already below the new stop — {exits > 1 ? 'they' : 'it'} will be SOLD straight away.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button data-testid="sl-cancel" onClick={onCancel}
            className="px-3 py-1 rounded font-medium bg-secondary text-muted-foreground hover:text-foreground">
            Cancel (keep old)
          </button>
          <button data-testid="sl-ok" onClick={onConfirm} disabled={busy}
            className="px-3 py-1 rounded font-bold bg-destructive/20 text-destructive hover:bg-destructive/30 disabled:opacity-50">
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

function Half({
  market, side, strike, onStrike, lines, allLines, expiry, atm, balance, dayOpenBalance, exit, busy, pct, slPct, exits, show, setShow, keyActs, active,
}: {
  market: DeskMarket;
  side: Side;
  strike: number | null;
  onStrike: (k: number | null) => void;
  /** This tab's instrument only — Buy, Exit-all, keys and the points scale use these. */
  lines: LedgerLine[];
  /** Both instruments — the trade ROWS show these (Partha 2026-12-16, option a). */
  allLines: LedgerLine[];
  expiry: string;
  atm: number;
  balance: number;
  dayOpenBalance: number | null;
  exit: (ids: string[]) => void;
  busy: Set<string>;
  pct: number;
  slPct: number;
  exits: ExitSettings;
  show: RowFilter;
  setShow: (f: RowFilter) => void;
  keyActs: React.MutableRefObject<KeyActs>;
  /** Active side — plain ↑ / ↓ switches it; very light green / red (Partha 2026-12-15). */
  active: boolean;
}) {
  const isCall = side === 'ce';
  const label = isCall ? 'CALL' : 'PUT';
  const [sending, setSending] = useState(false);

  const k = strike ?? atm;
  const chainQuery = trpc.broker.optionChain.useQuery(
    { underlying: market.underlyingId, expiry, exchangeSegment: market.underlyingSeg },
    { enabled: !!expiry && !!market.underlyingId, refetchInterval: 15_000, refetchOnWindowFocus: false },
  );
  const rows = (chainQuery.data?.rows ?? []) as ChainRow[];
  // Lot size from the chain; the old 65 fallback is Nifty-only (no guessing for Natural Gas).
  const lotSize = (chainQuery.data as any)?.lotSize > 0 ? (chainQuery.data as any).lotSize : market.key === 'nifty' ? 65 : 0;
  // Money units per order quantity (2026-12-16): Dhan counts MCX options in LOTS, each worth the MCX
  // lot size (Natural Gas 1,250). Nifty = 1. 0 / missing on MCX = lot list not loaded → no buying.
  const rawUnits = Number((chainQuery.data as any)?.unitsPerQty);
  const units = market.key === 'nifty' ? (rawUnits > 0 ? rawUnits : 1) : rawUnits > 0 ? rawUnits : 0;
  // what one lot is worth in units (sizing / cost / preview)
  const lotUnits = lotSize * units;
  const FNO = market.optionSeg;
  const STEP = market.step;
  const NAME = market.short;
  const row = rows.find((r) => r.strike === k);
  const secId = row ? (isCall ? row.callSecurityId : row.putSecurityId) : undefined;

  // Live price of the picked contract + of this side's open trades.
  const open = useMemo(
    () => lines.filter((l) => l.status === 'OPEN' && l.contract.optionType === (isCall ? 'CE' : 'PE')),
    [lines, isCall],
  );
  const seqOf = useMemo(() => new Map(allLines.map((l, i) => [l.id, i + 1])), [allLines]);
  // ALL of this side's trades today (Partha 2026-12-15): open first, then closed; each ordered by
  // the time the order was placed, newest on top (was by strike — changed same day).
  // Rows show BOTH instruments (Partha 2026-12-16, option a); Natural Gas rows carry an "NG" tag.
  const sortSide = (src: LedgerLine[]) => {
    const mine = src.filter((l) => l.contract.optionType === (isCall ? 'CE' : 'PE'));
    const newest = (a: LedgerLine, b: LedgerLine) => b.buyTime - a.buyTime;
    return [...mine.filter((l) => l.status === 'OPEN').sort(newest), ...mine.filter((l) => l.status !== 'OPEN').sort(newest)];
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => sortSide(allLines), [allLines, isCall]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const allMarket = useMemo(() => sortSide(lines), [lines, isCall]);
  const openAny = useMemo(() => all.filter((l) => l.status === 'OPEN'), [all]);
  // each open trade's stop inputs → "locked" column (Partha 2026-12-16)
  const stopsQ = trpc.myOrders.openStops.useQuery(undefined, { refetchInterval: 5_000, refetchOnWindowFocus: false });
  const stopOf = useMemo(() => {
    const m = new Map<string, TrailInfo>();
    for (const s of (stopsQ.data ?? []) as Array<TrailInfo & { lineIds: string[] }>) for (const id of s.lineIds) m.set(id, s);
    return m;
  }, [stopsQ.data]);
  // the scale's trade: newest OPEN trade, else the most recent closed one (all[] is open-first, newest-first)
  const lastTrade = allMarket[0] ?? null;
  const subSig = Array.from(new Set([secId ? `${FNO}:${secId}` : '', ...openAny.map((l) => `${l.exchange}:${l.securityId}`),
    lastTrade ? `${lastTrade.exchange}:${lastTrade.securityId}` : ''].filter(Boolean))).sort().join(',');
  const subs = useMemo<SubscribeInstrument[]>(
    () => Array.from(new Set(subSig ? subSig.split(',') : [])).map((key) => {
      const [exchange, securityId] = key.split(':');
      return { exchange, securityId, mode: 'full' as const };
    }),
    [subSig],
  );
  useFeedSubscriptions(subs);
  useTicksVersion(useMemo(() => (subSig ? subSig.split(',') : []), [subSig]), 300);

  const tick = secId ? getTickFromStore(FNO, secId) : undefined;
  const price = tick && tick.ltp > 0 ? tick.ltp : row ? (isCall ? row.callLTP : row.putLTP) : 0;
  const lots = sizeLots(balance, pct, price, lotUnits, market.key === 'nifty' ? DEFAULT_CHARGES : DEFAULT_MCX_OPTION_CHARGES);

  const place = trpc.executor.placeTrade.useMutation();
  // one buy at a time — a ref, so two fast key presses can't both get through before a re-render
  const inFlight = useRef(false);
  const buy = (e: React.MouseEvent) => {
    if (!isOrderClick(e)) {
      toast.message('Hold Ctrl and click to buy');
      return;
    }
    void sendBuy();
  };
  const sendBuy = async () => {
    if (!BUY_ENABLED || inFlight.current) return;
    // Never size an MCX buy without its real lot size (2026-12-16).
    if (!(units > 0)) { toast.error(`${NAME} lot size not loaded yet — can't size the buy`); return; }
    if (!(lots > 0) || !(price > 0) || !secId || !expiry) {
      toast.error(`Can't buy ${label} yet — no price / lots for ${NAME} ${k}`);
      return;
    }
    inFlight.current = true;
    setSending(true);
    toast.message(`Buying ${lots} lot${lots > 1 ? 's' : ''} ${NAME} ${k} ${isCall ? 'CE' : 'PE'}…`);
    try {
      await place.mutateAsync({
        channel: 'live',
        instrument: market.instrument,
        type: isCall ? 'CALL_BUY' : 'PUT_BUY',
        strike: k,
        entryPrice: price,
        expiry,
        contractSecurityId: secId,
        qty: lots,
        lotSize,
        // Stop (SL or TSL) / target from the settings strip (Partha 2026-12-15).
        ...buyLevels(price, slPct, exits),
        orderType: 'MARKET',
        // No master target / trailing / age exits — only this trade's own levels
        // (held at Dhan when Super order is on) and the 3:25 pm close.
        manualExitOnly: true,
      });
      toast.success(`Buy sent: ${lots} lot${lots > 1 ? 's' : ''} ${NAME} ${k} ${isCall ? 'CE' : 'PE'}`);
    } catch (err: any) {
      toast.error(`Buy failed: ${err?.message ?? err}`);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  // Points scale (Partha 2026-12-15): 0 = buy price of the LAST trade on this side — the newest open one,
  // else the most recent closed one — so the pullback since that entry shows (points + %) before
  // the next entry. No trade today → the picked strike, 0 = now.
  const newest = lastTrade;
  const scaleTick = newest ? getTickFromStore(newest.exchange, newest.securityId) : tick;
  const scaleNow = newest ? scaleTick?.ltp : price;
  const scale = scaleModel(newest ? newest.buyPrice : price, {
    ltp: scaleNow, high: scaleTick?.dayHigh, low: scaleTick?.dayLow,
    others: open.filter((l) => l.id !== newest?.id).map((l) => l.buyPrice),
  });

  const openIds = open.map((l) => l.id);
  const exitAll = () => {
    if (!openIds.length) { toast.message(`No open ${label} trades`); return; }
    if (openIds.some((id) => busy.has(id))) return;   // already exiting
    toast.message(`Exiting ${openIds.length} ${label} trade${openIds.length > 1 ? 's' : ''}…`);
    exit(openIds);
  };
  // the panel's single key listener calls these (latest render's values)
  keyActs.current[side] = {
    buy: () => void sendBuy(), exitAll,
    peek: { label, name: NAME, strike: k, expiry, price, lots, lotSize: lotUnits, cost: Math.round(lots * lotUnits * price) },
  };
  // Money per row once (live price for open trades) → toggles, counts and the bottom total.
  const rowsM = all.map((l) => {
    const isOpen = l.status === 'OPEN';
    const t = isOpen ? getTickFromStore(l.exchange, l.securityId) : undefined;
    return { l, isOpen, m: rowMoney(l, t?.ltp ?? null, dayOpenBalance) };
  });
  const shown = rowsM.filter((r) => rowVisible(show, r.isOpen, r.m.net));
  // Result toggle: counts within the current Open / Closed view.
  const resultMode: ResultMode = show.gained && show.lost ? 'all' : show.gained ? 'gained' : 'lost';
  const inView = rowsM.filter((r) => (r.isOpen ? show.open : show.closed));
  const resultCount = { all: inView.length, gained: inView.filter((r) => r.m.net >= 0).length, lost: inView.filter((r) => r.m.net < 0).length };
  const total = shown.reduce((a, r) => ({ profit: a.profit + r.m.profit, net: a.net + r.m.net }), { profit: 0, net: 0 });

  const renderRow = (l: LedgerLine) => {
            const isOpen = l.status === 'OPEN';
            const t = isOpen ? getTickFromStore(l.exchange, l.securityId) : undefined;
            const m = rowMoney(l, t?.ltp ?? null, dayOpenBalance);
            const lotsLeft = (isOpen ? l.qty - l.soldQty : l.qty) / (l.contract.lotSize || 1);
            return (
              <div key={l.id} data-row={l.id} data-row-status={isOpen ? 'open' : 'closed'}
                className={`grid items-center py-0.5 border-b border-border/30 text-[0.6875rem] tabular-nums ${isOpen ? '' : 'opacity-60'}`}
                style={{ gridTemplateColumns: ROW_COLS }}>
                <span className="text-muted-foreground">{seqOf.get(l.id)}</span>
                {/* order time — every row, right after # (Partha 2026-12-15) */}
                <span data-time className="text-muted-foreground" title={`Bought ${hhmm(l.buyTime, true)}${isOpen ? '' : ` · sold ${l.closedAt ? hhmm(l.closedAt, true) : '—'}`}`}>
                  {hhmm(l.buyTime)}
                </span>
                <span className="text-right pr-2">
                  {l.exchange === 'MCX_COMM' && <span data-ng title="Natural Gas" className="mr-0.5 text-[0.5rem] font-bold text-amber-500">NG</span>}
                  {l.contract.strike}
                </span>
                <span className="text-right pr-2">{lotsLeft}</span>
                {/* buy price (Partha 2026-12-15); hover = sell price on closed rows */}
                <span data-buy className="text-right pr-2" title={`Bought ₹${l.buyPrice.toFixed(2)}${!isOpen && l.sellPrice != null ? ` · sold ₹${l.sellPrice.toFixed(2)}` : ''}`}>{l.buyPrice.toFixed(2)}</span>
                <span data-points className={`text-right pr-2 ${tone(m.points)}`}>{pts(m.points)}</span>
                <Pair top={pc(m.pctUsed)} bottom={pc(m.pctUsedNet)} n={m.profit} nNet={m.net} attr="pct-used" />
                <Pair top={pc(m.pctWhole)} bottom={pc(m.pctWholeNet)} n={m.profit} nNet={m.net} attr="pct-whole" />
                <Pair top={rs(m.profit)} bottom={rs(m.net)} n={m.profit} nNet={m.net} attr="profit" title={`Charges ₹${m.charges.toFixed(2)}`} />
                <Locked info={isOpen ? stopOf.get(l.id) : undefined} ltp={t?.ltp ?? null} qty={(l.qty - l.soldQty) * unitsOf(l.contract)} />
                <span className="text-right">
                  {!isOpen ? null : <button
                    data-testid={`exit-${l.id}`}
                    disabled={busy.has(l.id)}
                    title="Hold Ctrl and click to exit (market)"
                    onClick={(e) => (isOrderClick(e) ? exit([l.id]) : toast.message('Hold Ctrl and click to exit'))}
                    className="rounded bg-bearish/90 px-1.5 py-0.5 text-[0.5625rem] font-bold text-white disabled:opacity-40"
                  >
                    {busy.has(l.id) ? '…' : 'Exit'}
                  </button>}
                </span>
              </div>
            );
  };

  return (
    <section data-half={side} data-active={active || undefined}
      className={`flex-1 min-h-0 flex flex-col px-3 py-2 gap-2 ${active ? (isCall ? 'bg-bullish/[0.05]' : 'bg-bearish/[0.05]') : ''}`}>
      {/* header: side · strike ▲▼ (left) | lots · ₹cost (centre) | price (right) — Partha 2026-12-15 */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
        <div className="flex items-center gap-2 min-w-0">
        <span className={`text-[0.8125rem] font-bold tracking-wider ${isCall ? 'text-bullish' : 'text-bearish'}`}>{label}</span>
        <div className="flex items-center gap-1">
          <span data-strike-pick className="text-[0.875rem] font-bold tabular-nums">{k ? k.toLocaleString('en-IN') : '—'}</span>
          <div className="flex flex-col leading-none">
            <button data-testid={`${side}-up`} className="text-[0.5625rem] text-muted-foreground hover:text-foreground" onClick={() => onStrike(k + STEP)}>▲</button>
            <button data-testid={`${side}-down`} className="text-[0.5625rem] text-muted-foreground hover:text-foreground" onClick={() => onStrike(k - STEP)}>▼</button>
          </div>
          {strike != null && strike !== atm && (
            <button className="ml-1 text-[0.5625rem] text-info-cyan hover:underline" onClick={() => onStrike(null)}>ATM</button>
          )}
        </div>
        </div>
        {/* lots · ₹cost, centred on the header line */}
        <span data-lots-box className="text-[0.6875rem] whitespace-nowrap text-center">
          <b data-lots className="tabular-nums">{lots}</b> lot{lots === 1 ? '' : 's'}
          <span className="text-muted-foreground"> · ₹{Math.round(lots * lotUnits * price).toLocaleString('en-IN')}</span>
        </span>
        {/* price + Buy at the right end of the header line (Partha 2026-12-15); expiry is picked in the settings strip */}
        <div className="justify-self-end flex items-center gap-2">
          <span data-price className="text-[0.875rem] font-bold tabular-nums">{price > 0 ? `₹${price.toFixed(2)}` : '—'}</span>
          <button
            data-testid={`${side}-buy`}
            disabled={!BUY_ENABLED || sending || !(lots > 0) || !(price > 0) || !secId}
            onClick={buy}
            title={!BUY_ENABLED ? 'Buying is switched off until the server side is finished'
              : `Hold Ctrl and click — or press ${isCall ? 'Shift+↑' : 'Shift+↓'} — to buy (market order)`}
            className={`rounded px-3 py-0.5 text-[0.75rem] font-bold text-white disabled:opacity-40 ${isCall ? 'bg-bullish' : 'bg-bearish'}`}
          >
            {sending ? '…' : `Buy ${label}`}
            <kbd data-key-hint className="ml-1.5 text-[0.5625rem] font-normal opacity-75">{isCall ? '⇧↑' : '⇧↓'}</kbd>
          </button>
        </div>
      </div>

      {/* points scale on the LEFT of the trade list (Partha 2026-12-15) */}
      <div className="flex-1 min-h-0 flex gap-1 border-t border-border/50">
      <PointScale m={scale} isCall={isCall} from={newest ? (newest.status === 'OPEN' ? 'open' : 'closed') : null} />
      {/* all of this side's trades today — open (with Exit) then closed (dimmed) */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col pt-1">
        {/* list header: Open ⇄ Closed (left) · total of the rows shown (centre) · Exit all + All/Gained/Lost (right) */}
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[0.5625rem] uppercase tracking-wider text-muted-foreground">
          <div className="flex items-center gap-1 normal-case tracking-normal">
            {/* ONE Open ⇄ Closed toggle (Partha 2026-12-15) */}
            <button
              data-testid={`${side}-show-status`}
              data-mode={show.closed ? 'closed' : 'open'}
              title="Click to switch between open and closed trades"
              // Closed → Open also resets the result button to All (Partha 2026-12-15)
              onClick={() => setShow(show.closed
                ? { open: true, closed: false, gained: true, lost: true }
                : { ...show, open: false, closed: true })}
              className={`rounded border px-1.5 py-0.5 text-[0.5625rem] font-semibold tabular-nums ${STATUS_CHIP[show.closed ? 'closed' : 'open']}`}
            >{show.closed ? `Closed ${rowsM.filter((r) => !r.isOpen).length}` : `Open ${rowsM.filter((r) => r.isOpen).length}`} ⇄</button>
          </div>
          {/* total of the rows shown — before charges, after charges smaller (moved here from the bottom, Partha 2026-12-15) */}
          <span
            data-pair="total"
            data-total-count={shown.length}
            title={`Total of the ${shown.length} trade${shown.length === 1 ? '' : 's'} shown — before charges / after charges (charges ₹${(total.profit - total.net).toFixed(2)})`}
            className="normal-case tracking-normal tabular-nums text-center whitespace-nowrap"
          >
            <span className={`text-[0.75rem] font-bold ${tone(total.profit)}`}>{rs(total.profit)}</span>
            <span className={`ml-1 text-[0.5625rem] ${tone(total.net)}`}>{rs(total.net)}</span>
          </span>
          <div className="flex items-center justify-end gap-2">
          {open.length > 0 && (
            <button
              data-testid={`${side}-exit-all`}
              className="rounded bg-bearish/80 px-2 py-0.5 text-[0.5625rem] font-bold text-white disabled:opacity-40"
              disabled={openIds.some((id) => busy.has(id))}
              title={`Hold Ctrl and click — or press Shift+${isCall ? '←' : '→'} — to exit all (market)`}
              onClick={(e) => (isOrderClick(e) ? exit(openIds) : toast.message('Hold Ctrl and click to exit'))}
            >
              Exit all {label}s
              <kbd data-key-hint className="ml-1 font-normal opacity-75">⇧{isCall ? '←' : '→'}</kbd>
            </button>
          )}
          {/* ONE result button at the right end, cycles All → Gained → Lost (after charges; Partha 2026-12-15) */}
          <button
            data-testid={`${side}-show-result`}
            data-mode={resultMode}
            title="After charges. Click to cycle: All → Gained → Lost"
            onClick={() => setShow({ ...show, ...RESULT_NEXT[resultMode] })}
            className={`rounded border px-1.5 py-0.5 text-[0.5625rem] font-semibold normal-case tracking-normal tabular-nums ${RESULT_CHIP[resultMode]}`}
          >{resultMode === 'all' ? 'All' : resultMode === 'gained' ? 'Gained' : 'Lost'} {resultCount[resultMode]} ⇄</button>
          </div>
        </div>
        {/* column headings: light background + a little space above (Partha 2026-12-15) */}
        <div data-col-head className="mt-1.5 grid rounded-sm bg-secondary/50 text-[0.5625rem] text-muted-foreground border-b border-border/40 py-0.5" style={{ gridTemplateColumns: ROW_COLS }}>
          {['#', 'Time', 'Strike', 'Lots', 'Buy', 'Points', '%', '% capital', 'Profit', 'Locked', ''].map((h, i) => <span key={h} className={i < 2 ? 'text-left' : 'text-right pr-2'}>{h}</span>)}
        </div>
        {/* open trades pinned on top — always in view; only the closed list scrolls (Partha 2026-12-15) */}
        <div data-open-block className="shrink-0 max-h-[60%] overflow-y-auto">
          {shown.filter((r) => r.isOpen).map((r) => renderRow(r.l))}
        </div>
        <div data-closed-block className="flex-1 min-h-0 overflow-y-auto">
          {shown.filter((r) => !r.isOpen).map((r) => renderRow(r.l))}
        </div>
      </div>
      </div>
    </section>
  );
}

/** Upcoming expiries (today included) in this calendar month and the next one, nearest first. */
export function twoMonthExpiries(list: string[], today: string): string[] {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return pickExpiries(list, today, Infinity).filter((e) => e.slice(0, 7) === today.slice(0, 7) || e.slice(0, 7) === next);
}

const ROW_COLS = '1.5rem 2.75rem 3.5rem 2.5rem 3.5rem 3.5rem 1fr 1fr 1fr 4rem 3rem';

/** Profit the stop guarantees now (Partha 2026-12-16): the trailing stop moved up
 *  → "+₹X" green (locked in); still below the buy → "−₹X" red (at risk). Before charges.
 *  Super Orders: Dhan doesn't report the moved stop, so this is worked out the same way. */
function Locked({ info, ltp, qty }: { info?: TrailInfo; ltp: number | null; qty: number }) {
  if (!info) return <span data-locked className="text-right pr-2 text-muted-foreground">—</span>;
  const stop = trailedStop(info, ltp);
  const r = securedRupees(info, ltp, qty);
  const how = info.kind === 'super' ? `Dhan trailing stop (step ₹${info.jump})` : info.kind === 'app' ? `app trailing stop (${info.trailPct}% below high)` : 'fixed stop';
  return (
    <span data-locked className={`text-right pr-2 font-semibold ${r >= 0 ? 'text-bullish' : 'text-bearish'}`}
      title={`Stop now ₹${stop.toFixed(2)} · ${how} · ${r >= 0 ? 'locked in' : 'at risk'} before charges`}>
      {r >= 0 ? '+' : '−'}₹{Math.abs(r).toLocaleString('en-IN')}
    </span>
  );
}

/** Points scale (Partha 2026-12-15): 0 = newest open trade's buy price on this side (no trade →
 *  the current price); today's high / low / now of that strike's premium as points from 0;
 *  older open trades as small ticks. ±100 to start; marks every 5 points; both ends grow in
 *  steps of 5 (Partha 2026-12-15) so 0 stays in the middle. Points only — no ₹. */
export interface ScaleModel { range: number; high: number | null; low: number | null; now: number | null; nowPct: number | null; others: number[] }
export function scaleModel(zero: number, p: { ltp?: number; high?: number; low?: number; others?: number[] }): ScaleModel | null {
  if (!(zero > 0)) return null;
  const off = (v?: number) => (v != null && v > 0 ? Math.round((v - zero) * 100) / 100 : null);
  const high = off(p.high), low = off(p.low), now = off(p.ltp);
  const others = (p.others ?? []).filter((v) => v > 0).map((v) => Math.round((v - zero) * 100) / 100);
  const far = Math.max(0, ...[high, low, now, ...others].map((v) => Math.abs(v ?? 0)));
  const nowPct = now == null ? null : Math.round((now / zero) * 1000) / 10;   // % move from 0 (the last buy)
  return { range: Math.max(100, Math.ceil(far / 5) * 5), high, low, now, nowPct, others };
}
const ptsLabel = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n) >= 10 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)}`;

function PointScale({ m, isCall, from }: { m: ScaleModel | null; isCall: boolean; from: 'open' | 'closed' | null }) {
  if (!m) return <div data-testid="point-scale" data-empty className="w-20 shrink-0" />;
  const y = (v: number) => `${50 - (v / m.range) * 50}%`;
  // within ~4% of the scale's height of "now" → its label would overlap
  const clash = (v: number | null) => v != null && m.now != null && Math.abs(v - m.now) < m.range * 0.08;
  const ticks: number[] = [];
  for (let v = -m.range; v <= m.range; v += 5) ticks.push(v);   // a mark every 5 points
  const marker = (v: number | null, text: string, cls: string, attr: string) => v == null ? null : (
    <div data-mark={attr} data-pts={v} className={`absolute right-0 left-0 flex flex-row-reverse items-center ${cls}`} style={{ top: y(v), transform: 'translateY(-50%)' }}>
      <span className="h-px w-2 bg-current" />
      <span className="mr-0.5 text-[0.5625rem] font-semibold tabular-nums whitespace-nowrap">{text}</span>
    </div>
  );
  return (
    <div data-testid="point-scale" data-range={m.range}
      data-from={from ?? 'now'}
      title={`0 = ${from === 'open' ? 'buy price of your newest open trade' : from === 'closed' ? 'buy price of your last (closed) trade' : 'the current price (no trade on this side today)'}. Now = points and % from there; H / L = today's high / low.`}
      className="relative w-20 shrink-0 my-1 border-r border-border/60">
      {ticks.map((v) => (
        <div key={v} className="absolute right-0 flex flex-row-reverse items-center text-muted-foreground/60" style={{ top: y(v), transform: 'translateY(-50%)' }}>
          <span className={`h-px ${v === 0 ? 'w-3 bg-foreground/70' : v % 25 === 0 ? 'w-2 bg-border' : 'w-1 bg-border/50'}`} />
          {(v === 0 || v % 50 === 0) && <span className="mr-0.5 text-[0.5rem] tabular-nums">{v === 0 ? '0' : ptsLabel(v)}</span>}
        </div>
      ))}
      {m.others.map((v, i) => (
        <div key={`o${i}`} data-mark="other" data-pts={v} className="absolute right-0 h-px w-2.5 bg-info-cyan/70" style={{ top: y(v) }} />
      ))}
      {/* H / L text hides when "now" sits on top of it (only its line stays) — no overlapping labels */}
      {marker(m.high, clash(m.high) ? '' : `H ${ptsLabel(m.high ?? 0)}`, 'text-bullish/80', 'high')}
      {marker(m.low, clash(m.low) ? '' : `L ${ptsLabel(m.low ?? 0)}`, 'text-bearish/80', 'low')}
      {marker(m.now, `${ptsLabel(m.now ?? 0)}${m.nowPct != null && m.nowPct !== 0 ? ` · ${m.nowPct > 0 ? '+' : '−'}${Math.abs(m.nowPct)}%` : ''}`, `${(m.now ?? 0) >= 0 ? 'text-bullish' : 'text-bearish'} z-10 [&>span:last-child]:rounded [&>span:last-child]:px-0.5 ${isCall ? '[&>span:last-child]:bg-bullish/15' : '[&>span:last-child]:bg-bearish/15'}`, 'now')}
    </div>
  );
}

/** Exit settings (Partha 2026-12-15): SL ⇄ TSL, target, Super order (default ON). */
/** Stop AND target are always on — no stop/target, no order (Partha 2026-12-15). */
export interface ExitSettings { slMode: 'SL' | 'TSL'; tgtPct: number; superOn: boolean }
export const DEFAULT_TGT_PCT = 20;
// Super order OFF by default (Partha 2026-12-16): the app holds the stop / target unless switched on.
export const DEFAULT_EXITS: ExitSettings = { slMode: 'SL', tgtPct: DEFAULT_TGT_PCT, superOn: false };
export function validExits(v: unknown): boolean {
  const e = v as ExitSettings;
  return !!e && typeof e === 'object' && (e.slMode === 'SL' || e.slMode === 'TSL')
    && typeof e.superOn === 'boolean' && typeof e.tgtPct === 'number' && e.tgtPct >= 1 && e.tgtPct <= 500;
}
/** What a panel Buy sends for its exits: stop = buy × (1 − SL%), target = buy × (1 + T%),
 *  TSL → trailPercent = SL%; superOrder → held at Dhan. */
export function buyLevels(price: number, slPct: number, x: ExitSettings) {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const tsl = x.slMode === 'TSL';
  return {
    stopLossPrice: r2(price * (1 - slPct / 100)),   // always — no stop, no order
    targetPrice: r2(price * (1 + x.tgtPct / 100)),   // always — no target, no order
    trailingStopEnabled: false,
    ...(tsl ? { trailPercent: slPct } : {}),
    superOrder: x.superOn,
  };
}

/** Trade-list toggles: status (open OR closed — one toggle) AND result after charges (gained ≥ 0 / lost < 0). */
export interface RowFilter { open: boolean; closed: boolean; gained: boolean; lost: boolean }
/** Default = open trades only (Partha 2026-12-15); tap Closed to see the rest. */
export const DEFAULT_ROWS: RowFilter = { open: true, closed: false, gained: true, lost: true };
export type ResultMode = 'all' | 'gained' | 'lost';
/** Chip colour per state (Partha 2026-12-15): Open blue / Closed grey; All neutral / Gained green / Lost red. */
export const STATUS_CHIP = {
  open: 'border-info-cyan/60 bg-info-cyan/20 text-info-cyan',
  closed: 'border-muted-foreground/50 bg-muted/60 text-muted-foreground',
} as const;
export const RESULT_CHIP: Record<ResultMode, string> = {
  all: 'border-foreground/30 bg-secondary text-foreground',
  gained: 'border-bullish/60 bg-bullish/20 text-bullish',
  lost: 'border-bearish/60 bg-bearish/20 text-bearish',
};
/** Result button cycle: All → Gained → Lost → All. */
export const RESULT_NEXT: Record<ResultMode, Pick<RowFilter, 'gained' | 'lost'>> = {
  all: { gained: true, lost: false },
  gained: { gained: false, lost: true },
  lost: { gained: true, lost: true },
};
export function rowVisible(f: RowFilter, isOpen: boolean, net: number): boolean {
  return (isOpen ? f.open : f.closed) && (net < 0 ? f.lost : f.gained);
}

/** SL / Target % presets — pick from a list, no typing (Partha 2026-12-15). */
export const EXIT_PCTS = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50] as const;
/** 250-day plan presets (Partha 2026-12-15): daily target 1–10% (server allows 0.5–20), reserve 0–50%. */
export const DAY_TARGET_PCTS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
export const RESERVE_PCTS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50] as const;
function PctPick({ testId, value, onPick, list = EXIT_PCTS, disabled }: {
  testId: string; value: number; onPick: (v: number) => void; list?: readonly number[]; disabled?: boolean;
}) {
  // an older saved value outside the list still shows (and stays picked) until changed
  const opts = list.includes(value) ? list : [...list, value].sort((a, b) => a - b);
  return (
    <select
      data-testid={testId}
      value={value}
      disabled={disabled}
      onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0) onPick(v); }}
      className="bg-background px-1 tabular-nums text-foreground cursor-pointer outline-none"
    >
      {opts.map((p) => <option key={p} value={p}>{p}%</option>)}
    </select>
  );
}

/**
 * Trade settings strip — at the TOP of the panel, ONE set for both CALL and PUT (Partha 2026-12-15):
 * % of balance, stop loss, expiry, auto exit at target (server), show all trades.
 */
function TradeSettings({
  pct, setPct, expiries, expiry, setExpiry, slPct, setSlPct, exits, setExits, showAll, onShowAll, lines, autoExitToggle,
  tradable, reserve,
}: {
  pct: number; setPct: (p: number) => void;
  expiries: string[]; expiry: string; setExpiry: (e: string) => void;
  slPct: number; setSlPct: (v: number) => void;
  exits: ExitSettings; setExits: (e: ExitSettings) => void;
  showAll: boolean; onShowAll?: (v: boolean) => void;
  lines: LedgerLine[];
  /** The panel's X key calls this. */
  autoExitToggle?: React.MutableRefObject<(() => void) | null>;
  /** Money buys are sized from; the reserve kept out of trading (null = no planner). */
  tradable?: number; reserve?: number | null;
}) {
  const journey = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  const jd = journey.data as { autoExitAtTarget?: boolean; config?: JourneyConfig; today?: string; closes?: JourneyClose[] } | undefined;
  const autoOn = jd?.autoExitAtTarget === true;
  // 250-day target % / reserve % (⚙ moved here from the journey column, Partha 2026-12-15)
  const jToday = jd?.today ?? istToday();
  // Current cycle day — a rates change starts HERE; days already done keep theirs (Partha 2026-12-15).
  const curDay = jd?.config
    ? journeyToday(jd.config, [...(jd.closes ?? []), ...todayFromLines(lines, () => null).closes], jToday, { net: 0, count: 0 }).state.day
    : undefined;
  const rates = jd?.config ? ratesOn(jd.config, jToday, curDay) : null;
  // Picking saves straight away; applies from the current cycle day on — days already done keep their %.
  const saveRates = trpc.journey.setRates.useMutation();
  const pickRates = async (next: { targetPct: number; reservePct: number }) => {
    try {
      await saveRates.mutateAsync({ ...next, fromDay: curDay });
      toast.success(`Daily target ${next.targetPct}% · Reserve ${next.reservePct}% — from Day ${curDay ?? '?'} on`);
    } catch (e: any) {
      toast.error(`Not saved: ${e?.message ?? e}`);
    }
    void journey.refetch();
  };
  const setAuto = trpc.journey.setAutoExit.useMutation();
  const toggleAuto = async (on: boolean) => {
    try {
      await setAuto.mutateAsync({ on });
      toast.success(on ? 'Auto exit activated' : 'Auto exit deactivated');
    } catch (e: any) {
      toast.error(`Could not change: ${e?.message ?? e}`);
    }
    void journey.refetch();
  };
  // X key → flip it (ignored while a change is still being saved)
  if (autoExitToggle) autoExitToggle.current = () => { if (!setAuto.isPending) void toggleAuto(!autoOn); };
  return (
    <div data-testid="trade-settings" className="shrink-0 border-b border-border bg-secondary/20 px-3 py-2.5 flex flex-col gap-1.5 text-[0.6875rem]">
      <div className="flex items-center gap-2 flex-wrap">
        {/* expiry chips LEFT — this month + next month, no label; Use Capital RIGHT (Partha 2026-12-15) */}
        <div data-testid="expiry-chips" className="flex rounded border border-border overflow-hidden" title="Expiry — this month and next month; opens on the nearest each time">
          {expiries.length === 0 && <span className="px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">—</span>}
          {expiries.map((e) => (
            <button
              key={e}
              data-testid={`expiry-${e}`}
              data-active={expiry === e || undefined}
              className={`px-1.5 py-0.5 text-[0.625rem] tabular-nums ${expiry === e ? 'bg-info-cyan/25 text-foreground font-bold' : 'text-muted-foreground hover:bg-secondary/50'}`}
              onClick={() => setExpiry(e)}
            >
              {e.slice(8, 10)}/{e.slice(5, 7)}
            </button>
          ))}
        </div>
        {/* reserve guard (Partha 2026-12-16): buys are sized from this, the reserve stays out */}
        {tradable != null && (
          <span data-testid="tradable" className="ml-auto text-[0.5625rem] text-muted-foreground tabular-nums whitespace-nowrap"
            title="Buys are sized from the planner's trading capital. The reserve (for the loans) is never traded.">
            Tradable <b className="text-foreground">₹{Math.round(tradable).toLocaleString('en-IN')}</b>
            {reserve != null && reserve > 0 && <> · reserve ₹{Math.round(reserve).toLocaleString('en-IN')} kept out</>}
          </span>
        )}
        <span className={`${tradable != null ? '' : 'ml-auto '}text-[0.5625rem] uppercase tracking-wider text-muted-foreground`}>Use Capital</span>
        <div className="flex rounded border border-border overflow-hidden">
          {PCTS.map((p) => (
            <button
              key={p}
              data-testid={`pct-${p}`}
              data-active={pct === p || undefined}
              className={`px-1.5 py-0.5 text-[0.625rem] tabular-nums ${pct === p ? 'bg-info-cyan/25 text-foreground font-bold' : 'text-muted-foreground hover:bg-secondary/50'}`}
              onClick={() => setPct(p)}
              title={`Key: ${String(p)[0]}`}
            >
              {p}%
            </button>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3 flex-wrap">
        {/* toggle + dropdown joined in one box (Partha 2026-12-15) */}
        <div data-testid="sl-group" className="flex items-stretch rounded border border-border overflow-hidden">
          {/* no on/off box: a stop is always required (Partha 2026-12-15). SL ⇄ TSL: fixed stop or trailing stop (stays % below the highest price) */}
          <button
            type="button"
            data-testid="sl-mode"
            data-mode={exits.slMode}
            title={exits.slMode === 'TSL' ? 'Trailing stop: stays % below the highest price — click for a fixed stop' : 'Fixed stop: % below the buy — click for a trailing stop'}
            onClick={(e) => { e.preventDefault(); setExits({ ...exits, slMode: exits.slMode === 'SL' ? 'TSL' : 'SL' }); }}
            className={`px-1.5 font-semibold border-r border-border ${exits.slMode === 'TSL' ? 'bg-warning-amber/20 text-warning-amber' : 'bg-secondary text-foreground'}`}
          >{exits.slMode} ⇄<kbd data-key-hint className="ml-1 text-[0.5625rem] font-normal opacity-60">T</kbd></button>
          <PctPick testId="sl-pct" value={slPct} onPick={setSlPct} />
        </div>
        <div data-testid="tgt-group" className="flex items-stretch rounded border border-border overflow-hidden" title="Sell when the option is up this % from the buy price">
          <span className="px-1.5 font-semibold bg-secondary text-foreground border-r border-border flex items-center">Target</span>
          <PctPick testId="tgt-pct" value={exits.tgtPct} onPick={(v) => setExits({ ...exits, tgtPct: v })} />
        </div>
        <label
          className={`flex items-center gap-1 ${exits.superOn ? 'text-info-cyan font-semibold' : 'text-muted-foreground'}`}
          title="On: stop / target are held AT DHAN as a Super Order (still protected if this app is down); change them later in the Dhan app. Off: this app watches them. Key: S"
        >
          <input data-testid="super" type="checkbox" checked={exits.superOn} onChange={(e) => setExits({ ...exits, superOn: e.target.checked })} />
          Super order
          <kbd data-key-hint className="text-[0.5625rem] font-normal opacity-60">S</kbd>
        </label>
        <label
          title="When on: once today's profit (after charges) reaches the 250-day target, ALL open trades are sold at market — runs on the server, works even with this screen closed. Key: X"
          className={`flex items-center gap-1 ${autoOn ? 'text-bullish font-semibold' : 'text-muted-foreground'}`}
        >
          <input data-testid="auto-exit" type="checkbox" checked={autoOn} disabled={setAuto.isPending} onChange={(e) => void toggleAuto(e.target.checked)} />
          Auto exit at target
          <kbd data-key-hint className="text-[0.5625rem] font-normal opacity-60">X</kbd>
        </label>
        <label className="flex items-center gap-1 text-muted-foreground" title="Strike line: off = only open trades + the last trade">
          <input data-testid="show-all-trades" type="checkbox" checked={showAll} onChange={(e) => onShowAll?.(e.target.checked)} />
          Show all trades
        </label>
        {/* 250-day plan rates — same joined-box dropdowns as SL / Target (Partha 2026-12-15) */}
        {rates && (
          <div className="ml-auto flex items-center gap-2">
            <div data-testid="day-target-group" className="flex items-stretch rounded border border-border overflow-hidden"
              title="250-day plan: daily target % — applies from the current day on; days already done keep theirs">
              <span className="px-1.5 font-semibold bg-secondary text-foreground border-r border-border flex items-center">Daily target</span>
              <PctPick testId="day-target-pct" list={DAY_TARGET_PCTS} value={rates.targetPct} disabled={saveRates.isPending}
                onPick={(v) => void pickRates({ targetPct: v, reservePct: rates.reservePct })} />
            </div>
            <div data-testid="reserve-group" className="flex items-stretch rounded border border-border overflow-hidden"
              title="250-day plan: share of each day's profit kept in reserve — applies from the current day on; days already done keep theirs">
              <span className="px-1.5 font-semibold bg-secondary text-foreground border-r border-border flex items-center">Reserve</span>
              <PctPick testId="reserve-pct" list={RESERVE_PCTS} value={rates.reservePct} disabled={saveRates.isPending}
                onPick={(v) => void pickRates({ targetPct: rates.targetPct, reservePct: v })} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Before charges (top) / after charges (below). */
function Pair({ top, bottom, n, nNet, attr, title }: { top: string; bottom: string; n: number; nNet: number; attr: string; title?: string }) {
  return (
    <span data-pair={attr} title={title ?? 'before charges / after charges'} className="text-right pr-2 leading-[1.1]">
      <span className={`block ${tone(n)}`}>{top}</span>
      <span className={`block text-[0.5625rem] ${tone(nNet)} opacity-80`}>{bottom}</span>
    </span>
  );
}

export default TradePanel;
