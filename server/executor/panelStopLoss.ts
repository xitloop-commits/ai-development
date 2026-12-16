/**
 * Trade-panel stop loss for trades ALREADY OPEN (T201, Partha 2026-12-15).
 *
 * When the settings strip's stop-loss box is ticked / its % changed, every open
 * trade-panel trade (live, manualExitOnly) gets SL = buy price × (1 − %);
 * unticking removes it. Two steps so the screen can confirm first:
 * `planPanelStopLoss` (what would change, which would exit at once) →
 * `applyPanelStopLoss`.
 *
 * Panel trades' stop loss is NOT at Dhan — the app watches it (tickHandler's
 * manualExitOnly branch). So this writes the app's own level only; the normal
 * modifyOrder path would try to change the (already filled) order at Dhan, fail,
 * and mark the trade out of sync.
 */
import { portfolioAgent } from "../portfolio";
import { tickHandler } from "../portfolio/tickHandler";
import type { TradeRecord } from "../portfolio/state";
import type { TrailInfo } from "../../shared/trailStop";

export interface PanelSlChange {
  tradeId: string;
  label: string;
  entryPrice: number;
  ltp: number;
  oldSL: number | null;
  newSL: number | null;
  /** Price is already at / below the new stop → the app sells it straight away. */
  exitsNow: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Open, filled, app-watched panel trade. Super Orders are excluded — their stop
 *  lives at Dhan and Partha changes it in the Dhan app (2026-12-15). */
export function isPanelTrade(t: TradeRecord): boolean {
  return t.status === "OPEN" && !!t.manualExitOnly && !t.entryPending && !t.superOrderId;
}

/** Pure: the change for each open panel trade (`slPct` null = remove the stop loss). */
export function panelSlChanges(trades: TradeRecord[], slPct: number | null): PanelSlChange[] {
  return trades.filter(isPanelTrade).map((t) => {
    const newSL = slPct == null ? null : r2(t.entryPrice * (1 - slPct / 100));
    const ltp = Number(t.ltp) || t.entryPrice;
    return {
      tradeId: t.id,
      label: `${t.instrument} ${t.strike ?? ""} ${/PUT/.test(t.type) ? "PE" : "CE"}`.replace(/\s+/g, " ").trim(),
      entryPrice: t.entryPrice,
      ltp,
      oldSL: t.stopLossPrice ?? null,
      newSL,
      exitsNow: newSL != null && ltp <= newSL,
    };
  });
}

export async function planPanelStopLoss(slPct: number | null): Promise<PanelSlChange[]> {
  const day = await portfolioAgent.ensureCurrentDay("live");
  return panelSlChanges(day.trades, slPct);
}

export async function applyPanelStopLoss(slPct: number | null): Promise<{ updated: PanelSlChange[] }> {
  const changes = await planPanelStopLoss(slPct);
  for (const c of changes) {
    await portfolioAgent.updateTrade("live", c.tradeId, { stopLossPrice: c.newSL });
  }
  // Drop the tick engine's cached copy so the next tick reads the new levels.
  if (changes.length) tickHandler.clearStateCache("live");
  return { updated: changes };
}

// ── Secured profit from the trailing stop (Partha 2026-12-16) ──

/** One open trade's stop inputs, keyed by the order id the trade row uses. */
export interface OpenStop extends TrailInfo { lineIds: string[] }

/** Pure: stop inputs for every open, filled live trade that has a stop. */
export function openStopsOf(trades: TradeRecord[]): OpenStop[] {
  const out: OpenStop[] = [];
  for (const t of trades) {
    if (t.status !== "OPEN" || t.entryPending || !(t.entryPrice > 0)) continue;
    if (!(t.stopLossPrice != null && t.stopLossPrice > 0)) continue;
    const lineIds = Array.from(new Set([t.brokerOrderId, t.superOrderId].filter((x): x is string => !!x).map(String)));
    if (!lineIds.length) continue;
    const trailing = t.trailPercent != null && t.trailPercent > 0;
    const base = { lineIds, entry: t.entryPrice, stop: t.stopLossPrice, peak: t.peakLtp ?? null };
    if (!trailing) out.push({ ...base, kind: "fixed" });
    // Same step the buy sent to Dhan (router.panelSuperLevels): 1% of the buy, min ₹0.05.
    else if (t.superOrderId) out.push({ ...base, kind: "super", jump: Math.max(0.05, r2(t.entryPrice * 0.01)) });
    else out.push({ ...base, kind: "app", trailPct: t.trailPercent });
  }
  return out;
}

export async function openStops(): Promise<OpenStop[]> {
  const day = await portfolioAgent.ensureCurrentDay("live");
  return openStopsOf(day.trades);
}
