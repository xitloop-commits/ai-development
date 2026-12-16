import { describe, it, expect } from "vitest";
import { unitsOf } from "./unitsPerQty";
import { lineMoney, type LedgerLine } from "./orderLedger";

const ng = (extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id: "G1", securityId: "G1", exchange: "MCX_COMM", productType: "INTRADAY",
  contract: { label: "NATURALGAS 355 CE", underlying: "NATURALGAS", strike: 355, optionType: "CE", expiry: "2026-12-23", lotSize: 1, unitsPerQty: 1250 },
  qty: 2, buyPrice: 22.2, buyTime: 1, soldQty: 2, sellPrice: 22.15, closedAt: 2, status: "CLOSED",
  buyCharges: 0, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});

describe("Natural Gas lot fix (2026-12-16)", () => {
  it("missing / zero → 1 (Nifty and old records unchanged)", () => {
    expect(unitsOf(undefined)).toBe(1);
    expect(unitsOf({})).toBe(1);
    expect(unitsOf({ unitsPerQty: 0 })).toBe(1);
    expect(unitsOf({ unitsPerQty: 1250 })).toBe(1250);
  });
  it("money = price move × lots × 1,250 (made-up figures)", () => {
    // 2 lots, −0.05 → −0.05 × 2 × 1,250 = −₹125 (was −₹0.10 before the fix)
    const m = lineMoney(ng(), null);
    expect(m.profit).toBe(-125);
    expect(m.invested).toBe(55_500);
    expect(m.points).toBe(-0.05);
  });
});

describe("MCX option charges (2026-12-16)", () => {
  it("Natural Gas trades use the MCX profile (CTT on sell, MCX fee); Nifty keeps NSE rates", async () => {
    const { chargeRatesForTrade, DEFAULT_CHARGES, DEFAULT_MCX_OPTION_CHARGES, estimateSingleLegCharges } = await import("./chargesEngine");
    expect(chargeRatesForTrade({ strike: 355, type: "CALL_BUY", instrument: "NATURALGAS" })).toBe(DEFAULT_MCX_OPTION_CHARGES);
    expect(chargeRatesForTrade({ strike: 25900, type: "CALL_BUY", instrument: "NIFTY50" })).toBe(DEFAULT_CHARGES);
    // made-up sell: 2 lots × 1,250 at ₹22 = ₹55,000 premium → CTT 0.05% = ₹27.50 (rounded to ₹28)
    const sell = estimateSingleLegCharges(22, 2 * 1250, false, DEFAULT_MCX_OPTION_CHARGES);
    expect(sell.breakdown.find((b) => b.name === "CTT")!.amount).toBe(28);
    expect(sell.breakdown.find((b) => b.name === "STT")).toBeUndefined();
  });
  it("the ledger charges MCX orders with the MCX profile", async () => {
    const { buildLedger } = await import("./orderLedger");
    const { DEFAULT_CHARGES } = await import("./chargesEngine");
    const contract = { label: "NG", underlying: "NATURALGAS", strike: 355, optionType: "CE" as const, expiry: "2026-12-23", lotSize: 1, unitsPerQty: 1250 };
    const fills = [{ orderId: "B", securityId: "G", side: "BUY" as const, qty: 2, price: 22, time: 1, exchange: "MCX_COMM" }];
    const { lines } = buildLedger(fills as any, [], () => contract, DEFAULT_CHARGES);
    expect(lines[0].chargesBreakdown.some((b) => b.name === "Exchange Transaction")).toBe(true);
    // exchange fee 0.0418% of ₹55,000 = ₹22.99
    expect(lines[0].chargesBreakdown.find((b) => b.name === "Exchange Transaction")!.amount).toBeCloseTo(22.99, 1);
  });
});
