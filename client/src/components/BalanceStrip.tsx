/**
 * Day balance strip (T201, Partha 2026-12-15) — lives in the TOP BAR, just before the
 * NSE / MCX lights, as its own section (moved from the top of the trade panel).
 * Values only, words in the tooltips: Dhan available now · day gain %. (The day-open balance
 * moved to the left, after "Day N" — `AppBarDayOpen`, Partha 2026-12-16.)
 * Green text on a profit day, red on a loss day (no background — Partha 2026-12-15). Gain = today's trades after charges (open ones
 * at the live price) ÷ day-open balance — NOT available − day open (that dips while money
 * sits in open trades). The trade panel works the numbers out and publishes them here.
 */
import { useSyncExternalStore } from 'react';

export interface DayBalance {
  /** Balance the day started with (null = not known yet). */
  dayOpen: number | null;
  /** Dhan available now. */
  now: number;
  /** Today's profit after charges (open trades at the live price). */
  dayNet: number;
}

let cur: DayBalance | null = null;
const subs = new Set<() => void>();

export function setDayBalance(b: DayBalance | null): void {
  if (b === cur || (b && cur && b.dayOpen === cur.dayOpen && b.now === cur.now && b.dayNet === cur.dayNet)) return;
  cur = b;
  subs.forEach((f) => f());
}

export function useDayBalance(): DayBalance | null {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => cur,
    () => cur,
  );
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Day-open balance — its own cell on the LEFT of the top bar, right after "Day N"
 *  (Partha 2026-12-16). Dhan's start-of-day balance; hidden off the trade screen. */
export function AppBarDayOpen() {
  const b = useDayBalance();
  if (!b) return null;
  return (
    <div data-testid="appbar-day-open" className="pr-3 flex items-center shrink-0 text-[0.6875rem] font-semibold tabular-nums text-muted-foreground">
      <span data-day-open title="At day open — Dhan's start-of-day balance (base for the % capital column)">
        {b.dayOpen ? inr(b.dayOpen) : '—'}
      </span>
    </div>
  );
}

/** The section itself (Dhan now · day gain %) — hidden while the trade panel isn't on screen. */
export function AppBarBalance() {
  const b = useDayBalance();
  if (!b) return null;
  const { dayOpen, now, dayNet } = b;
  const gainPct = dayOpen && dayOpen > 0 ? (dayNet / dayOpen) * 100 : null;
  return (
    <>
    <div
      data-testid="balance-strip"
      data-day={dayNet > 0 ? 'profit' : dayNet < 0 ? 'loss' : 'flat'}
      className={`px-3 flex items-center gap-3 shrink-0 text-[0.6875rem] font-semibold tabular-nums ${
        dayNet > 0 ? 'text-bullish' : dayNet < 0 ? 'text-bearish' : 'text-muted-foreground'}`}
    >
      <span data-now title="Dhan available now — sizes the lots">
        <b data-balance className="text-foreground">{inr(now)}</b>
      </span>
      <span data-day-gain title={`Day gain — today's profit after charges ${dayNet >= 0 ? '+' : '−'}${inr(Math.abs(dayNet))}, as % of the day-open balance`}>
        {gainPct == null ? '—' : `${gainPct > 0 ? '+' : gainPct < 0 ? '−' : ''}${Math.abs(gainPct).toFixed(2)}%`}
      </span>
    </div>
    {/* its own divider, so nothing doubles up when the section is hidden */}
    <div className="w-px self-stretch bg-border shrink-0" />
    </>
  );
}
