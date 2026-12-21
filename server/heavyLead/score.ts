/**
 * Heavyweights lead test - signal rules + scoring (Partha 2026-12-21).
 *
 * Question: do the 10 biggest Nifty stocks move BEFORE Nifty and its options, by
 * enough to pay after the bid/ask gap and charges? Pure functions over recorded
 * one-second snapshots; places no orders and shows nothing on screen.
 *
 * RULES ARE FROZEN BEFORE THE DATA. Do not tune them on the recorded days: a
 * changed rule needs fresh days. The one result that decides is PRIMARY.
 */
import { HEAVYWEIGHTS } from "../../shared/heavyweights";
import { DEFAULT_CHARGES, estimateSingleLegCharges } from "../../shared/chargesEngine";

/** One second of market. null = no fresh price (never carried forward blindly). */
export interface Snap {
  t: number;
  /** Nifty index. */
  n: number | null;
  /** Nifty future: last price. */
  f: number | null;
  /** Per stock, in HEAVYWEIGHTS order: [ltp, day volume, bid qty (5 levels), ask qty (5 levels)]. */
  s: Array<[number, number, number, number] | null>;
  /** Option best quotes: "25450CE" -> [bid, ask]. */
  o: Record<string, [number, number]>;
  /** At-the-money strike. */
  k: number | null;
  /** Option lot size. */
  lot: number;
}

export const WINDOWS_S = [10, 30, 60] as const;
export const HORIZONS_S = [10, 30, 60, 180] as const;
export const RULES = ["full", "gap", "niftyOnly"] as const;
export type Rule = (typeof RULES)[number];
export const PRIMARY = { rule: "full" as Rule, window: 30, horizon: 60 };

/** Stocks must lead (or, for the control, Nifty must move) by this %; ~5 Nifty points. */
export const MIN_MOVE_PCT = 0.02;
export const MIN_AGREE = 7;
export const MIN_VOLUME_BURST = 1.5;
/** A person needs a few seconds to see the light and press Buy. */
export const ENTRY_DELAY_S = 3;
const VOLUME_BASE_S = 300;
/** Accept a snapshot this many seconds late (short gaps); beyond that = no data. */
const TOLERANCE_S = 3;

export type Dir = 1 | -1;

/** Index of the first snapshot at/after `t`, or -1 when missing beyond the tolerance. */
function at(snaps: Snap[], t: number): number {
  let lo = 0, hi = snaps.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (snaps[m].t < t) lo = m + 1; else hi = m; }
  return lo < snaps.length && snaps[lo].t - t <= TOLERANCE_S * 1000 ? lo : -1;
}

const pct = (now: number, then: number) => ((now - then) / then) * 100;

/** Signal at snapshot `i` using only snapshots up to `i`. null = NO SIGNAL. */
export function signalAt(snaps: Snap[], i: number, rule: Rule, windowS: number): Dir | null {
  const now = snaps[i];
  const j = at(snaps, now.t - windowS * 1000);
  if (j < 0 || j >= i) return null;
  const then = snaps[j];
  if (!now.n || !then.n) return null;
  const niftyMove = pct(now.n, then.n);
  if (rule === "niftyOnly") return Math.abs(niftyMove) >= MIN_MOVE_PCT ? (niftyMove > 0 ? 1 : -1) : null;

  let w = 0, sum = 0, up = 0, down = 0, press = 0;
  for (let k = 0; k < HEAVYWEIGHTS.length; k++) {
    const a = now.s[k], b = then.s[k];
    if (!a || !b) return null; // all 10 or nothing
    const m = pct(a[0], b[0]);
    const wt = HEAVYWEIGHTS[k].weight;
    w += wt; sum += wt * m;
    if (m > 0) up++; else if (m < 0) down++;
    const q = a[2] + a[3];
    press += q > 0 ? (wt * (a[2] - a[3])) / q : 0;
  }
  const move = sum / w;
  const gap = move - niftyMove;
  const dir: Dir = gap > 0 ? 1 : -1;
  // Stocks must be moving that way themselves, not just falling less than Nifty.
  if (Math.abs(gap) < MIN_MOVE_PCT || move * dir <= 0 || (dir > 0 ? up : down) < MIN_AGREE) return null;
  if (rule === "gap") return dir;

  if (press * dir <= 0) return null;
  const v = at(snaps, now.t - VOLUME_BASE_S * 1000);
  if (v < 0 || v >= j) return null;
  let recent = 0, base = 0;
  for (let k = 0; k < HEAVYWEIGHTS.length; k++) {
    const a = now.s[k]!, b = then.s[k]!, c = snaps[v].s[k];
    if (!c) return null;
    recent += (a[1] - b[1]) * a[0];
    base += (b[1] - c[1]) * a[0];
  }
  const recentRate = recent / (now.t - then.t), baseRate = base / (then.t - snaps[v].t);
  return baseRate > 0 && recentRate >= MIN_VOLUME_BURST * baseRate ? dir : null;
}

export interface Outcome {
  t: number; dir: Dir;
  /** Nifty points in the signal's direction, from the signal to the horizon. */
  points: number;
  /** Rupees after bid/ask and charges; null = option quote missing. */
  net: number | null;
}

/** Trades of one rule: buy ATM call/put at the ASK 3 s later, sell at the BID after the horizon. No overlaps. */
export function outcomes(snaps: Snap[], rule: Rule, windowS: number, horizonS: number, lots: number): Outcome[] {
  const out: Outcome[] = [];
  let freeAt = 0;
  for (let i = 0; i < snaps.length; i++) {
    if (snaps[i].t < freeAt) continue;
    const dir = signalAt(snaps, i, rule, windowS);
    if (!dir) continue;
    const e = at(snaps, snaps[i].t + ENTRY_DELAY_S * 1000);
    const x = at(snaps, snaps[i].t + (ENTRY_DELAY_S + horizonS) * 1000);
    if (e < 0 || x < 0 || !snaps[x].n) continue;
    freeAt = snaps[x].t;
    const key = snaps[e].k ? `${snaps[e].k}${dir > 0 ? "CE" : "PE"}` : "";
    const buy = snaps[e].o[key]?.[1], sell = snaps[x].o[key]?.[0];
    const qty = snaps[e].lot * lots;
    let net: number | null = null;
    if (buy > 0 && sell > 0 && qty > 0) {
      net = (sell - buy) * qty
        - estimateSingleLegCharges(buy, qty, true, DEFAULT_CHARGES).total
        - estimateSingleLegCharges(sell, qty, false, DEFAULT_CHARGES).total;
    }
    out.push({ t: snaps[i].t, dir, points: (snaps[x].n! - snaps[i].n!) * dir, net });
  }
  return out;
}

export interface Score { signals: number; rightPct: number | null; avgPoints: number | null; priced: number; avgNet: number | null; totalNet: number }

export function summarise(o: Outcome[]): Score {
  const priced = o.filter((x) => x.net != null);
  const totalNet = priced.reduce((a, x) => a + x.net!, 0);
  return {
    signals: o.length,
    rightPct: o.length ? (o.filter((x) => x.points > 0).length / o.length) * 100 : null,
    avgPoints: o.length ? o.reduce((a, x) => a + x.points, 0) / o.length : null,
    priced: priced.length,
    avgNet: priced.length ? totalNet / priced.length : null,
    totalNet,
  };
}

/**
 * Head start check: correlation of the 10 stocks' one-second move with the
 * target's one-second move `lag` seconds later. Real lead = clearly positive at lag >= 1.
 */
export function leadCorrelation(snaps: Snap[], target: "n" | "f", lag: number): number | null {
  const xs: number[] = [], ys: number[] = [];
  const next = (a: Snap, b: Snap) => b.t - a.t <= 1500;
  for (let i = 1; i + lag < snaps.length; i++) {
    const a = snaps[i - 1], b = snaps[i], c = snaps[i + lag - 1], d = snaps[i + lag];
    if (!next(a, b) || !next(c, d) || d.t - b.t > (lag + 1) * 1000) continue;
    const y0 = c[target], y1 = d[target];
    if (!y0 || !y1 || a.s.some((v) => !v) || b.s.some((v) => !v)) continue;
    xs.push(HEAVYWEIGHTS.reduce((acc, h, k) => acc + h.weight * pct(b.s[k]![0], a.s[k]![0]), 0));
    ys.push(pct(y1, y0));
  }
  if (xs.length < 30) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < xs.length; i++) { const p = xs[i] - mx, q = ys[i] - my; xy += p * q; xx += p * p; yy += q * q; }
  return xx > 0 && yy > 0 ? xy / Math.sqrt(xx * yy) : null;
}
