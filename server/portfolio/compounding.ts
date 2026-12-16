/**
 * Compounding Engine — Pure business logic for the 250-day compounding system.
 *
 * All functions are stateless and operate on data passed in.
 * Persistence is handled by the caller (portfolioRouter / portfolioAgent).
 *
 * Key rules (from PortfolioAgent_Spec_v1.3 §2.1–2.5):
 *   - 75/25 profit split (Trading Pool / Reserve Pool)
 *   - 100% of losses absorbed by Trading Pool only
 *   - Reserve is never debited automatically
 *   - Clawback rewinds day indices, consuming previous Trading Pool profits
 *   - Excess profit cascades forward as Gift Days
 *   - Day Index ≠ calendar day; it is one completed profit cycle
 */
import { unitsOf } from "../../shared/unitsPerQty";
import type {
  CapitalState,
  DayRecord,
  ProfitHistoryEntry,
  DayRating,
  DayStatus,
  Channel,
} from "./state";

// ─── Constants ───────────────────────────────────────────────────

/** Default split (used when the operator hasn't configured one). */
export const TRADING_SPLIT = 0.75;
export const RESERVE_SPLIT = 0.25;
export const DEFAULT_RESERVE_SPLIT_PERCENT = 25;
export const MAX_DAY_INDEX = 250;
export const DEFAULT_TARGET_PERCENT = 5;
export const DEFAULT_INITIAL_FUNDING = 100000;

// ─── Configurable reserve split ──────────────────────────────────
// Operator-tunable fraction of PROFIT routed to the Reserve Pool (the rest
// compounds in the Trading Pool). One global policy for this single-user app —
// loaded from settings at boot (setReserveSplitPercent) and updated when changed
// in Settings → Capital Management. The whole engine (profit split, gift days,
// clawback, projections, seed split) reads reserveSplit()/tradingSplit() so the
// table and projections always agree with the configured value.
let _reserveSplit = DEFAULT_RESERVE_SPLIT_PERCENT / 100;

/** Set the reserve split from a percent (clamped to 0–90). */
export function setReserveSplitPercent(percent: number): void {
  if (!Number.isFinite(percent)) return;
  _reserveSplit = Math.max(0, Math.min(90, percent)) / 100;
}

/** Current reserve split as a percent (0–90). */
export function getReserveSplitPercent(): number {
  return round(_reserveSplit * 100);
}

/** Fraction of profit routed to the Reserve Pool (0–0.9). */
export function reserveSplit(): number {
  return _reserveSplit;
}

/** Fraction of profit that stays in the Trading Pool and compounds (0.1–1). */
export function tradingSplit(): number {
  return 1 - _reserveSplit;
}

// ─── Initialization ──────────────────────────────────────────────

/**
 * Create the initial capital state for a workspace.
 */
export function initializeCapital(
  channel: Channel,
  initialFunding: number = DEFAULT_INITIAL_FUNDING,
  targetPercent: number = DEFAULT_TARGET_PERCENT
): CapitalState {
  const today = new Date().toISOString().slice(0, 10);
  return {
    channel,
    // All seed capital goes to the Trading Pool; the Reserve Pool starts empty
    // and grows only from booked profit (completeDayIndex). The reserve split
    // applies to PROFIT, never to capital.
    tradingPool: round(initialFunding),
    reservePool: 0,
    initialFunding,
    currentDayIndex: 1,
    targetPercent,
    profitHistory: [],
    cumulativePnl: 0,
    cumulativeCharges: 0,
    sessionTradeCount: 0,
    sessionPnl: 0,
    sessionDate: today,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

// ─── Capital Injection ───────────────────────────────────────────

/**
 * Add new capital to the Trading Pool in full.
 *
 * Injected capital is NOT split — the whole amount goes to the Trading Pool and
 * the Reserve Pool is left untouched. The 75/25 split only ever applies to
 * PROFIT earned (see completeDay), so the reserve grows from gains, not from
 * capital the operator tops up. Move money to reserve manually via transferFunds
 * if desired.
 */
export function injectCapital(
  state: CapitalState,
  amount: number
): { tradingPool: number; reservePool: number } {
  return {
    tradingPool: round(state.tradingPool + amount),
    reservePool: state.reservePool,
  };
}

// ─── Day Index Lifecycle ─────────────────────────────────────────

/**
 * Create a new Day Record for the given day index.
 */
export function createDayRecord(
  dayIndex: number,
  tradeCapital: number,
  targetPercent: number,
  originalProjCapital: number,
  channel: Channel,
  status: DayStatus = "ACTIVE"
): DayRecord {
  const targetAmount = round(tradeCapital * targetPercent / 100);
  const projCapital = round(tradeCapital + targetAmount);
  const today = new Date().toISOString().slice(0, 10);

  return {
    dayIndex,
    date: today,
    dateEnd: null,
    tradeCapital,
    targetPercent,
    targetAmount,
    projCapital,
    originalProjCapital,
    actualCapital: tradeCapital,
    deviation: round(tradeCapital - originalProjCapital),
    trades: [],
    totalPnl: 0,
    totalCharges: 0,
    totalQty: 0,
    instruments: [],
    status,
    rating: status === "ACTIVE" ? "future" : "future",
    channel,
  };
}

/**
 * Check if a day is complete (no open positions + P&L >= target).
 * Returns the excess profit if complete, null otherwise.
 */
export function checkDayCompletion(
  dayRecord: DayRecord
): { complete: boolean; excessProfit: number } {
  const hasOpenTrades = dayRecord.trades.some((t) => t.status === "OPEN");
  if (hasOpenTrades) return { complete: false, excessProfit: 0 };

  const netPnl = dayRecord.totalPnl;
  if (netPnl >= dayRecord.targetAmount) {
    return { complete: true, excessProfit: round(netPnl - dayRecord.targetAmount) };
  }

  return { complete: false, excessProfit: 0 };
}

/**
 * Shared LIVE journey (T87) — combined completion/clawback decision across the
 * two live books (live + live). PURE: takes each book's current-day P&L,
 * target, and whether it has an open trade; decides whether the SHARED day
 * completes, claws back, or nothing. Per-account capital is applied by the
 * caller (each book runs completeDayIndex / processClawback on its OWN state).
 *
 * Rules (option a — shared staircase, separate wallets):
 *   - no completion while EITHER book has an open trade
 *   - complete when COMBINED P&L ≥ COMBINED target
 *   - clawback when the COMBINED result is a loss ≥ the COMBINED target
 */
export function checkCombinedDayCompletion(
  books: Array<{ totalPnl: number; targetAmount: number; hasOpen: boolean }>,
): { status: "complete" | "clawback" | "none"; combinedPnl: number; combinedTarget: number } {
  const combinedPnl = round(books.reduce((s, b) => s + b.totalPnl, 0));
  const combinedTarget = round(books.reduce((s, b) => s + b.targetAmount, 0));
  const anyOpen = books.some((b) => b.hasOpen);

  if (anyOpen || combinedTarget <= 0) return { status: "none", combinedPnl, combinedTarget };
  if (combinedPnl >= combinedTarget) return { status: "complete", combinedPnl, combinedTarget };
  if (combinedPnl < 0 && Math.abs(combinedPnl) >= combinedTarget) {
    return { status: "clawback", combinedPnl, combinedTarget };
  }
  return { status: "none", combinedPnl, combinedTarget };
}

/**
 * Complete a day index: apply profit split, generate profit history entry.
 * Returns updated pool values and the profit history entry.
 */
export function completeDayIndex(
  state: CapitalState,
  dayRecord: DayRecord
): {
  tradingPool: number;
  reservePool: number;
  profitEntry: ProfitHistoryEntry;
  rating: DayRating;
} {
  const profit = dayRecord.totalPnl;
  const tradingShare = round(profit * tradingSplit());
  const reserveShare = round(profit * reserveSplit());

  const profitEntry: ProfitHistoryEntry = {
    dayIndex: dayRecord.dayIndex,
    totalProfit: profit,
    tradingPoolShare: tradingShare,
    reservePoolShare: reserveShare,
    consumed: false,
  };

  // Rating based on profit % against trade capital
  const profitPercent = (profit / dayRecord.tradeCapital) * 100;
  let rating: DayRating = "trophy"; // ≥5% single day (Rating 2)
  if (profitPercent >= 50) rating = "jackpot";       // ≥50% (Rating 5: 🏆🏆👑💰)
  else if (profitPercent >= 20) rating = "crown";     // ≥20% (Rating 4: 🏆👑)
  else if (profitPercent >= 10) rating = "double_trophy"; // ≥10% (Rating 3: 🏆🏆)

  return {
    tradingPool: round(state.tradingPool + tradingShare),
    reservePool: round(state.reservePool + reserveShare),
    profitEntry,
    rating,
  };
}

/**
 * Calculate Gift Days from excess profit.
 * Returns an array of auto-completed day records.
 */
export function calculateGiftDays(
  excessProfit: number,
  startDayIndex: number,
  currentTradingPool: number,
  targetPercent: number,
  originalProjCapitals: (dayIndex: number) => number,
  channel: Channel
): { giftDays: DayRecord[]; remainingExcess: number; finalTradingPool: number } {
  const giftDays: DayRecord[] = [];
  let remaining = excessProfit;
  let pool = currentTradingPool;
  let dayIdx = startDayIndex;

  while (remaining > 0 && dayIdx <= MAX_DAY_INDEX) {
    const target = round(pool * targetPercent / 100);
    if (remaining < target) break;

    const origProj = originalProjCapitals(dayIdx);
    const day = createDayRecord(dayIdx, pool, targetPercent, origProj, channel, "GIFT");
    day.totalPnl = target;
    day.actualCapital = round(pool + target);
    day.deviation = 0;
    day.rating = "gift";
    day.status = "GIFT";

    giftDays.push(day);

    // Apply the configured split on the gift day's profit
    const tradingShare = round(target * tradingSplit());
    pool = round(pool + tradingShare);
    remaining = round(remaining - target);
    dayIdx++;
  }

  return { giftDays, remainingExcess: remaining, finalTradingPool: pool };
}

// ─── Clawback (Loss Adjustment) ─────────────────────────────────

/**
 * Process a loss by clawing back from previous day profits.
 *
 * Rules:
 *   - Loss is absorbed entirely by Trading Pool
 *   - Clawback consumes previous Trading Pool profit shares (newest first)
 *   - Reserve Pool shares are permanently safe
 *   - Fully consumed days are wiped (become future rows)
 *   - Partially consumed days become the new "Today"
 *   - Floor: Day 1 (no backward below Day 1)
 */
export function processClawback(
  loss: number,
  state: CapitalState
): {
  newTradingPool: number;
  newDayIndex: number;
  updatedHistory: ProfitHistoryEntry[];
  consumedDayIndices: number[];
  partialDay: { dayIndex: number; remainingTarget: number } | null;
} {
  let remainingLoss = Math.abs(loss);
  const history = [...state.profitHistory];
  const consumedDayIndices: number[] = [];
  let partialDay: { dayIndex: number; remainingTarget: number } | null = null;
  /**
   * T96 — the pool is debited by what is ACTUALLY consumed from booked profit,
   * not by the raw loss.
   *
   * It used to be `tradingPool − |loss|` regardless of history, which meant:
   *   1. with an empty history it "clawed back" profit that was never banked,
   *      taking the loss straight out of SEED capital; and
   *   2. because the caller re-runs on every trade close while the day is still
   *      under target, the same running loss was debited again and again — a
   *      day losing 7,000 drained 36,100 across six closes.
   *
   * Tying the debit to consumption fixes both: entries are marked `consumed`, so
   * a second call finds nothing left, consumes 0 and debits 0. Loss beyond the
   * banked profit simply stays in the day's P&L, where it is already counted.
   */
  let consumedFromHistory = 0;

  // Walk backward through profit history (newest first)
  for (let i = history.length - 1; i >= 0 && remainingLoss > 0; i--) {
    const entry = history[i];
    if (entry.consumed) continue;

    if (remainingLoss >= entry.tradingPoolShare) {
      // Fully consume this day
      consumedFromHistory = round(consumedFromHistory + entry.tradingPoolShare);
      remainingLoss = round(remainingLoss - entry.tradingPoolShare);
      entry.consumed = true;
      consumedDayIndices.push(entry.dayIndex);
    } else {
      consumedFromHistory = round(consumedFromHistory + remainingLoss);
      // Partially consume — this becomes the new active day
      const remaining = round(entry.tradingPoolShare - remainingLoss);
      const originalTarget = round(entry.totalProfit);
      const remainingTarget = round(originalTarget - (entry.tradingPoolShare - remaining) / tradingSplit());
      remainingLoss = 0;
      partialDay = { dayIndex: entry.dayIndex, remainingTarget };
    }
  }

  // Determine new day index
  let newDayIndex = state.currentDayIndex;
  if (consumedDayIndices.length > 0) {
    const lowestConsumed = Math.min(...consumedDayIndices);
    newDayIndex = Math.max(1, partialDay ? partialDay.dayIndex : lowestConsumed);
  }

  let newPool = round(state.tradingPool - consumedFromHistory);
  // Floor at 0
  if (newPool < 0) newPool = 0;

  return {
    newTradingPool: round(newPool),
    newDayIndex,
    updatedHistory: history,
    consumedDayIndices,
    partialDay,
  };
}

// ─── Available Capital ───────────────────────────────────────────

/**
 * Calculate available capital (free for new trades).
 */
export function calculateAvailableCapital(
  tradingPool: number,
  openPositionMargin: number
): number {
  return round(Math.max(0, tradingPool - openPositionMargin));
}

/**
 * Calculate position size from capital percentage.
 */
export function calculatePositionSize(
  availableCapital: number,
  capitalPercent: number,
  entryPrice: number,
  lotSize: number = 1
): { qty: number; margin: number } {
  const margin = round(availableCapital * capitalPercent / 100);
  const rawQty = Math.floor(margin / entryPrice);
  const qty = Math.max(lotSize, Math.floor(rawQty / lotSize) * lotSize);
  return { qty, margin: round(qty * entryPrice) };
}

// ─── Future Day Projection ───────────────────────────────────────

/**
 * Generate projected future day rows (not stored, computed on-the-fly).
 */
export function projectFutureDays(
  fromDayIndex: number,
  startingCapital: number,
  targetPercent: number,
  count: number,
  channel: Channel,
  holidays: Set<string> = new Set()
): DayRecord[] {
  const days: DayRecord[] = [];
  let pool = startingCapital;
  const dateObj = new Date();

  for (let i = 0; i < count && fromDayIndex + i <= MAX_DAY_INDEX; i++) {
    const dayIdx = fromDayIndex + i;

    // Skip weekends and holidays for date projection
    while (dateObj.getDay() === 0 || dateObj.getDay() === 6 || holidays.has(dateObj.toISOString().slice(0, 10))) {
      dateObj.setDate(dateObj.getDate() + 1);
    }

    const targetAmount = round(pool * targetPercent / 100);
    const projCapital = round(pool + targetAmount);

    // Original projected capital follows ideal compounding from initial
    const originalProj = projCapital; // simplified — caller can override

    const day: DayRecord = {
      dayIndex: dayIdx,
      date: dateObj.toISOString().slice(0, 10),
      dateEnd: null,
      tradeCapital: pool,
      targetPercent,
      targetAmount,
      projCapital,
      originalProjCapital: originalProj,
      actualCapital: 0,
      deviation: 0,
      trades: [],
      totalPnl: 0,
      totalCharges: 0,
      totalQty: 0,
      instruments: [],
      status: "FUTURE",
      rating: dayIdx === MAX_DAY_INDEX ? "finish" : "future",
      channel,
    };

    days.push(day);

    // Advance: only the trading-pool share of profit compounds
    pool = round(pool + targetAmount * tradingSplit());
    dateObj.setDate(dateObj.getDate() + 1);
  }

  return days;
}

// ─── Quarterly Projection ────────────────────────────────────────

/** Quarter boundaries based on day index (not calendar). */
const _QUARTER_DAYS = 63; // ~250/4 rounded
const QUARTER_BOUNDARIES = [
  { q: 1, startDay: 1,   endDay: 62 },
  { q: 2, startDay: 63,  endDay: 125 },
  { q: 3, startDay: 126, endDay: 188 },
  { q: 4, startDay: 189, endDay: 250 },
];

/**
 * Compute the planned net worth (TP + RP) at a given day index,
 * starting from initial funding with the configured target %.
 * Uses the same 75/25 split compounding as the 250-day table.
 */
function plannedNetWorthAtDay(
  dayIndex: number,
  initialFunding: number,
  targetPercent: number
): number {
  const rate = targetPercent / 100;
  let tp = initialFunding;   // all capital seeds the trading pool
  let rp = 0;                // reserve grows only from profit
  for (let d = 1; d <= dayIndex; d++) {
    const profit = tp * rate;
    tp += profit * tradingSplit();
    rp += profit * reserveSplit();
  }
  return round(tp + rp);
}

/**
 * Calculate projected capital at end of the current day-index quarter.
 * Quarters are based on trading day index:
 *   Q1 = Day 1–62, Q2 = Day 63–125, Q3 = Day 126–188, Q4 = Day 189–250.
 * Returns the planned net worth (TP + RP) at the quarter boundary.
 */
export function calculateQuarterlyProjection(
  currentTradingPool: number,
  currentReservePool: number,
  currentDayIndex: number,
  daysElapsed: number,
  initialFunding: number = DEFAULT_INITIAL_FUNDING,
  targetPercent: number = DEFAULT_TARGET_PERCENT
): { quarterLabel: string; projectedCapital: number } {
  // Determine which quarter the current day falls in
  const qb = QUARTER_BOUNDARIES.find(b => currentDayIndex >= b.startDay && currentDayIndex <= b.endDay)
    ?? QUARTER_BOUNDARIES[0];
  const quarterLabel = `Q${qb.q}`;
  const projectedCapital = plannedNetWorthAtDay(qb.endDay, initialFunding, targetPercent);
  return { quarterLabel, projectedCapital };
}

/**
 * Calculate projections for all 4 day-index quarters.
 * Each quarter shows:
 *   - plannedCapital: the planned net worth (TP + RP) at the quarter's last day
 *   - deviation: actual current net worth minus planned net worth at current day
 *   - isCurrent: whether the current day index falls in this quarter
 *   - isPast: whether the quarter has already been completed
 *
 * Quarters: Q1 = Day 1–62, Q2 = Day 63–125, Q3 = Day 126–188, Q4 = Day 189–250.
 */
export function calculateAllQuarterlyProjections(
  currentTradingPool: number,
  currentReservePool: number,
  currentDayIndex: number,
  daysElapsed: number,
  initialFunding: number = DEFAULT_INITIAL_FUNDING,
  targetPercent: number = DEFAULT_TARGET_PERCENT
): Array<{
  quarterLabel: string;
  projectedCapital: number;
  deviation: number;
  isCurrent: boolean;
  isPast: boolean;
}> {
  const actualNetWorth = currentTradingPool + currentReservePool;
  // Planned net worth at the current day index (what we should be at right now)
  const plannedAtCurrentDay = plannedNetWorthAtDay(currentDayIndex, initialFunding, targetPercent);
  const currentDeviation = round(actualNetWorth - plannedAtCurrentDay);

  return QUARTER_BOUNDARIES.map(({ q, startDay, endDay }) => {
    const isCurrent = currentDayIndex >= startDay && currentDayIndex <= endDay;
    const isPast = currentDayIndex > endDay;
    const plannedCapital = plannedNetWorthAtDay(endDay, initialFunding, targetPercent);

    return {
      quarterLabel: `Q${q}`,
      projectedCapital: plannedCapital,
      deviation: isCurrent ? currentDeviation : 0,
      isCurrent,
      isPast,
    };
  });
}

// ─── Session Management ──────────────────────────────────────────

/**
 * Check if we need to reset session counters (new calendar day).
 */
export function checkSessionReset(state: CapitalState): boolean {
  const today = new Date().toISOString().slice(0, 10);
  return state.sessionDate !== today;
}

/**
 * Get a reset session state for a new calendar day.
 */
export function resetSession(_state: CapitalState): Partial<CapitalState> {
  return {
    sessionTradeCount: 0,
    sessionPnl: 0,
    sessionDate: new Date().toISOString().slice(0, 10),
  };
}

// ─── Day Record Aggregation ──────────────────────────────────────

/**
 * Recalculate day record aggregates from its trades.
 */
export function recalculateDayAggregates(day: DayRecord): DayRecord {
  const trades = day.trades;
  const instruments = new Set<string>();
  let totalPnl = 0;
  let totalCharges = 0;
  let totalQty = 0;

  for (const trade of trades) {
    instruments.add(trade.instrument);
    totalQty += Math.abs(trade.qty);

    if (trade.status === "OPEN") {
      // Unrealized P&L (gross — charges deducted at day level)
      const direction = trade.type.includes("BUY") ? 1 : -1;
      trade.unrealizedPnl = round((trade.ltp - trade.entryPrice) * trade.qty * unitsOf(trade) * direction);
      totalPnl += trade.unrealizedPnl;
      totalCharges += trade.charges;
    } else {
      // Realized P&L — trade.pnl is already net of charges
      totalPnl += trade.pnl;
      totalCharges += trade.charges;
    }
  }

  // For open trades: totalPnl has gross unrealized, subtract their charges
  // For closed trades: totalPnl already has net pnl, don't subtract charges again
  const openCharges = trades
    .filter((t) => t.status === "OPEN")
    .reduce((sum, t) => sum + t.charges, 0);
  const netPnl = round(totalPnl - openCharges);

  return {
    ...day,
    totalPnl: netPnl,
    totalCharges: round(totalCharges),
    totalQty,
    instruments: Array.from(instruments),
    actualCapital: round(day.tradeCapital + netPnl),
    deviation: round(day.tradeCapital + netPnl - day.originalProjCapital),
  };
}

// ─── Utility ─────────────────────────────────────────────────────

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
