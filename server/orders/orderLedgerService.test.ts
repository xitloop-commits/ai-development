/**
 * T200 — the "My orders" screen follows Dhan's live order messages, so an
 * order placed in the Dhan app shows up without asking Dhan (rate limit).
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../broker/adapters/dhan/scripMaster", () => ({ getScripBySecurityId: () => ({ exchange: "NSE" }) }));
vi.mock("../broker/brokerService", () => ({ getAdapter: () => ({}) }));
vi.mock("../portfolio/state", () => ({ getTradesForDate: async () => [] }));
vi.mock("../userSettings", () => ({ getUserSettings: async () => ({}) }));
vi.mock("./sellLinkModel", () => ({ sellLinksForDay: async () => [] }));

import { applyOrderUpdate } from "./orderLedgerService";
import type { LedgerFill } from "../../shared/orderLedger";

const msg = (over: any = {}) => ({
  brokerId: "dhan-primary-ac", orderId: "O1", securityId: "52817", transactionType: "BUY",
  filledQuantity: 65, averagePrice: 150, productType: "INTRADAY", timestamp: 1000, ...over,
});

describe("applyOrderUpdate", () => {
  it("a filled order from the Dhan app becomes an order on the screen", () => {
    const m = new Map<string, LedgerFill>();
    expect(applyOrderUpdate(m, msg())).toBe(true);
    expect(m.get("O1")).toMatchObject({ securityId: "52817", side: "BUY", qty: 65, price: 150, exchange: "NSE_FNO", time: 1000 });
  });

  it("cumulative fills replace (never add); older / repeated messages are ignored", () => {
    const m = new Map<string, LedgerFill>();
    applyOrderUpdate(m, msg({ filledQuantity: 65, averagePrice: 150 }));
    applyOrderUpdate(m, msg({ filledQuantity: 130, averagePrice: 151, timestamp: 2000 }));
    expect(m.get("O1")).toMatchObject({ qty: 130, price: 151, time: 1000 });
    expect(applyOrderUpdate(m, msg({ filledQuantity: 65, averagePrice: 150 }))).toBe(false);
    expect(m.get("O1")!.qty).toBe(130);
  });

  it("ignores messages with nothing filled yet (pending / rejected)", () => {
    const m = new Map<string, LedgerFill>();
    expect(applyOrderUpdate(m, msg({ filledQuantity: 0 }))).toBe(false);
    expect(applyOrderUpdate(m, msg({ averagePrice: 0 }))).toBe(false);
    expect(m.size).toBe(0);
  });

  it("a sell from the Dhan app is picked up too", () => {
    const m = new Map<string, LedgerFill>();
    applyOrderUpdate(m, msg({ orderId: "S1", transactionType: "SELL", averagePrice: 160 }));
    expect(m.get("S1")).toMatchObject({ side: "SELL", qty: 65, price: 160 });
  });

  it("stamps Nifty's price when the order first shows up, and keeps it on later messages (T201)", () => {
    const m = new Map<string, LedgerFill>();
    applyOrderUpdate(m, msg({ filledQuantity: 65, averagePrice: 150 }), 1000, 25_130.5);
    applyOrderUpdate(m, msg({ filledQuantity: 130, averagePrice: 151 }), 2000, 25_190);
    expect(m.get("O1")!.nifty).toBe(25_130.5);
    applyOrderUpdate(m, msg({ orderId: "O2" }), 3000, undefined);
    expect(m.get("O2")!.nifty).toBeUndefined();
  });
});
