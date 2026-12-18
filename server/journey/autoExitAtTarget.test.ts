/**
 * T201 — auto exit at target (server), Partha 2026-12-15.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { LedgerLine } from "../../shared/orderLedger";
import type { JourneyConfig } from "../../shared/journey";

const LTP: Record<string, number> = {};
vi.mock("../broker/tickBus", () => ({
  tickBus: { getLatestTick: (_ex: string, id: string) => (LTP[id] ? { ltp: LTP[id] } : undefined), emitTick: vi.fn() },
}));
vi.mock("../broker/brokerService", () => ({ getActiveBroker: () => ({ subscribeLTP: vi.fn() }) }));
vi.mock("../broker/logger", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), important: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../../shared/chainLadder", async (orig) => ({ ...(await orig<any>()), istToday: () => "2026-12-15" }));

import { checkAutoExit, autoExitWatcher } from "./autoExitAtTarget";

const T0 = Date.UTC(2026, 11, 15, 4, 30);
const line = (id: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, securityId: id, exchange: "NSE_FNO", productType: "INTRADAY",
  contract: { label: id, underlying: "NIFTY", strike: 25900, optionType: "CE", expiry: "2026-12-22", lotSize: 65 },
  qty: 65, buyPrice: 100, buyTime: T0, soldQty: 0, sellPrice: null, closedAt: null, status: "OPEN",
  buyCharges: 0, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});
const CFG: JourneyConfig = {
  startDate: "2026-12-15", startCapital: 54_000,
  rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 0 }], fundAdds: [],
}; // target ₹2,700
const ltp = (l: LedgerLine) => LTP[l.id] ?? null;

beforeEach(() => { for (const k of Object.keys(LTP)) delete LTP[k]; });

describe("auto exit at target — decision", () => {
  it("fires when closed + open profit (after charges) reaches target + ₹1,000 slippage buffer", () => {
    const closed = line("A", { status: "CLOSED", soldQty: 65, sellPrice: 120, closedAt: T0 + 60_000 }); // +1,300
    LTP.B = 138; // open B: +38 × 65 = +2,470 → 3,770 ≥ 2,700 + 1,000
    const c = checkAutoExit(CFG, [], [closed, line("B")], ltp, "2026-12-15");
    expect(c).toMatchObject({ fire: true, net: 3_770, target: 2_700, fireAt: 3_700, openIds: ["B"] });
  });

  it("does not fire at the bare target — waits for the ₹1,000 buffer (Partha 2026-12-18)", () => {
    const closed = line("A", { status: "CLOSED", soldQty: 65, sellPrice: 120, closedAt: T0 + 60_000 }); // +1,300
    LTP.B = 122; // +1,430 → 2,730: target reached, buffer not
    expect(checkAutoExit(CFG, [], [closed, line("B")], ltp, "2026-12-15"))
      .toMatchObject({ fire: false, net: 2_730, fireAt: 3_700, reason: "below_target" });
    // buffer is a parameter: 0 restores the old behaviour
    expect(checkAutoExit(CFG, [], [closed, line("B")], ltp, "2026-12-15", 0)).toMatchObject({ fire: true });
  });

  it("does not fire below the target", () => {
    LTP.B = 120; // +1,300
    expect(checkAutoExit(CFG, [], [line("B")], ltp, "2026-12-15")).toMatchObject({ fire: false, reason: "below_target" });
  });

  it("never decides on a missing price, and has nothing to do with no open trade", () => {
    LTP.B = 200;
    expect(checkAutoExit(CFG, [], [line("B"), line("C")], ltp, "2026-12-15")).toMatchObject({ fire: false, reason: "no_price" });
    expect(checkAutoExit(CFG, [], [], ltp, "2026-12-15")).toMatchObject({ fire: false, reason: "no_open" });
  });
});

describe("auto exit at target — server watcher", () => {
  const deps = (on: boolean, lines: LedgerLine[]) => ({
    isOn: vi.fn(async () => on),
    config: vi.fn(async () => CFG),
    pastCloses: vi.fn(async () => []),
    ledger: vi.fn(async () => ({ lines })),
    exit: vi.fn(async () => ({ failed: [] })),
  });

  it("switch OFF (the default) → never exits", async () => {
    LTP.B = 200;
    const d = deps(false, [line("B")]);
    await autoExitWatcher.tick(d);
    expect(d.exit).not.toHaveBeenCalled();
    expect(d.ledger).not.toHaveBeenCalled();
  });

  it("switch ON + target reached → sells every open line once, then waits", async () => {
    LTP.B = 150; LTP.C = 150; // 2 × 50 × 65 = 6,500 ≥ 2,700
    const d = deps(true, [line("B"), line("C")]);
    await autoExitWatcher.tick(d);
    expect(d.exit).toHaveBeenCalledWith(["B", "C"]);
    await autoExitWatcher.tick(d); // cooldown — no second sell straight away
    expect(d.exit).toHaveBeenCalledTimes(1);
  });
});
