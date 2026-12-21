import { describe, it, expect } from "vitest";
import { HEAVYWEIGHTS } from "../../shared/heavyweights";
import { leadCorrelation, outcomes, signalAt, summarise, type Snap } from "./score";
import { buildSnap } from "./recorder";

const T0 = 1_800_000_000_000;
/** Quiet market for 400 s, then the stocks jump `pct`% on heavy volume; Nifty follows 20 s later. */
function market(pct: number, opts: { burst?: number; ask?: number } = {}): Snap[] {
  let vol = 0;
  return Array.from({ length: 600 }, (_, i) => {
    const moved = i >= 400, followed = i >= 420;
    vol += moved ? (opts.burst ?? 100) : 10;
    const opt = followed ? 110 : 100;
    return {
      t: T0 + i * 1000, n: 25_000 * (1 + (followed ? pct : 0) / 100), f: 25_010,
      s: HEAVYWEIGHTS.map(() => [1000 * (1 + (moved ? pct : 0) / 100), vol, pct > 0 ? 900 : 100, pct > 0 ? 100 : 900] as [number, number, number, number]),
      o: { "25000CE": [opt, opt + 1], "25000PE": [opt, opt + 1] }, k: 25_000, lot: 65,
    };
  });
}

describe("heavyweights lead test", () => {
  it("signals only when the stocks lead Nifty, in the right direction", () => {
    expect(signalAt(market(0.1), 399, "gap", 30)).toBeNull();
    expect(signalAt(market(0.1), 405, "gap", 30)).toBe(1);
    expect(signalAt(market(-0.1), 405, "gap", 30)).toBe(-1);
    expect(signalAt(market(0.1), 425, "gap", 30)).toBeNull(); // Nifty has caught up
  });

  it("the full rule also needs a volume burst", () => {
    expect(signalAt(market(0.1), 410, "full", 30)).toBe(1);
    expect(signalAt(market(0.1, { burst: 10 }), 410, "full", 30)).toBeNull();
  });

  it("never signals with a missing stock, and never looks ahead", () => {
    const m = market(0.1);
    expect(signalAt(m.slice(0, 406), 405, "gap", 30)).toBe(signalAt(m, 405, "gap", 30));
    m[405].s[3] = null;
    expect(signalAt(m, 405, "gap", 30)).toBeNull();
  });

  it("buys at the ask, sells at the bid, takes off charges, no overlapping trades", () => {
    const o = outcomes(market(0.1), "gap", 30, 60, 1);
    expect(o).toHaveLength(1);
    expect(o[0].points).toBeCloseTo(25, 6);
    expect(o[0].net!).toBeLessThan((110 - 101) * 65);
    expect(o[0].net!).toBeGreaterThan((110 - 101) * 65 - 80);
    expect(summarise(o)).toMatchObject({ signals: 1, rightPct: 100, priced: 1 });
  });

  it("measures the head start at the correct delay", () => {
    const move = (i: number) => Math.sin(i * i) * 0.01;
    const m = market(0).slice(0, 300).map((s, i) => ({
      ...s, n: 25_000 * (1 + move(i - 3) / 100),
      s: s.s.map((v) => [1000 * (1 + move(i) / 100), v![1], v![2], v![3]] as [number, number, number, number]),
    }));
    expect(leadCorrelation(m, "n", 3)!).toBeGreaterThan(0.95);
    expect(Math.abs(leadCorrelation(m, "n", 0)!)).toBeLessThan(0.5);
  });

  it("treats an old price as missing", () => {
    const tick = (timestamp: number) => ({ ltp: 100, volume: 5, bidPrice: 99, askPrice: 101, timestamp, depth: [] });
    const s = buildSnap(T0, (ex) => tick(ex === "NSE_EQ" ? T0 - 60_000 : T0), { future: "1", lot: 65, options: new Map([["100CE", "2"]]) });
    expect(s.s.every((v) => v === null)).toBe(true);
    expect(s.n).toBe(100);
    expect(s.o["100CE"]).toEqual([99, 101]);
  });
});
