// Nifty heavyweights mood — the 10 biggest Nifty 50 stocks, each green/red,
// plus one weighted light. Display only: Partha places every order himself
// (decided 2026-12-17).
//
// Strip of windows: LIVE | 1m | 2m | 3m | 5m | 10m | 15m (Partha 2026-12-17).
//   'Nm'   — price now vs the price ~N minutes ago
//   'live' — price now vs the previous DIFFERENT price (tick direction)
// Each strip box = weight-averaged % move of the 10 over its window (Reliance
// counts more than HUL); the picked box drives the per-stock colours.

export interface Heavyweight { symbol: string; securityId: string; weight: number }

// NSE_EQ security ids verified via stocks.search 2026-12-17.
// Weights: smart-investing.in, 16 Dec 2026 (unofficial, close to NSE's).
export const HEAVYWEIGHTS: Heavyweight[] = [
  { symbol: 'RELIANCE', securityId: '2885', weight: 8.34 },
  { symbol: 'HDFCBANK', securityId: '1333', weight: 6.74 },
  { symbol: 'BHARTIARTL', securityId: '10604', weight: 6.27 },
  { symbol: 'ICICIBANK', securityId: '4963', weight: 5.84 },
  { symbol: 'SBIN', securityId: '3045', weight: 4.93 },
  { symbol: 'TCS', securityId: '11536', weight: 4.61 },
  { symbol: 'BAJFINANCE', securityId: '317', weight: 3.4 },
  { symbol: 'LT', securityId: '11483', weight: 2.92 },
  { symbol: 'KOTAKBANK', securityId: '1922', weight: 2.55 },
  { symbol: 'HINDUNILVR', securityId: '1394', weight: 2.54 },
];

export const MODES = ['live', '1m', '2m', '3m', '5m', '10m', '15m'] as const;
export type MoodMode = (typeof MODES)[number];
export type Mood = 'green' | 'red' | 'flat';

/** Window length of a mode in ms (live = 0). */
export const windowMsOf = (mode: MoodMode): number => (mode === 'live' ? 0 : parseInt(mode, 10) * 60_000);
/** History kept per stock = the longest window. */
export const WINDOW_MS = 15 * 60_000;
/** Average moves smaller than this (in %) count as flat, not a signal. */
export const FLAT_BAND_PCT = 0.005;

export interface Sample { ts: number; price: number }

/** Per-stock memory: recent samples + the previous different price (live mode). */
export interface StockMemory { samples: Sample[]; last: number | null; prevDiff: number | null }

export const emptyMemory = (): StockMemory => ({ samples: [], last: null, prevDiff: null });

/** Record a price seen at `ts`. Keeps a bit more than the longest window, drops older samples. */
export function record(m: StockMemory, ts: number, price: number, windowMs = WINDOW_MS): void {
  if (!(price > 0)) return;
  if (m.last != null && price !== m.last) m.prevDiff = m.last;
  m.last = price;
  // At most one sample per second (ticks can arrive many times a second).
  const tail = m.samples[m.samples.length - 1];
  if (tail && ts - tail.ts < 1000) return;
  m.samples.push({ ts, price });
  const cutoff = ts - windowMs - 60_000;
  while (m.samples.length > 1 && m.samples[1].ts <= cutoff) m.samples.shift();
}

/**
 * % move for one stock. Nm: vs the last sample at/before (now - N min); while
 * the app has watched for less than that, vs the oldest sample (warming).
 * live: vs the previous different price. null = not enough data.
 */
export function movePct(m: StockMemory, mode: MoodMode, now: number): number | null {
  if (m.last == null) return null;
  let ref: number | null = null;
  if (mode === 'live') ref = m.prevDiff;
  else {
    const target = now - windowMsOf(mode);
    let pick: Sample | undefined;
    for (const s of m.samples) { if (s.ts <= target) pick = s; else break; }
    ref = (pick ?? m.samples[0])?.price ?? null;
  }
  if (ref == null || !(ref > 0)) return null;
  return ((m.last - ref) / ref) * 100;
}

/** True once the mode's window is full (we have a sample at least that old). Live is always warm. */
export function isWarm(m: StockMemory, mode: MoodMode, now: number): boolean {
  return mode === 'live' || (m.samples.length > 0 && m.samples[0].ts <= now - windowMsOf(mode));
}

export function moodOf(pct: number | null, band = 0): Mood {
  if (pct == null || Math.abs(pct) <= band) return 'flat';
  return pct > 0 ? 'green' : 'red';
}

/** Weight-averaged % over the stocks that have data. null when none do. */
export function weightedMove(items: { weight: number; pct: number | null }[]): number | null {
  let w = 0, sum = 0;
  for (const it of items) {
    if (it.pct == null) continue;
    w += it.weight; sum += it.weight * it.pct;
  }
  return w > 0 ? sum / w : null;
}
