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
