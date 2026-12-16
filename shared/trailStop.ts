/**
 * Where an open trade's stop is NOW, after the trailing stop has moved
 * (Partha 2026-12-16: "show the secured profit from TSL movement").
 *
 * Two kinds of trailing:
 *  - super: Dhan trails the STOP_LOSS_LEG. Every time the price rises one
 *    `jump` above the buy, the stop rises one `jump` too. Dhan does not report
 *    the moved stop (the leg shows price 0), so we work it out the same way.
 *  - app: the app's own trailing stop = highest price × (1 − trail %), never
 *    below the starting stop (server/portfolio/tickHandler.ts panelExitCheck).
 * No trailing → the stop stays where it was set.
 *
 * Pure + shared: the server supplies the inputs, the screen adds the live price.
 */
export interface TrailInfo {
  entry: number;
  /** Stop set at the buy (₹). */
  stop: number;
  /** Highest price seen since the buy (server's record). */
  peak: number | null;
  kind: "super" | "app" | "fixed";
  /** super: ₹ step (Dhan trailingJump). */
  jump?: number;
  /** app: trail % below the highest price. */
  trailPct?: number;
}

const TICK = 0.05;
const toTick = (n: number) => Math.round(Math.round(n / TICK) * TICK * 100) / 100;

/** Current stop price given the latest price (which may be a new high). */
export function trailedStop(t: TrailInfo, ltp: number | null): number {
  const peak = Math.max(t.entry, t.peak ?? t.entry, ltp ?? 0);
  if (t.kind === "super" && t.jump && t.jump > 0) {
    const steps = Math.floor((peak - t.entry) / t.jump + 1e-9);
    return toTick(t.stop + Math.max(0, steps) * t.jump);
  }
  if (t.kind === "app" && t.trailPct && t.trailPct > 0) {
    return Math.max(t.stop, Math.round(peak * (1 - t.trailPct / 100) * 100) / 100);
  }
  return t.stop;
}

/** ₹ the stop guarantees (before charges): + = profit locked, − = still at risk. */
export function securedRupees(t: TrailInfo, ltp: number | null, openQty: number): number {
  return Math.round((trailedStop(t, ltp) - t.entry) * openQty);
}
