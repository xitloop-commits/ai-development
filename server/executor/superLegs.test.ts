import { describe, it, expect, vi } from "vitest";
import { cancelSuperLegs, findOrphans, liveLegs, sweepOrphanLegs, inMarketHours } from "./superLegs";
import type { SuperOrderBookEntry } from "../broker/types";

const order = (id: string, status: string, target: string, stop: string, sec = "S1"): SuperOrderBookEntry => ({
  orderId: id, securityId: sec, status, quantity: 65,
  legs: [
    { leg: "ENTRY_LEG", status, remainingQuantity: 0, price: 100 },
    { leg: "TARGET_LEG", status: target, remainingQuantity: 65, price: 120 },
    { leg: "STOP_LOSS_LEG", status: stop, remainingQuantity: 65, price: 0 },
  ],
});

/** Fake adapter: cancelling a leg marks it CANCELLED in the book. */
function fakeAdapter(book: SuperOrderBookEntry[], positions: any[] = [], refuse = false) {
  const calls: string[] = [];
  return {
    calls,
    listSuperOrders: vi.fn(async () => JSON.parse(JSON.stringify(book))),
    getPositions: vi.fn(async () => positions),
    cancelSuperOrder: vi.fn(async (id: string, leg: string) => {
      calls.push(`${id}:${leg}`);
      if (refuse) throw new Error("Order Has Traded");
      const o = book.find((x) => x.orderId === id)!;
      for (const l of o.legs) if (leg === "ENTRY_LEG" || l.leg === leg) l.status = "CANCELLED";
      if (leg === "ENTRY_LEG") o.status = "CANCELLED";
    }),
  } as any;
}

describe("liveLegs", () => {
  it("lists only exit legs that can still fire", () => {
    expect(liveLegs(order("1", "TRADED", "PENDING", "TRADED"))).toEqual(["TARGET_LEG"]);
    expect(liveLegs(order("1", "TRADED", "CANCELLED", "TRADED"))).toEqual([]);
    expect(liveLegs(undefined)).toEqual([]);
  });
});

describe("cancelSuperLegs", () => {
  it("entry traded → cancels target and stop one by one (never ENTRY_LEG)", async () => {
    const a = fakeAdapter([order("1", "TRADED", "PENDING", "PENDING")]);
    const r = await cancelSuperLegs(a, "1", "test");
    expect(a.calls).toEqual(["1:TARGET_LEG", "1:STOP_LOSS_LEG"]);
    expect(r.stillLive).toEqual([]);
  });

  it("entry still pending → cancels the whole order", async () => {
    const a = fakeAdapter([order("1", "PENDING", "PENDING", "PENDING")]);
    await cancelSuperLegs(a, "1", "test");
    expect(a.calls).toEqual(["1:ENTRY_LEG"]);
  });

  it("stop already hit → only the target is cancelled", async () => {
    const a = fakeAdapter([order("1", "TRADED", "PENDING", "TRADED")]);
    await cancelSuperLegs(a, "1", "test");
    expect(a.calls).toEqual(["1:TARGET_LEG"]);
  });

  it("reports legs Dhan refused to cancel", async () => {
    const a = fakeAdapter([order("1", "TRADED", "PENDING", "PENDING")], [], true);
    const r = await cancelSuperLegs(a, "1", "test");
    expect(r.stillLive).toEqual(["TARGET_LEG", "STOP_LOSS_LEG"]);
  });
});

describe("findOrphans", () => {
  const book = [order("1", "TRADED", "PENDING", "PENDING", "A"), order("2", "TRADED", "PENDING", "PENDING", "B")];
  it("flat contract with live legs is an orphan; open contract is not", () => {
    const net = new Map([["A", 0], ["B", 65]]);
    expect(findOrphans(book, net).map((o) => o.orderId)).toEqual(["1"]);
  });
  it("contract missing from positions is never treated as flat", () => {
    expect(findOrphans(book, new Map())).toEqual([]);
  });
});

describe("sweepOrphanLegs", () => {
  it("needs two sightings in a row before cancelling", async () => {
    const a = fakeAdapter([order("1", "TRADED", "PENDING", "PENDING", "A")],
      [{ securityId: "A", quantity: 0 }]);
    const suspects = new Set<string>();
    expect(await sweepOrphanLegs(a, suspects)).toEqual([]);
    expect(a.calls).toEqual([]);
    const hits = await sweepOrphanLegs(a, suspects);
    expect(hits.map((h) => h.orderId)).toEqual(["1"]);
    expect(a.calls).toEqual(["1:TARGET_LEG", "1:STOP_LOSS_LEG"]);
  });
  it("never touches legs of an open position", async () => {
    const a = fakeAdapter([order("1", "TRADED", "PENDING", "PENDING", "A")],
      [{ securityId: "A", quantity: 65 }]);
    const s = new Set<string>();
    await sweepOrphanLegs(a, s); await sweepOrphanLegs(a, s);
    expect(a.calls).toEqual([]);
  });
  it("stops after 3 tries when Dhan keeps the leg live (22 Dec loop)", async () => {
    const a = fakeAdapter([order("1", "TRADED", "TRADED", "PENDING", "A")],
      [{ securityId: "A", quantity: 0 }], true);
    const s = new Set<string>();
    const tries = new Map<string, number>();
    for (let i = 0; i < 20; i++) await sweepOrphanLegs(a, s, tries);
    expect(a.calls).toEqual(["1:STOP_LOSS_LEG", "1:STOP_LOSS_LEG", "1:STOP_LOSS_LEG"]);
  });
});

describe("inMarketHours", () => {
  it("IST 10:00 Wed is in, 16:00 and Sunday are out", () => {
    expect(inMarketHours(Date.parse("2026-12-16T04:30:00Z"))).toBe(true);
    expect(inMarketHours(Date.parse("2026-12-16T10:30:00Z"))).toBe(false);
    expect(inMarketHours(Date.parse("2026-12-20T04:30:00Z"))).toBe(false);
  });
});
