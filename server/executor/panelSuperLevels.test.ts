/**
 * T201 trade panel — Super Order levels + app-managed exits (Partha 2026-12-15).
 */
import { describe, it, expect } from "vitest";
import { panelSuperLevels } from "./router";
import { panelExitCheck } from "../portfolio/tickHandler";

describe("panel super order levels", () => {
  it("not a super order → levels unchanged", () => {
    expect(panelSuperLevels({ superOrder: false, entryPrice: 100, stopLoss: 80, takeProfit: null }))
      .toEqual({ superOrder: false, stopLoss: 80, takeProfit: null });
  });
  it("switched-off target → +400%; the stop is never invented (panel requires one)", () => {
    expect(panelSuperLevels({ superOrder: true, entryPrice: 100, stopLoss: 90, takeProfit: null }))
      .toMatchObject({ superOrder: true, stopLoss: 90, takeProfit: 500, trailingJump: undefined });
    expect(panelSuperLevels({ superOrder: true, entryPrice: 100, stopLoss: null, takeProfit: null }).stopLoss).toBeNull();
    expect(panelSuperLevels({ superOrder: true, entryPrice: 100, stopLoss: 80, takeProfit: 120 }))
      .toMatchObject({ stopLoss: 80, takeProfit: 120 });
  });
  it("TSL → trailingJump = 1% of the buy (min ₹0.05)", () => {
    expect(panelSuperLevels({ superOrder: true, entryPrice: 236.88, stopLoss: 190, takeProfit: 300, trailPercent: 20 }).trailingJump).toBe(2.37);
    expect(panelSuperLevels({ superOrder: true, entryPrice: 3, stopLoss: 2, takeProfit: 6, trailPercent: 20 }).trailingJump).toBe(0.05);
  });
});

describe("panel app-managed exits (super order off)", () => {
  const t = (o: Partial<Parameters<typeof panelExitCheck>[0]> = {}) =>
    ({ stopLossPrice: 80, targetPrice: 120, trailPercent: null, peakLtp: 100, entryPrice: 100, ...o });
  it("fixed stop and target", () => {
    expect(panelExitCheck(t(), 100, true)).toEqual({ stop: 80, reason: null });
    expect(panelExitCheck(t(), 79.5, true).reason).toBe("SL_HIT");
    expect(panelExitCheck(t(), 120, true).reason).toBe("TP_HIT");
    expect(panelExitCheck(t({ targetPrice: null }), 500, true).reason).toBeNull();
  });
  it("trailing: stop rises to peak × (1 − %), never below the fixed stop", () => {
    expect(panelExitCheck(t({ trailPercent: 20, peakLtp: 100 }), 100, true).stop).toBe(80);
    const up = panelExitCheck(t({ trailPercent: 20, peakLtp: 150, targetPrice: null }), 140, true);
    expect(up).toEqual({ stop: 120, reason: null });
    expect(panelExitCheck(t({ trailPercent: 20, peakLtp: 150, targetPrice: null }), 119, true)).toEqual({ stop: 120, reason: "TSL_HIT" });
  });
  it("no stop set → trailing does nothing", () => {
    expect(panelExitCheck(t({ stopLossPrice: null, trailPercent: 20, peakLtp: 150, targetPrice: null }), 1, true)).toEqual({ stop: null, reason: null });
  });
});
