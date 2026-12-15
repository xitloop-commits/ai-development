/**
 * T201 step 3 — 250-day journey rules (shared/journey.ts), Partha 2026-12-15.
 */
import { describe, it, expect } from "vitest";
import {
  replayJourney, journeyToday, journeyGrid, nextTradingDates, ratesOn, istDate, dayRating, dayTargetPct,
  type JourneyConfig, type JourneyClose,
} from "../../shared/journey";
import { withRates } from "./journeyRouter";

// 10:00 IST on a date + minutes
const at = (date: string, min = 0) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), 4, 30 + min);
const trade = (date: string, net: number, buyMin = 0, closeMin = buyMin + 5): JourneyClose =>
  ({ buyTime: at(date, buyMin), closedAt: at(date, closeMin), net, profit: net + 50 });

const r = (n: number) => Math.round(n * 100) / 100;
const cfg = (over: Partial<JourneyConfig> = {}): JourneyConfig => ({
  startDate: "2026-12-15", startCapital: 54_000,
  rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 0 }], fundAdds: [], ...over,
});

describe("journey — completion", () => {
  it("Day 1 = ₹54,000, target 5% = ₹2,700; not done below target", () => {
    const s = replayJourney(cfg(), [trade("2026-12-15", 1_000)]);
    expect(s).toMatchObject({ day: 1, capital: 54_000, target: 2_700, progress: 1_000 });
  });

  it("profit carries across dates until the target is reached", () => {
    const s = replayJourney(cfg(), [trade("2026-12-15", 1_000), trade("2026-12-16", 1_700)]);
    expect(s.day).toBe(2);
    expect(s.capital).toBe(56_700);
    expect(s.target).toBe(2_835);
    expect(s.progress).toBe(0);
  });

  it("does not complete while another trade is still open", () => {
    // A closes +3,000 while B is open; B then closes −500 → 2,500 < 2,700 → still Day 1
    const s = replayJourney(cfg(), [trade("2026-12-15", 3_000, 0, 5), trade("2026-12-15", -500, 2, 10)]);
    expect(s.day).toBe(1);
    expect(s.progress).toBe(2_500);
  });

  it("extra profit fills whole gift days; the rest starts the next day", () => {
    // 2,700 (Day 1) + 2,835 (gift Day 2) + 1,000 left on Day 3
    const s = replayJourney(cfg(), [trade("2026-12-15", 6_535)]);
    expect(s.day).toBe(3);
    expect(s.banked.map((b) => b.gift)).toEqual([false, true]);
    expect(s.progress).toBe(1_000);
    expect(s.capital).toBe(59_535);
  });

  it("reserve % of each banked target goes to the reserve, the rest to capital", () => {
    const c = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 25 }] });
    const s = replayJourney(c, [trade("2026-12-15", 2_700)]);
    expect(s.capital).toBe(56_025);
    expect(s.reserve).toBe(675);
  });
});

describe("journey — clawback", () => {
  it("a loss ≥ the target eats banked days newest first and rewinds", () => {
    // Day 1 +2,700, Day 2 +2,835 → Day 3; then −6,000 → both undone, 465 still lost
    const s = replayJourney(cfg(), [trade("2026-12-15", 2_700), trade("2026-12-16", 2_835), trade("2026-12-17", -6_000)]);
    expect(s.day).toBe(1);
    expect(s.capital).toBe(54_000);
    expect(s.progress).toBe(-465);
    expect(Array.from(s.rewound).sort()).toEqual([1, 2]);
  });

  it("a part-eaten day reopens with what is left as its profit", () => {
    // Day 3 target 2,976.75; loss 3,000 eats all of Day 2 (2,835) + 165 of Day 1
    const s = replayJourney(cfg(), [trade("2026-12-15", 2_700), trade("2026-12-16", 2_835), trade("2026-12-17", -3_000)]);
    expect(s.day).toBe(1);
    expect(s.progress).toBe(2_535);
    expect(s.capital).toBe(54_000);
  });

  it("a loss smaller than the target just stays on the day", () => {
    const s = replayJourney(cfg(), [trade("2026-12-15", 2_700), trade("2026-12-16", -1_000)]);
    expect(s.day).toBe(2);
    expect(s.progress).toBe(-1_000);
    expect(s.capital).toBe(56_700);
  });

  it("reserve rule (Option 1): undoing a day takes its reserve share back too", () => {
    // 25% reserve: Day 1 target 2,700 → capital +2,025, reserve +675. Day 2 target = 2,801.25;
    // −2,900 reaches it → Day 1 undone whole (capital AND reserve), 200 still lost
    const c = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 25 }] });
    const s = replayJourney(c, [trade("2026-12-15", 2_700), trade("2026-12-16", -2_900)]);
    expect(s).toMatchObject({ day: 1, capital: 54_000, reserve: 0, progress: -200 });
  });

  it("undone then redone: reserve is NOT counted twice; capital + reserve + progress = real money", () => {
    const c = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 25 }] });
    // Day 2 target 2,801.25: −2,850 reaches it → Day 1 part-eaten? no — 2,850 ≥ 2,700 eats it whole, −150 left;
    // then +2,850 → 2,700 → Day 1 banked ONCE (reserve 675, not 1,350)
    const closes = [trade("2026-12-15", 2_700), trade("2026-12-16", -2_850), trade("2026-12-17", 2_850)];
    const s = replayJourney(c, closes);
    expect(s).toMatchObject({ day: 2, capital: 56_025, reserve: 675, progress: 0 });
    expect(r(s.capital + s.reserve + s.progress)).toBe(54_000 + 2_700 - 2_850 + 2_850);
  });

  it("no rewind below Day 1: with nothing banked the loss stays on Day 1", () => {
    const s = replayJourney(cfg(), [trade("2026-12-15", -5_000)]);
    expect(s).toMatchObject({ day: 1, capital: 54_000, progress: -5_000 });
  });
});

describe("journey — settings, funds, today, grid", () => {
  it("target % change applies from its date; completed days keep theirs", () => {
    const c = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 0 }, { from: "2026-12-16", targetPct: 3, reservePct: 0 }] });
    const s = replayJourney(c, [trade("2026-12-15", 2_700), trade("2026-12-16", 1_701)]);
    expect(s.banked.map((b) => b.targetPct)).toEqual([5, 3]);
    expect(ratesOn(c, "2026-12-15").targetPct).toBe(5);
    expect(withRates(c, "2026-12-16", { targetPct: 4, reservePct: 10 })).toHaveLength(2);
  });

  it("from ₹100 crore of day capital the daily target is always 1%", () => {
    expect(dayTargetPct(99_99_99_999, 8)).toBe(8);
    expect(dayTargetPct(100_00_00_000, 8)).toBe(1);
    // start near ₹100 Cr at 8% → Day 1 at 8%, Day 2 (over ₹100 Cr) at 1%
    const c = cfg({ startCapital: 95_00_00_000, rates: [{ from: "2026-12-15", targetPct: 8, reservePct: 0 }] });
    const s1 = replayJourney(c, []);
    expect(s1.targetPct).toBe(8);
    const s2 = replayJourney(c, [trade("2026-12-15", 7_60_00_000)]);
    expect(s2.day).toBe(2);
    expect(s2.dayCapital).toBe(102_60_00_000);
    expect(s2.targetPct).toBe(1);
    expect(s2.target).toBe(1_02_60_000);
    const grid = journeyGrid(journeyToday(c, [], "2026-12-15", { net: 0, count: 0 }), "2026-12-15", new Set());
    expect(grid[0].targetPct).toBe(8);
    expect(grid.find((g) => g.capital >= 100_00_00_000)!.targetPct).toBe(1);
  });

  it("a change never re-judges trades closed before it (no rewind from a lower target)", () => {
    // Day 1 done (+2,700) at 10:05, then −1,500 at 10:20 on Day 2 (target 2,835 at 5%)
    const closes = [trade("2026-12-15", 2_700, 0, 5), trade("2026-12-15", -1_500, 10, 20)];
    const base = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 0 }] });
    expect(replayJourney(base, closes).day).toBe(2);
    // lowering Day 2 to 2% WITHOUT a time → the −1,500 now ≥ the 1,134 target → clawback → back to Day 1
    const noTime = cfg({ rates: withRates(base, "2026-12-15", { targetPct: 2, reservePct: 0 }, 2) });
    expect(replayJourney(noTime, closes).day).toBe(1);
    // the same change stamped AFTER those trades → they keep 5%: still Day 2, now at 2%
    const stamped = cfg({ rates: withRates(base, "2026-12-15", { targetPct: 2, reservePct: 0 }, 2, at("2026-12-15", 30)) });
    const s = journeyToday(stamped, closes, "2026-12-15", { net: 0, count: 0 }).state;
    expect(s.day).toBe(2);
    expect(s.targetPct).toBe(2);
    // changed again later the same day → added, not replacing: the earlier trades still keep 5%
    const again = cfg({ rates: withRates(stamped, "2026-12-15", { targetPct: 1, reservePct: 0 }, 2, at("2026-12-15", 40)) });
    expect(again.rates).toHaveLength(3);
    const s2 = journeyToday(again, closes, "2026-12-15", { net: 0, count: 0 }).state;
    expect(s2.day).toBe(2);
    expect(s2.targetPct).toBe(1);
  });

  it("a change applies from the CURRENT day only — days done earlier the same date keep their %", () => {
    // 3 × the 5% target booked on 15/12 → Days 1–3 done, Day 4 current (all dated 15/12)
    const base = cfg({ rates: [{ from: "2026-12-15", targetPct: 5, reservePct: 0 }] });
    const closes = [trade("2026-12-15", 2_700 + 2_835 + 2_976.75)];
    const before = replayJourney(base, closes);
    expect(before.day).toBe(4);
    const changed = cfg({ rates: withRates(base, "2026-12-15", { targetPct: 2, reservePct: 0 }, 4) });
    const after = replayJourney(changed, closes);
    expect(after.banked.map((b) => b.targetPct)).toEqual([5, 5, 5]);           // old days unchanged
    expect(after.banked.map((b) => b.target)).toEqual(before.banked.map((b) => b.target));
    expect(after.day).toBe(4);
    expect(after.targetPct).toBe(2);                                             // current day picks it up
    expect(ratesOn(changed, "2026-12-15", 3).targetPct).toBe(5);
    expect(ratesOn(changed, "2026-12-15", 4).targetPct).toBe(2);
    expect(ratesOn(changed, "2026-12-15").targetPct).toBe(2);                   // no day = in force now
    // same day changed again → replaces, doesn't stack
    expect(withRates(changed, "2026-12-15", { targetPct: 3, reservePct: 0 }, 4)).toHaveLength(2);
  });

  it("added funds raise the capital from their date", () => {
    const s = replayJourney(cfg({ fundAdds: [{ date: "2026-12-16", amount: 6_000 }] }), [trade("2026-12-16", 100)]);
    expect(s.capital).toBe(60_000);
    expect(s.target).toBe(3_000);
  });

  it("today = closed so far + open trades; days remaining = 250 − completed", () => {
    const t = journeyToday(cfg(), [trade("2026-12-15", 2_000)], "2026-12-15", { net: 900, count: 1 }, 120);
    expect(t).toMatchObject({ net: 2_900, gross: 3_020, stillNeeded: 0, status: "reached_close_open", daysRemaining: 250 });
    const t2 = journeyToday(cfg(), [trade("2026-12-15", 2_700)], "2026-12-15", { net: 0, count: 0 });
    expect(t2.daysRemaining).toBe(249);
    expect(t2.state.day).toBe(2);
  });

  it("grid: 250 rows, current day marked, future dates skip weekends + holidays", () => {
    const t = journeyToday(cfg(), [], "2026-12-15", { net: 0, count: 0 });
    const g = journeyGrid(t, "2026-12-15", new Set(["2026-12-25"]));
    expect(g).toHaveLength(250);
    expect(g[0]).toMatchObject({ day: 1, status: "current", capital: 54_000, target: 2_700 });
    expect(g[1]).toMatchObject({ day: 2, date: "2026-12-16", capital: 56_700 });
    expect(nextTradingDates("2026-12-24", 2, new Set(["2026-12-25"]))).toEqual(["2026-12-28", "2026-12-29"]);
    expect(istDate(at("2026-12-15"))).toBe("2026-12-15");
  });
});

describe("journey — day icons (old trade-plan ratings)", () => {
  it("one-date day by % of capital: 👍 / 💰 ≥10% / 🏆 ≥20% / 👑 ≥50%; ⭐ when it took more than one date", () => {
    expect(dayRating(2_700, 54_000, false)).toBe("thumbs");
    expect(dayRating(5_400, 54_000, false)).toBe("money");
    expect(dayRating(10_800, 54_000, false)).toBe("trophy");
    expect(dayRating(27_000, 54_000, false)).toBe("crown");
    expect(dayRating(27_000, 54_000, true)).toBe("star");
  });

  it("grid: done days get their icon, gift days 🎁, profit spread over two dates ⭐, Day 250 🏁", () => {
    // Day 1: +6,535 in one trade (12.1%) → 💰, spills into gift Day 2; 1,000 left counts toward Day 3
    // Day 3 completes next date → ⭐
    const closes = [trade("2026-12-15", 6_535), trade("2026-12-16", 2_000)];
    const t = journeyToday(cfg(), closes, "2026-12-16", { net: 0, count: 0 });
    const g = journeyGrid(t, "2026-12-16", new Set());
    expect(g.slice(0, 3).map((r) => r.rating)).toEqual(["money", "gift", "star"]);
    expect(g[3]).toMatchObject({ status: "current" });
    expect(g[3].rating).toBeUndefined();
    expect(g[249]).toMatchObject({ day: 250, rating: "finish" });
  });

  it("a day done within one date stays 👍 even if an earlier date had no trades", () => {
    const closes = [trade("2026-12-15", 2_700), trade("2026-12-17", 1_000, 0, 5), trade("2026-12-17", 1_835, 10, 15)];
    const s = replayJourney(cfg(), closes);
    expect(s.banked.map((b) => b.multiDay)).toEqual([false, false]);
  });
});
