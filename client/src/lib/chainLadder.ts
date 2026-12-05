/**
 * chainLadder — pure helpers for the NewDesk option chain (T199).
 *
 * Kept free of React so the rules (which expiries, which strike is ATM,
 * which rows are shown) are unit-tested on their own.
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
 * The ladder window: rows sorted by strike, ATM ± `each` strikes. Near the edge
 * of the chain it returns what exists rather than padding.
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
