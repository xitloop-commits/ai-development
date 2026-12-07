import { describe, it, expect } from "vitest";
import { ChainMemory } from "./chainMemory";
import type { OptionChainData, TickData } from "./types";

// Monday 2026-12-07, 10:00 IST = 04:30 UTC.
const T0 = Date.parse("2026-12-07T04:30:00Z");
const at = (min: number) => new Date(T0 + min * 60_000);

function tick(id: string, oi: number, exchange = "NSE_FNO", ltp = 0): TickData {
  return { securityId: id, exchange, oi, ltp } as unknown as TickData;
}

function chain(rows: Array<{ ce: string; ceIV: number; pe: string; peIV: number }>): OptionChainData {
  return {
    underlying: "13", expiry: "2026-12-08", spotPrice: 0, lotSize: 75, timestamp: 0,
    rows: rows.map((r, i) => ({
      strike: 25000 + i * 50,
      callOI: 0, callOIChange: 0, callLTP: 0, callVolume: 0, callIV: r.ceIV, callSecurityId: r.ce,
      putOI: 0, putOIChange: 0, putLTP: 0, putVolume: 0, putIV: r.peIV, putSecurityId: r.pe,
    })),
  };
}

describe("ChainMemory — positions 5 / 15 minutes ago", () => {
  it("is null until enough history exists, then returns the right sample", () => {
    const m = new ChainMemory();
    for (let min = 0; min <= 16; min++) {
      m.onTick(tick("A", 1_000_000 + min * 10_000), at(min));
      m.sample(at(min));
    }
    // At minute 3 there is no 5-minute-old sample yet.
    expect(m.lookup(["A"], at(3)).A.oi5).toBeNull();
    // At minute 16: 5 min ago = minute 11, 15 min ago = minute 1.
    const r = m.lookup(["A"], at(16)).A;
    expect(r.oi5).toBe(1_110_000);
    expect(r.oi15).toBe(1_010_000);
  });

  it("remembers the price 5 minutes ago (for the who-is-acting label)", () => {
    const m = new ChainMemory();
    for (let min = 0; min <= 6; min++) {
      m.onTick(tick("A", 1_000_000, "NSE_FNO", 100 + min), at(min));
      if (min === 3) m.onTick(tick("A", 1_000_000, "NSE_FNO", 0), at(min)); // OI-only tick keeps last price
      m.sample(at(min));
    }
    expect(m.lookup(["A"], at(4)).A.ltp5).toBeNull();
    expect(m.lookup(["A"], at(6)).A.ltp5).toBe(101); // minute 1
  });

  it("ignores non-F&O ticks and ticks without OI", () => {
    const m = new ChainMemory();
    m.onTick(tick("IDX", 5, "IDX_I"), at(0));
    m.onTick(tick("B", 0), at(0));
    m.sample(at(0));
    m.sample(at(6));
    expect(m.lookup(["IDX", "B"], at(6))).toEqual({
      IDX: { oi5: null, oi15: null, ltp5: null, ivOpen: null },
      B: { oi5: null, oi15: null, ltp5: null, ivOpen: null },
    });
  });

  it("forgets everything at the IST day change", () => {
    const m = new ChainMemory();
    m.onTick(tick("A", 100), at(0));
    m.sample(at(0));
    m.sample(at(10));
    expect(m.lookup(["A"], at(10)).A.oi5).toBe(100);
    expect(m.lookup(["A"], at(24 * 60)).A.oi5).toBeNull();
  });
});

describe("ChainMemory — fear level at the open", () => {
  it("keeps the FIRST in-session IV per leg", () => {
    const m = new ChainMemory();
    m.onChain(chain([{ ce: "C1", ceIV: 14, pe: "P1", peIV: 16 }]), at(0));
    m.onChain(chain([{ ce: "C1", ceIV: 19, pe: "P1", peIV: 11 }]), at(30));
    expect(m.lookup(["C1", "P1"], at(30))).toMatchObject({ C1: { ivOpen: 14 }, P1: { ivOpen: 16 } });
  });

  it("does not record pre-open IVs", () => {
    const m = new ChainMemory();
    m.onChain(chain([{ ce: "C1", ceIV: 30, pe: "P1", peIV: 30 }]), new Date("2026-12-07T03:00:00Z")); // 08:30 IST
    expect(m.lookup(["C1"], at(0)).C1.ivOpen).toBeNull();
  });
});
