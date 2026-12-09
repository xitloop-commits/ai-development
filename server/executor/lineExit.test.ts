/**
 * T200 — line exits from the "My orders" screen go through the trade engine.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { LedgerLine } from "../../shared/orderLedger";

const state = vi.hoisted(() => ({
  kill: false,
  lines: [] as any[],
  tracked: [] as any[],
  placed: [] as any[],
  links: [] as any[],
  exits: [] as any[],
  placeFail: null as string | null,
}));

vi.mock("../broker/brokerService", () => ({
  isChannelKillSwitchActive: () => state.kill,
  getAdapter: () => ({
    placeOrder: async (p: any) => {
      if (state.placeFail) throw new Error(state.placeFail);
      state.placed.push(p);
      return { orderId: `S${state.placed.length}`, status: "PENDING", timestamp: 0 };
    },
  }),
}));
vi.mock("../orders/orderLedgerService", () => ({
  orderLedgerService: {
    get: async () => ({ day: "2026-12-09", lines: state.lines, unmatchedSellQty: 0, updatedAt: 0 }),
    invalidate: () => {},
  },
}));
vi.mock("../orders/sellLinkModel", () => ({ saveSellLink: async (l: any) => { state.links.push(l); } }));
vi.mock("../portfolio/state", () => ({ getTradesForDate: async () => state.tracked }));
vi.mock("./tradeExecutor", () => ({
  tradeExecutor: { exitTrade: async (r: any) => { state.exits.push(r); return { ok: true }; } },
}));

import { exitLines } from "./lineExit";

const line = (id: string, sec: string, lots: number, opt: "CE" | "PE" = "CE", status = "OPEN"): LedgerLine => ({
  id, securityId: sec, exchange: "NSE_FNO", productType: "INTRADAY",
  contract: { label: `NIFTY ${sec} ${opt}`, underlying: "NIFTY", strike: 25000, optionType: opt, expiry: "2026-12-15", lotSize: 65 },
  qty: lots * 65, buyPrice: 100, buyTime: 0, soldQty: 0, sellPrice: null, closedAt: null,
  status: status as any, buyCharges: 25, sellCharges: 0, chargesBreakdown: [],
});

beforeEach(() => {
  Object.assign(state, { kill: false, lines: [], tracked: [], placed: [], links: [], exits: [], placeFail: null });
});

describe("exitLines", () => {
  it("sends ONE market sell per contract for the whole of each line, and saves which lines it closes", async () => {
    state.lines = [line("B1", "111", 2), line("B2", "111", 1), line("B3", "222", 1)];
    const r = await exitLines(["B1", "B2", "B3"]);
    expect(state.placed).toHaveLength(2);
    expect(state.placed[0]).toMatchObject({ instrument: "111", transactionType: "SELL", orderType: "MARKET", quantity: 195, productType: "INTRADAY" });
    expect(state.placed[1]).toMatchObject({ instrument: "222", quantity: 65 });
    expect(state.links[0]).toEqual({ sellOrderId: "S1", day: "2026-12-09", lines: [{ lineId: "B1", qty: 130 }, { lineId: "B2", qty: 65 }] });
    expect(r.sent).toHaveLength(2);
    expect(r.failed).toHaveLength(0);
  });

  it("skips closed / unknown lines", async () => {
    state.lines = [line("B1", "111", 1, "CE", "CLOSED")];
    const r = await exitLines(["B1", "NOPE"]);
    expect(state.placed).toHaveLength(0);
    expect(r.skipped).toEqual(["B1", "NOPE"]);
  });

  it("a line the engine is tracking exits through the engine, not a second sell", async () => {
    state.lines = [line("B1", "111", 1), line("B2", "111", 1)];
    state.tracked = [{ id: "T9", status: "OPEN", brokerOrderId: "B1" }];
    const r = await exitLines(["B1", "B2"]);
    expect(state.exits).toHaveLength(1);
    expect(state.exits[0]).toMatchObject({ positionId: "T9", channel: "live", exitType: "MARKET", reason: "MANUAL" });
    expect(state.placed).toHaveLength(1);
    expect(state.placed[0].quantity).toBe(65); // B2 only
    expect(r.engineExits).toEqual([{ contract: "NIFTY 111 CE", tradeId: "T9" }]);
  });

  it("refuses everything while the kill switch is on", async () => {
    state.kill = true;
    state.lines = [line("B1", "111", 1)];
    await expect(exitLines(["B1"])).rejects.toThrow(/Kill switch/);
    expect(state.placed).toHaveLength(0);
  });

  it("reports a Dhan rejection instead of pretending it sold", async () => {
    state.lines = [line("B1", "111", 1)];
    state.placeFail = "Insufficient funds";
    const r = await exitLines(["B1"]);
    expect(r.sent).toHaveLength(0);
    expect(r.failed[0].error).toBe("Insufficient funds");
    expect(state.links).toHaveLength(0);
  });
});
