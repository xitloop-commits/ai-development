/**
 * Strike line — the middle of the new main screen (T201, Partha 2026-12-15).
 *
 * A VERTICAL Nifty 50 price scale (three-column layout, Partha 2026-12-15):
 *   - centre = strike nearest YESTERDAY'S close; higher strikes up, lower down;
 *   - ±300 points (13 strikes), widening when Nifty or a trade marker goes beyond;
 *   - strikes are horizontal ticks across the line — long at every 100, short at 50;
 *   - call OI LEFT of each tick, put OI RIGHT: positions, today's change %, and a
 *     "stronger / weaker" note from the LAST 5 MINUTES (server chain memory);
 *   - the stretch from yesterday's close to Nifty now is green (above) / red (below);
 *   - Nifty-now marker shows the level, plus the move since the LAST EXIT once there is one;
 *   - trade markers 1, 2, 3… at Nifty's price when the order happened, as tiny
 *     triangles (like the day-low ▼) pointing at the line: CALLS left (▶), PUTS right (◀);
 *     entry blue, exit green (profit) / red (loss) with the points gained / lost.
 *     Open trades + the LAST closed trade in colour; older ones grey (Partha 2026-12-15);
 *   - yesterday's close and today's open markers show how far Nifty now is from
 *     them, in points and % (Partha 2026-12-15).
 */
import { useMemo } from 'react';
import { trpc } from '@/lib/trpc';
import { useFeedSubscriptions, type SubscribeInstrument } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { istToday, pickExpiries } from '@shared/chainLadder';
import type { LedgerLine } from '@shared/orderLedger';
import { hasOpen, linesOf, setMarketKey, useDeskMarket, type MarketKey } from '@/lib/deskMarket';

const TABS: Array<{ key: MarketKey; label: string }> = [
  { key: 'nifty', label: 'NIFTY' },
  { key: 'naturalgas', label: 'NATURAL GAS' },
];

interface ChainRow {
  strike: number;
  callOI: number; callOIChange: number; callSecurityId?: string;
  putOI: number; putOIChange: number; putSecurityId?: string;
}
type Memory = Record<string, { oi5: number | null }>;

export interface SideOI {
  oi: number;
  /** Today's change %, vs yesterday's close OI. null when unknown. */
  chgPct: number | null;
  /** Last 5 minutes: OI rising = stronger, falling = weaker. */
  trend: 'stronger' | 'weaker' | null;
}

// ─── Pure helpers (tested) ────────────────────────────────────────
export function fmtOI(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${(n / 1e5).toFixed(1)} L`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)} K`;
  return `${Math.round(n)}`;
}
const fmtNum = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const signed = (n: number, d = 0) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`;

/** Strike range: ±300 around the centre strike, widened (in 50s) to include every given price. */
/** Yesterday's close on the line — "night" moon (Partha picked option 3, 2026-12-15). */
export const PREV_CLOSE_GLYPH = '\u23FE'; // ⏾
/** Today's open on the line — sun-with-face emoji (Partha picked option 5, 2026-12-15).
 *  An emoji keeps its own colours, so above / below now is no longer shown by colour
 *  (still on data-tone, and in the points / % beside it). */
export const DAY_OPEN_GLYPH = '\u{1F31E}'; // 🌞

export function strikeRange(centre: number, include: number[], step = 50, halfRange = 300): { lo: number; hi: number } {
  let lo = centre - halfRange;
  let hi = centre + halfRange;
  for (const p of include) {
    if (!(p > 0)) continue;
    if (p < lo) lo = Math.floor(p / step) * step;
    if (p > hi) hi = Math.ceil(p / step) * step;
  }
  return { lo, hi };
}

export function sideOI(oi: number, openOI: number, oi5: number | null | undefined): SideOI {
  return {
    oi,
    chgPct: openOI > 0 ? ((oi - openOI) / openOI) * 100 : null,
    trend: oi5 == null || oi5 <= 0 || oi === oi5 ? null : oi > oi5 ? 'stronger' : 'weaker',
  };
}

export interface Marker {
  n: number;
  kind: 'entry' | 'exit';
  /** Calls sit left of the line, puts right. */
  side: 'ce' | 'pe';
  price: number;
  tone: 'blue' | 'green' | 'red';
  /** Exit only: option points gained (+) / lost (−) per unit. */
  points: number | null;
  /** Grey unless the trade is open or the last one closed. */
  faded: boolean;
}

/** Entry / exit markers for today's lines (numbered in order placed). */
export function tradeMarkers(lines: LedgerLine[]): Marker[] {
  // In colour: open trades + the LAST closed trade; older ones grey (Partha 2026-12-15).
  const lastClosed = lines
    .filter((l) => l.status === 'CLOSED' && l.closedAt != null)
    .reduce<LedgerLine | null>((a, l) => (!a || (l.closedAt ?? 0) > (a.closedAt ?? 0) ? l : a), null);
  const out: Marker[] = [];
  lines.forEach((l, i) => {
    const faded = !(l.status === 'OPEN' || l === lastClosed);
    const side = l.contract.optionType === 'PE' ? 'pe' : 'ce';
    if (l.buyNifty) out.push({ n: i + 1, kind: 'entry', side, price: l.buyNifty, tone: 'blue', points: null, faded });
    if (l.sellNifty && l.soldQty > 0 && l.sellPrice != null) {
      const points = Math.round((l.sellPrice - l.buyPrice) * 100) / 100;
      out.push({ n: i + 1, kind: 'exit', side, price: l.sellNifty, tone: points >= 0 ? 'green' : 'red', points, faded });
    }
  });
  return out;
}

/**
 * "Show all trades" switch (Partha 2026-12-15): off → only open trades + the last
 * closed trade; on → every trade (older ones grey).
 */
export function visibleMarkers(markers: Marker[], showAll: boolean): Marker[] {
  return showAll ? markers : markers.filter((m) => !m.faded);
}

/** "+12 pts · +0.05%" — how far Nifty now is from a level. */
export function distance(spot: number, level: number): { pts: number; pct: number } | null {
  if (!(spot > 0) || !(level > 0)) return null;
  return { pts: spot - level, pct: ((spot - level) / level) * 100 };
}

/** Nifty at the most recent exit, if any. */
export function lastExitNifty(lines: LedgerLine[]): number | null {
  let best: LedgerLine | null = null;
  for (const l of lines) if (l.sellNifty && l.closedAt != null && (!best || l.closedAt > (best.closedAt ?? 0))) best = l;
  return best?.sellNifty ?? null;
}

// ─── Component ────────────────────────────────────────────────────
export function StrikeLine({
  lines: allLines,
  picked,
  onPick,
  showAll = false,
}: {
  lines: LedgerLine[];
  /** Strikes picked in the trade panel (highlighted here). */
  picked?: { ce: number | null; pe: number | null };
  /** Click a strike's call OI (left) / put OI (right) → pick it for that half. */
  onPick?: (side: 'ce' | 'pe', strike: number) => void;
  /** "Show all trades" (switch in the trade panel's settings strip): off = open + last trade only. */
  showAll?: boolean;
}) {
  // NIFTY / NATURAL GAS tab (Partha 2026-12-16) — the trade panel follows the same choice.
  const market = useDeskMarket();
  const lines = useMemo(() => linesOf(allLines, market.key), [allLines, market.key]);
  const NAME = market.key === 'nifty' ? 'Nifty' : 'Natural Gas';
  const UND_ID = market.underlyingId;
  const UND_SEG = market.underlyingSeg;
  const FNO = market.optionSeg;
  const STEP = market.step;
  // Nearest expiry's chain: strikes + leg IDs (+ OI fallbacks before ticks arrive).
  const expiryQuery = trpc.broker.expiryList.useQuery(
    { underlying: UND_ID, exchangeSegment: UND_SEG },
    { enabled: !!UND_ID, staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const expiry = useMemo(() => pickExpiries(expiryQuery.data ?? [], istToday())[0] ?? '', [expiryQuery.data]);
  const chainQuery = trpc.broker.optionChain.useQuery(
    { underlying: UND_ID, expiry, exchangeSegment: UND_SEG },
    { enabled: !!expiry && !!UND_ID, refetchInterval: 15_000, refetchOnWindowFocus: false },
  );
  const rows = (chainQuery.data?.rows ?? []) as ChainRow[];

  // Nifty now + yesterday's close (live index tick).
  useTicksVersion(useMemo(() => [`${UND_SEG}:${UND_ID}`], [UND_SEG, UND_ID]), 250);
  const idx = UND_ID ? getTickFromStore(UND_SEG, UND_ID) : undefined;
  const spot = idx && idx.ltp > 0 ? idx.ltp : 0;
  // Yesterday's close: the prev-close packet (sent once, when the server first
  // subscribes) — else the quote packet's "close", which for an index is
  // yesterday's close (25,931.5 on 2026-12-15 while prevClose was 0).
  const prevClose = idx && idx.prevClose > 0 ? idx.prevClose : idx && idx.dayClose > 0 ? idx.dayClose : 0;
  const dayOpen = idx && idx.dayOpen > 0 ? idx.dayOpen : 0;
  const dayHigh = idx && idx.dayHigh > 0 ? idx.dayHigh : 0;
  const dayLow = idx && idx.dayLow > 0 ? idx.dayLow : 0;
  const anchor = prevClose || spot;
  const centre = anchor > 0 ? Math.round(anchor / STEP) * STEP : 0;

  const markers = useMemo(() => visibleMarkers(tradeMarkers(lines), showAll), [lines, showAll]);
  const exitNifty = useMemo(() => lastExitNifty(lines), [lines]);
  const { lo, hi } = useMemo(
    () => strikeRange(centre, [spot, dayHigh, dayLow, ...markers.map((m) => m.price)], STEP, STEP * market.halfSteps),
    [centre, spot, dayHigh, dayLow, markers, STEP, market.halfSteps],
  );
  const strikes = useMemo(() => {
    const s: number[] = [];
    if (centre > 0) for (let k = lo; k <= hi; k += STEP) s.push(k);
    return s;
  }, [centre, lo, hi, STEP]);

  // Live feed for the legs on screen (+ the index).
  const inView = useMemo(() => rows.filter((r) => r.strike >= lo && r.strike <= hi), [rows, lo, hi]);
  const legSig = inView.map((r) => `${r.callSecurityId ?? ''}|${r.putSecurityId ?? ''}`).join(',');
  const subs = useMemo<SubscribeInstrument[]>(() => {
    // 'quote' (not 'ticker') — it carries the day's open for the "from open" points.
    const out: SubscribeInstrument[] = UND_ID ? [{ securityId: UND_ID, exchange: UND_SEG, mode: 'quote' }] : [];
    for (const pair of legSig ? legSig.split(',') : []) {
      const [ce, pe] = pair.split('|');
      if (ce) out.push({ securityId: ce, exchange: FNO, mode: 'full' });
      if (pe) out.push({ securityId: pe, exchange: FNO, mode: 'full' });
    }
    return out;
  }, [legSig, UND_ID, UND_SEG, FNO]);
  useFeedSubscriptions(subs);
  const legIds = useMemo(() => subs.filter((s) => s.exchange === FNO && s.securityId !== UND_ID).map((s) => s.securityId), [subs, FNO, UND_ID]);
  const tickV = useTicksVersion(useMemo(() => legIds.map((id) => `${FNO}:${id}`), [legIds, FNO]), 500);
  const memoryQuery = trpc.broker.chainMemory.useQuery(
    { securityIds: legIds },
    { enabled: legIds.length > 0, refetchInterval: 15_000, refetchOnWindowFocus: false },
  );
  const memory = memoryQuery.data as Memory | undefined;

  const oiBy = useMemo(() => {
    const m = new Map<number, { ce: SideOI | null; pe: SideOI | null }>();
    const leg = (id: string | undefined, restOI: number, restChg: number): SideOI | null => {
      const t = id ? getTickFromStore(FNO, id) : undefined;
      const oi = t && t.oi > 0 ? t.oi : restOI;
      if (!(oi > 0)) return null;
      const openOI = t && t.prevOI > 0 ? t.prevOI : restOI - restChg;
      return sideOI(oi, openOI, id ? memory?.[id]?.oi5 : null);
    };
    for (const r of inView) {
      m.set(r.strike, { ce: leg(r.callSecurityId, r.callOI, r.callOIChange), pe: leg(r.putSecurityId, r.putOI, r.putOIChange) });
    }
    return m;
    // tickV: re-read OI whenever a leg ticks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, memory, tickV]);

  // Tabs on top (Partha 2026-12-16); a dot = that instrument has an open trade.
  const tabs = (
    <div data-testid="market-tabs" className="shrink-0 flex justify-center gap-1 pt-1">
      {TABS.map((t) => {
        const on = t.key === market.key;
        return (
          <button
            key={t.key}
            type="button"
            data-tab={t.key}
            data-active={on || undefined}
            onClick={() => setMarketKey(t.key)}
            className={`relative rounded px-2 py-[2px] text-[0.625rem] font-semibold tracking-wide ${on ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {t.label}
            {hasOpen(allLines, t.key) && (
              <span data-open-dot className="absolute -top-[1px] -right-[1px] h-1.5 w-1.5 rounded-full bg-blue-500" />
            )}
          </button>
        );
      })}
    </div>
  );

  if (!(centre > 0)) {
    return (
      <div className="h-full w-full flex flex-col">
        {tabs}
        <div data-testid="strike-line" className="flex-1 flex items-center justify-center text-[0.75rem] text-muted-foreground">
          Waiting for {NAME}…
        </div>
      </div>
    );
  }

  // Vertical: higher strikes at the TOP (Partha 2026-12-15, three-column layout).
  const y = (p: number) => `${(((hi - p) / (hi - lo)) * 100).toFixed(3)}%`;
  const up = spot >= anchor;
  const segLo = Math.min(anchor, spot || anchor);
  const segHi = Math.max(anchor, spot || anchor);
  const fromOpen = dayOpen > 0 && spot > 0 ? spot - dayOpen : null;
  const since = exitNifty && spot > 0 ? { pts: spot - exitNifty, pct: ((spot - exitNifty) / exitNifty) * 100 } : null;

  return (
    <div className="h-full w-full flex flex-col">
    {tabs}
    <div data-testid="strike-line" className="relative flex-1 min-h-0 w-full select-none">
      {/* inner area keeps the top / bottom labels inside the column */}
      <div className="absolute inset-x-0 top-6 bottom-6">
        {/* the line */}
        <div className="absolute top-0 bottom-0 left-1/2 w-[2px] -translate-x-1/2 bg-border" />
        {/* yesterday's close → now */}
        {spot > 0 && (
          <div
            data-move={up ? 'up' : 'down'}
            className={`absolute left-1/2 w-[4px] -translate-x-1/2 rounded ${up ? 'bg-bullish' : 'bg-bearish'}`}
            style={{ top: y(segHi), height: `calc(${y(segLo)} - ${y(segHi)})` }}
          />
        )}

        {/* strikes: call OI left · tick + strike · put OI right */}
        {strikes.map((k) => {
          const major = k % market.major === 0;
          const o = oiBy.get(k);
          return (
            <div
              key={k}
              data-strike={k}
              data-major={major || undefined}
              className="absolute inset-x-0 -translate-y-1/2 flex items-center"
              style={{ top: y(k) }}
            >
              <button
                type="button"
                data-pick="ce"
                data-picked={picked?.ce === k || undefined}
                title={`Pick ${k} for CALL`}
                onClick={() => onPick?.('ce', k)}
                className={`flex-1 flex justify-end pr-2 rounded ${picked?.ce === k ? 'bg-bullish/15 ring-1 ring-bullish/50' : 'hover:bg-secondary/40'}`}
              >
                <OIBlock side="ce" v={o?.ce ?? null} />
              </button>
              <div className="relative w-[5.5rem] flex items-center justify-center">
                <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[2px] ${major ? 'w-16 bg-foreground/80' : 'w-8 bg-muted-foreground/70'}`} />
                <span className={`relative z-[1] rounded bg-background px-1 tabular-nums ${major ? 'text-[0.6875rem] font-bold text-foreground' : 'text-[0.5625rem] text-muted-foreground'}`}>
                  {k.toLocaleString('en-IN')}
                </span>
              </div>
              <button
                type="button"
                data-pick="pe"
                data-picked={picked?.pe === k || undefined}
                title={`Pick ${k} for PUT`}
                onClick={() => onPick?.('pe', k)}
                className={`flex-1 flex justify-start pl-2 rounded ${picked?.pe === k ? 'bg-bearish/15 ring-1 ring-bearish/50' : 'hover:bg-secondary/40'}`}
              >
                <OIBlock side="pe" v={o?.pe ?? null} />
              </button>
            </div>
          );
        })}

        {/* trade markers: solid arrows pointing at the line — calls left (▶),
            puts right (◀); entry next to the line, exit one step further out
            with its points. Closed trades grey (Partha 2026-12-15). */}
        {markers.map((m) => <TradeArrow key={`${m.kind}-${m.n}`} m={m} top={y(m.price)} name={NAME} />)}

        {/* tiny markers on the line: yesterday's close (yellow night moon ⏾), today's open 🌞
            (emoji — own colours; above/below shown by the points + % beside it) — Partha 2026-12-15 */}
        {prevClose > 0 && (
          <div
            data-mark="prev-close"
            title={`Yesterday's close ${fmtNum(prevClose)}`}
            className="absolute z-[2] left-1/2 -translate-x-1/2 -translate-y-1/2 text-[0.75rem] leading-none text-yellow-400"
            style={{ top: y(prevClose) }}
          >{PREV_CLOSE_GLYPH}</div>
        )}
        {prevClose > 0 && <LevelLabel mark="prev-close" level={prevClose} spot={spot} top={y(prevClose)} />}
        {dayOpen > 0 && (
          <div
            data-mark="day-open"
            data-tone={spot >= dayOpen ? 'green' : 'red'}
            title={`Today's open ${fmtNum(dayOpen)}`}
            className="absolute z-[2] left-1/2 -translate-x-1/2 -translate-y-1/2 text-[0.75rem] leading-none"
            style={{ top: y(dayOpen) }}
          >{DAY_OPEN_GLYPH}</div>
        )}
        {dayOpen > 0 && <LevelLabel mark="day-open" level={dayOpen} spot={spot} top={y(dayOpen)} />}

        {/* day high ▲ / day low ▼ (Partha 2026-12-15) */}
        {dayHigh > 0 && (
          <div
            data-mark="day-high"
            title={`Today's high ${fmtNum(dayHigh)}`}
            className="absolute z-[2] left-1/2 -translate-x-1/2 -translate-y-1/2 text-[0.5rem] leading-none text-muted-foreground"
            style={{ top: y(dayHigh) }}
          >▲</div>
        )}
        {dayLow > 0 && (
          <div
            data-mark="day-low"
            title={`Today's low ${fmtNum(dayLow)}`}
            className="absolute z-[2] left-1/2 -translate-x-1/2 -translate-y-1/2 text-[0.5rem] leading-none text-muted-foreground"
            style={{ top: y(dayLow) }}
          >▼</div>
        )}

        {/* Nifty now (Partha 2026-12-15): the level in the CENTRE on a solid
            green / red label with white text (no dot); move since the LAST EXIT
            around it — points left, % right. */}
        {spot > 0 && (
          <div
            data-testid="nifty-now"
            title={fromOpen != null ? `${signed(fromOpen)} pts from open` : undefined}
            className="absolute z-[4] inset-x-0 -translate-y-1/2 grid grid-cols-[1fr_auto_1fr] items-center gap-1 pointer-events-none"
            style={{ top: y(spot) }}
          >
            <span className="text-right text-[0.5625rem] leading-none tabular-nums">
              {since && <span data-since="pts" className={since.pts >= 0 ? 'text-bullish' : 'text-bearish'}>{signed(since.pts)}</span>}
            </span>
            <span
              data-level
              data-tone={up ? 'green' : 'red'}
              className={`rounded px-1 py-[1px] text-[0.625rem] font-bold leading-none tabular-nums text-white ${up ? 'bg-bullish' : 'bg-bearish'}`}
            >{spot.toLocaleString('en-IN', { maximumFractionDigits: STEP < 50 ? 1 : 0 })}</span>
            <span className="text-left text-[0.5625rem] leading-none tabular-nums">
              {since && <span data-since="pct" className={since.pts >= 0 ? 'text-bullish' : 'text-bearish'}>{signed(since.pct, 2)}%</span>}
            </span>
          </div>
        )}
      </div>
    </div>
    </div>
  );
}

/**
 * Distance of Nifty now from a level, around its marker (Partha 2026-12-15):
 * points just LEFT of the marker, % just RIGHT — "−116 ◆ −0.44%".
 */
function LevelLabel({ mark, level, spot, top }: { mark: string; level: number; spot: number; top: string }) {
  const d = distance(spot, level);
  if (!d) return null;
  const cls = `absolute z-[2] -translate-y-1/2 whitespace-nowrap text-[0.5625rem] leading-none tabular-nums ${d.pts >= 0 ? 'text-bullish' : 'text-bearish'}`;
  return (
    <>
      <span data-level-label={mark} data-part="pts" className={cls} style={{ top, right: 'calc(50% + 0.45rem)' }}>{signed(d.pts)}</span>
      <span data-level-label={mark} data-part="pct" className={cls} style={{ top, left: 'calc(50% + 0.45rem)' }}>{signed(d.pct, 2)}%</span>
    </>
  );
}

/**
 * Tiny triangle pointing at the line — same style as the day-low ▼ marker
 * (Partha 2026-12-15): ▶ for calls (left of the line), ◀ for puts (right).
 * No trade number (Partha 2026-12-15); an exit shows its points just beside it.
 */
function TradeArrow({ m, top, name = 'Nifty' }: { m: Marker; top: string; name?: string }) {
  const left = m.side === 'ce';
  // entry right next to the line, exit one step further out
  const gap = m.kind === 'entry' ? '0.25rem' : '1rem';
  const colour = m.faded
    ? 'text-muted-foreground/50'
    : m.tone === 'blue' ? 'text-blue-500' : m.tone === 'green' ? 'text-bullish' : 'text-bearish';
  const glyph = <span className="text-[0.5rem] leading-none">{left ? '▶' : '◀'}</span>;
  const pts = m.points != null && (
    <span data-points className="text-[0.5rem] leading-none font-semibold tabular-nums">{signed(m.points, 1)}</span>
  );
  return (
    <div
      data-marker={`${m.kind}-${m.n}`}
      data-side={m.side}
      data-tone={m.tone}
      data-faded={m.faded || undefined}
      title={`${m.side === 'ce' ? 'CALL' : 'PUT'} ${m.kind === 'entry' ? 'entry' : 'exit'} ${m.n} · ${name} ${fmtNum(m.price)}${m.points != null ? ` · ${signed(m.points, 2)} pts` : ''}`}
      className={`absolute -translate-y-1/2 flex items-center gap-[2px] ${colour} ${m.faded ? 'z-[2]' : 'z-[3]'}`}
      style={left ? { top, right: `calc(50% + ${gap})` } : { top, left: `calc(50% + ${gap})` }}
    >
      {left ? <>{pts}{glyph}</> : <>{glyph}{pts}</>}
    </div>
  );
}

function OIBlock({ side, v }: { side: 'ce' | 'pe'; v: SideOI | null }) {
  if (!v) return null;
  const parts = [
    <span key="tr" data-trend={v.trend ?? undefined} className={v.trend === 'stronger' ? 'text-foreground font-semibold' : 'text-muted-foreground'}>
      {v.trend === 'stronger' ? 'stronger ▲' : v.trend === 'weaker' ? 'weaker ▼' : ''}
    </span>,
    <span key="chg" data-oi-chg className="text-muted-foreground">{v.chgPct == null ? '—' : `${signed(v.chgPct, 1)}%`}</span>,
    <span key="oi" data-oi className={`font-semibold ${side === 'ce' ? 'text-bullish' : 'text-bearish'}`}>{fmtOI(v.oi)}</span>,
  ];
  // Reads towards the line: calls "note · % · OI |", puts "| OI · % · note".
  return (
    <div data-side={side} className="flex items-center gap-1.5 text-[0.625rem] tabular-nums whitespace-nowrap">
      {side === 'ce' ? parts : parts.slice().reverse()}
    </div>
  );
}

export default StrikeLine;
