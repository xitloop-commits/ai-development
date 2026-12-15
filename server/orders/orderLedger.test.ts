/**
 * T200 — "My orders" ledger rules (agreed with Partha 2026-12-09).
 */
import { describe, it, expect } from "vitest";
import {
  buildLedger,
  clickSelect,
  lineMoney,
  openAverages,
  ordersFromFills,
  sellGroups,
  winners,
  type LedgerContract,
  type LedgerFill,
} from "../../shared/orderLedger";
import { DEFAULT_CHARGES } from "../../shared/chargesEngine";

const LOT = 65;
const CONTRACTS: Record<string, LedgerContract> = {
  CE25000: { label: "NIFTY 25000 CE", underlying: "NIFTY", strike: 25000, optionType: "CE", expiry: "2026-12-15", lotSize: LOT },
  CE25100: { label: "NIFTY 25100 CE", underlying: "NIFTY", strike: 25100, optionType: "CE", expiry: "2026-12-15", lotSize: LOT },
  PE24900: { label: "NIFTY 24900 PE", underlying: "NIFTY", strike: 24900, optionType: "PE", expiry: "2026-12-15", lotSize: LOT },
};
const contractOf = (id: string) => CONTRACTS[id];
let t = 1_000;
const fill = (orderId: string, securityId: string, side: "BUY" | "SELL", lots: number, price: number): LedgerFill =>
  ({ orderId, securityId, side, qty: lots * LOT, price, time: (t += 1000) });

describe("ordersFromFills", () => {
  it("one order filled in pieces = one order at its average price", () => {
    const o = ordersFromFills([
      { orderId: "A", securityId: "CE25000", side: "BUY", qty: 65, price: 100, time: 5 },
      { orderId: "A", securityId: "CE25000", side: "BUY", qty: 130, price: 103, time: 6 },
    ]);
    expect(o).toHaveLength(1);
    expect(o[0].qty).toBe(195);
    expect(o[0].price).toBeCloseTo(102, 6);
    expect(o[0].time).toBe(5);
  });
});

describe("buildLedger — every order its own line, never averaged", () => {
  it("two buys of the same strike stay two lines", () => {
    const { lines } = buildLedger(
      [fill("B1", "CE25000", "BUY", 10, 100), fill("B2", "CE25000", "BUY", 5, 120)],
      [], contractOf, DEFAULT_CHARGES,
    );
    expect(lines.map((l) => [l.id, l.qty, l.buyPrice, l.status])).toEqual([
      ["B1", 650, 100, "OPEN"],
      ["B2", 325, 120, "OPEN"],
    ]);
    expect(lines[0].buyCharges).toBeGreaterThan(20); // ₹20 brokerage + taxes, per order
  });

  it("a sell from outside the screen closes the OLDEST line first (FIFO)", () => {
    const { lines } = buildLedger(
      [fill("B1", "CE25000", "BUY", 10, 100), fill("B2", "CE25000", "BUY", 5, 120), fill("S1", "CE25000", "SELL", 5, 130)],
      [], contractOf, DEFAULT_CHARGES,
    );
    expect(lines[0].soldQty).toBe(325); // 5 of B1's 10 lots
    expect(lines[0].status).toBe("OPEN");
    expect(lines[1].soldQty).toBe(0);
    expect(lineMoney(lines[0], 130).profit).toBe(30 * 650); // 5 lots booked + 5 running at 130
  });

  it("a sell sent for a chosen line closes exactly that line (Partha's +₹1,000 example)", () => {
    const { lines } = buildLedger(
      [fill("B1", "CE25000", "BUY", 10, 100), fill("B2", "CE25000", "BUY", 5, 120), fill("S1", "CE25000", "SELL", 5, 130)],
      [{ sellOrderId: "S1", lines: [{ lineId: "B2", qty: 325 }] }],
      contractOf, DEFAULT_CHARGES,
    );
    expect(lines[0].soldQty).toBe(0);
    expect(lines[1].status).toBe("CLOSED");
    expect(lines[1].sellPrice).toBe(130);
    expect(lineMoney(lines[1], 999).profit).toBe(10 * 325); // closed: live price ignored
  });

  it("totals match whichever line a sell closes", () => {
    const fills = [
      fill("B1", "CE25000", "BUY", 10, 100), fill("B2", "CE25000", "BUY", 5, 120),
      fill("S1", "CE25000", "SELL", 5, 130), fill("S2", "CE25000", "SELL", 10, 130),
    ];
    const sum = (links: any[]) =>
      buildLedger(fills, links, contractOf, DEFAULT_CHARGES).lines.reduce((s, l) => s + lineMoney(l, 0).profit, 0);
    expect(sum([])).toBe(22_750);
    expect(sum([{ sellOrderId: "S1", lines: [{ lineId: "B2", qty: 325 }] }])).toBe(22_750);
  });

  it("one combined sell shares its price and ONE brokerage across the lines it closed", () => {
    const { lines } = buildLedger(
      [fill("B1", "CE25000", "BUY", 2, 100), fill("B2", "CE25000", "BUY", 2, 110), fill("S1", "CE25000", "SELL", 4, 120)],
      [{ sellOrderId: "S1", lines: [{ lineId: "B1", qty: 130 }, { lineId: "B2", qty: 130 }] }],
      contractOf, DEFAULT_CHARGES,
    );
    expect(lines.every((l) => l.status === "CLOSED" && l.sellPrice === 120)).toBe(true);
    const brokerage = (i: number) => lines[i].chargesBreakdown.find((b) => b.name === "Brokerage")!.amount;
    expect(brokerage(0)).toBe(30); // ₹20 own buy + half of the one ₹20 sell
    expect(brokerage(1)).toBe(30);
  });

  it("a sell never touches another contract; leftover is reported, not invented", () => {
    const { lines, unmatchedSellQty } = buildLedger(
      [fill("B1", "CE25000", "BUY", 1, 100), fill("B2", "CE25100", "BUY", 1, 80), fill("S1", "CE25100", "SELL", 3, 90)],
      [], contractOf, DEFAULT_CHARGES,
    );
    expect(lines[0].soldQty).toBe(0);
    expect(lines[1].status).toBe("CLOSED");
    expect(unmatchedSellQty).toBe(130);
  });

  it("a fill on a contract we can't name (stock / future) is left off the screen", () => {
    const { lines } = buildLedger([fill("X", "RELIANCE", "BUY", 1, 1000)], [], contractOf, DEFAULT_CHARGES);
    expect(lines).toHaveLength(0);
  });
});

describe("openAverages", () => {
  it("weights by what is still open and skips closed lines", () => {
    const { lines } = buildLedger(
      [fill("B1", "CE25000", "BUY", 10, 100), fill("B2", "CE25000", "BUY", 5, 120), fill("S1", "CE25000", "SELL", 5, 130)],
      [], contractOf, DEFAULT_CHARGES,
    );
    // FIFO closed 5 of B1 → open: 5 @100 + 5 @120 = 110.
    expect(openAverages(lines).get("CE25000")).toBe(110);
  });
});

describe("tick rules", () => {
  const { lines } = buildLedger(
    [
      fill("L1", "CE25000", "BUY", 1, 100),
      fill("L2", "CE25000", "BUY", 1, 100), // clicked (in loss)
      fill("L3", "PE24900", "BUY", 1, 100), // PE — other side
      fill("L4", "CE25000", "BUY", 1, 100),
      fill("L5", "CE25100", "BUY", 1, 100), // CE but in loss
      fill("L6", "CE25100", "BUY", 1, 100),
    ],
    [], contractOf, DEFAULT_CHARGES,
  );
  const NET: Record<string, number> = { L1: 300, L2: -143, L3: 250, L4: 357, L5: -60, L6: 557 };
  const netOf = (l: { id: string }) => NET[l.id];

  it("click = that line + later lines on the same side that are not in loss", () => {
    expect(clickSelect(lines, "L2", netOf)).toEqual(["L2", "L4", "L6"]);
  });
  it("auto-tick winners = open lines with net > 0", () => {
    expect(winners(lines, netOf)).toEqual(["L1", "L3", "L4", "L6"]);
  });
  it("selected lines group into one sell per contract", () => {
    const g = sellGroups(lines.filter((l) => ["L2", "L4", "L6"].includes(l.id)));
    expect(g).toEqual([
      { securityId: "CE25000", qty: 130, lines: [{ lineId: "L2", qty: 65 }, { lineId: "L4", qty: 65 }] },
      { securityId: "CE25100", qty: 65, lines: [{ lineId: "L6", qty: 65 }] },
    ]);
  });

  it("each line carries Nifty at its entry and at its exit (T201 strike line)", () => {
    const fills = [
      { ...fill("B1", "CE25000", "BUY", 1, 100), nifty: 25_100 },
      { ...fill("B2", "CE25000", "BUY", 1, 105) },
      { ...fill("S1", "CE25000", "SELL", 1, 120), nifty: 25_160 },
    ];
    const { lines } = buildLedger(fills, [], contractOf, DEFAULT_CHARGES);
    expect(lines[0]).toMatchObject({ buyNifty: 25_100, sellNifty: 25_160, status: "CLOSED" });
    expect(lines[1]).toMatchObject({ buyNifty: null, sellNifty: null, status: "OPEN" });
  });
});

// ─── T201: overnight positions carried in (Partha 2026-12-15) ─────────
import { carryFills, dayStartMs } from "./orderLedgerService";
import { carryIn } from "../broker/adapters/dhan/index";
import { buildLedger as buildLedgerCF, lineMoney as lineMoneyCF } from "../../shared/orderLedger";
import { DEFAULT_CHARGES as RATES_CF } from "../../shared/chargesEngine";

describe("carried-in overnight position", () => {
  it("Dhan carry-forward fields → qty + average; else total buys minus today's; unknown → nothing", () => {
    expect(carryIn({ carryForwardBuyQty: 195, carryForwardBuyValue: 195 * 236.88, buyQty: 195, buyAvg: 236.88 } as any))
      .toEqual({ carryBuyQty: 195, carryBuyAvg: 236.88 });
    expect(carryIn({ buyQty: 260, buyAvg: 200, dayBuyQty: 65, dayBuyAvg: 120 } as any))
      .toEqual({ carryBuyQty: 195, carryBuyAvg: (260 * 200 - 65 * 120) / 195 });
    expect(carryIn({ buyQty: 195, buyAvg: 236.88 } as any)).toEqual({});
  });

  it("today's sell of it pairs with a start-of-day buy at Dhan's average, no buy charges", () => {
    const day = "2026-12-15";
    const cf = carryFills([{ securityId: "58704", exchange: "NSE_FNO", productType: "MARGIN", carryBuyQty: 195, carryBuyAvg: 236.8833 }], day);
    expect(cf).toEqual([{ orderId: "CF-2026-12-15-58704-MARGIN", securityId: "58704", side: "BUY", qty: 195, price: 236.88, time: dayStartMs(day), exchange: "NSE_FNO", productType: "MARGIN", carried: true }]);
    const sell = { orderId: "S1", securityId: "58704", side: "SELL" as const, qty: 195, price: 294.5, time: dayStartMs(day) + 900_000 };
    const contract = { label: "NIFTY 25850 CE · 22 Dec", underlying: "NIFTY", strike: 25850, optionType: "CE" as const, expiry: "2026-12-22", lotSize: 65 };
    const { lines, unmatchedSellQty } = buildLedgerCF([...cf, sell], [], () => contract, RATES_CF);
    expect(unmatchedSellQty).toBe(0);
    expect(lines[0]).toMatchObject({ status: "CLOSED", carried: true, buyCharges: 0, soldQty: 195 });
    expect(Math.round(lineMoneyCF(lines[0], null).profit)).toBe(11_236); // Dhan: 11,235 (avg rounded to paise)
  });
});
