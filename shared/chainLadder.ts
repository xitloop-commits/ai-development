/**
 * chainLadder — pure option-chain helpers shared by the NewDesk screen and the
 * server chain recorder (T199).
 *
 * Kept free of React / IO so the rules (which expiries, where Nifty really is,
 * which strikes are shown, who is acting, when an alert fires) are unit-tested
 * on their own and the server and screen can never disagree.
 */

/** How many expiries the tab strip shows: current week + next 5. */
export const EXPIRY_COUNT = 6;
/** Strikes shown either side of ATM. */
export const STRIKES_EACH_SIDE = 20;

/** Today's date in IST as YYYY-MM-DD (expiries are IST calendar dates). */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/**
 * Upcoming expiries, nearest first, today included (expiry day still trades).
 * Dates are ISO YYYY-MM-DD, so string comparison is date comparison.
 */
export function pickExpiries(list: string[], today: string, count = EXPIRY_COUNT): string[] {
  return [...list].filter((d) => d >= today).sort().slice(0, count);
}

/** Index of the strike nearest spot (ties go to the lower strike). -1 if none. */
export function atmIndex(strikes: number[], spot: number): number {
  let best = -1;
  let bestDist = Infinity;
  strikes.forEach((s, i) => {
    const d = Math.abs(s - spot);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

/**
 * The ladder window: rows sorted LOW → HIGH by strike, ATM ± `each` strikes.
 * Near the edge of the chain it returns what exists rather than padding.
 * (The screen draws it high → low.)
 */
export function ladderWindow<T extends { strike: number }>(
  rows: T[],
  spot: number,
  each = STRIKES_EACH_SIDE,
): { rows: T[]; atmStrike: number | null } {
  const sorted = [...rows].sort((a, b) => a.strike - b.strike);
  const i = atmIndex(sorted.map((r) => r.strike), spot);
  if (i < 0) return { rows: [], atmStrike: null };
  return {
    rows: sorted.slice(Math.max(0, i - each), i + each + 1),
    atmStrike: sorted[i].strike,
  };
}

/** Tab label, e.g. "08 Dec". */
export function expiryLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

/**
 * Where Nifty really is, read from the option prices themselves (put-call
 * parity at the strike where call ≈ put). Used when the live index tick is
 * missing: Dhan's chain `last_price` has been seen 1,900 pts off (2026-12-05).
 * Returns 0 when no strike has both prices.
 */
export function parityForward(rows: Array<{ strike: number; callLTP: number; putLTP: number }>): number {
  let best: { strike: number; callLTP: number; putLTP: number } | null = null;
  for (const r of rows) {
    if (!(r.callLTP > 0 && r.putLTP > 0)) continue;
    if (!best || Math.abs(r.callLTP - r.putLTP) < Math.abs(best.callLTP - best.putLTP)) best = r;
  }
  return best ? best.strike + best.callLTP - best.putLTP : 0;
}

/** Expiry magnet (max pain): the strike where option buyers lose the most. */
export function maxPain(rows: Array<{ strike: number; callOI: number; putOI: number }>): number | null {
  let best: number | null = null;
  let bestPain = Infinity;
  for (const c of rows) {
    let pain = 0;
    for (const r of rows) {
      if (r.strike < c.strike) pain += r.callOI * (c.strike - r.strike);
      else if (r.strike > c.strike) pain += r.putOI * (r.strike - c.strike);
    }
    if (pain < bestPain) {
      bestPain = pain;
      best = c.strike;
    }
  }
  return best;
}

/**
 * Who is acting on one option, from today's position change and price change:
 *   positions up + price up   → buyers adding    (long buildup)
 *   positions up + price down → sellers adding   (short buildup)
 *   positions down + price up → sellers leaving  (short covering)
 *   positions down + price down → buyers leaving (long unwinding)
 * null when either side hasn't moved (no honest label).
 */
export type Buildup = 'buyers_adding' | 'sellers_adding' | 'sellers_leaving' | 'buyers_leaving';
export function whoIsActing(oiChange: number, priceChange: number): Buildup | null {
  if (oiChange === 0 || priceChange === 0) return null;
  if (oiChange > 0) return priceChange > 0 ? 'buyers_adding' : 'sellers_adding';
  return priceChange > 0 ? 'sellers_leaving' : 'buyers_leaving';
}
/**
 * "Who is acting" over the LAST 5 MINUTES (decided with Partha 2026-12-07):
 * the whole-day view said "Sellers adding" on almost every line on an
 * expiry eve (prices decay all day, positions up since yesterday), hiding
 * sellers leaving right now. Positions moving < 0.5% in 5 min = no label.
 */
export const ACTING_MIN_PCT = 0.005;
export function whoIsActingNow(
  oiNow: number,
  oi5: number | null | undefined,
  ltpNow: number,
  ltp5: number | null | undefined,
): Buildup | null {
  if (oi5 == null || ltp5 == null || !(oi5 > 0) || !(ltp5 > 0) || !(ltpNow > 0)) return null;
  const d = oiNow - oi5;
  if (Math.abs(d) < oi5 * ACTING_MIN_PCT) return null;
  return whoIsActing(d, ltpNow - ltp5);
}

export const BUILDUP_LABEL: Record<Buildup, string> = {
  buyers_adding: 'Buyers adding',
  sellers_adding: 'Sellers adding',
  sellers_leaving: 'Sellers leaving',
  buyers_leaving: 'Buyers leaving',
};

/**
 * Which way a line's activity pushes the market (Partha 2026-12-07: "just say
 * up or down"). Calls: buyers adding / sellers leaving → up. Puts: the mirror.
 */
export function marketLean(side: 'ce' | 'pe', b: Buildup): 'up' | 'down' {
  const callUp = b === 'buyers_adding' || b === 'sellers_leaving';
  return (side === 'ce') === callUp ? 'up' : 'down';
}

/** SUDDEN MOVE: positions added in 5 min ≥ 5% of what was there AND ≥ 2 lakh. */
export const SUDDEN_MIN_PCT = 0.05;
export const SUDDEN_MIN_QTY = 200_000;
export function isSuddenMove(oiNow: number, oi5MinAgo: number | null | undefined): boolean {
  if (oi5MinAgo == null || oi5MinAgo <= 0) return false;
  const added = oiNow - oi5MinAgo;
  return added >= SUDDEN_MIN_QTY && added >= oi5MinAgo * SUDDEN_MIN_PCT;
}

/** An option leg alerts at most once per this window. */
export const ALERT_COOLDOWN_MS = 15 * 60_000;

/** NSE cash/F&O session (IST, minutes from midnight). */
const NSE_OPEN_MIN = 9 * 60 + 15;
const NSE_CLOSE_MIN = 15 * 60 + 30;
/** True during NSE trading hours on a weekday (holidays are the caller's job). */
export function isNseSessionIST(now: Date = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const min = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return min >= NSE_OPEN_MIN && min <= NSE_CLOSE_MIN;
}
