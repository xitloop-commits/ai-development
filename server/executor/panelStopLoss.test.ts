/**
 * T201 — stop loss on trade-panel trades already open (Partha 2026-12-15).
 */
import { describe, it, expect } from "vitest";
import { panelSlChanges } from "./panelStopLoss";
import type { TradeRecord } from "../portfolio/state";

const t = (id: string, over: Partial<TradeRecord> = {}): TradeRecord => ({
  id, instrument: "NIFTY50", type: "CALL_BUY", strike: 25900, entryPrice: 100, ltp: 110,
  status: "OPEN", manualExitOnly: true, stopLossPrice: null, ...over,
} as unknown as TradeRecord);

describe("panel stop loss on open trades", () => {
  it("new SL = buy price × (1 − %), only open panel trades (manual-exit, filled)", () => {
    const out = panelSlChanges([
      t("A"),
      t("B", { type: "PUT_BUY", entryPrice: 80, ltp: 70, stopLossPrice: 60 }),
      t("C", { manualExitOnly: false }),          // not a panel trade
      t("D", { status: "CLOSED" as any }),        // closed
      t("E", { entryPending: true }),             // not filled yet
      t("F", { superOrderId: "SO1" } as any),      // Super Order — changed in the Dhan app, not here
    ], 20);
    expect(out.map((c) => [c.tradeId, c.newSL, c.oldSL, c.exitsNow])).toEqual([
      ["A", 80, null, false],
      ["B", 64, 60, false],
    ]);
    expect(out[1].label).toBe("NIFTY50 25900 PE");
  });

  it("flags a trade already at / below the new stop (it would be sold at once)", () => {
    expect(panelSlChanges([t("A", { ltp: 85 })], 10)[0]).toMatchObject({ newSL: 90, exitsNow: true });
  });

  it("null % = remove the stop loss; nothing exits", () => {
    expect(panelSlChanges([t("A", { stopLossPrice: 80, ltp: 50 })], null)[0]).toMatchObject({ oldSL: 80, newSL: null, exitsNow: false });
  });
});
