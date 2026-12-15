/**
 * 250-day journey (T201 step 3, Partha 2026-12-15).
 *
 * Only the journey's small config is stored (start date, start capital, the
 * history of target % / reserve % changes, fund additions). The days themselves
 * are worked out every time by shared/journey.ts from the real orders saved by
 * the "My orders" ledger (Dhan), so they can never drift from the account.
 * The old engine journey (server/portfolio) is left untouched.
 */
import { z } from "zod";
import mongoose, { Schema } from "mongoose";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { orderLedgerService } from "../orders/orderLedgerService";
import { daysWithFills } from "../orders/orderFillModel";
import { getAllHolidays } from "../holidays";
import { getActiveBrokerConfig, updateBrokerSettings } from "../broker/brokerConfig";
import { getUserSettings, updateUserSettings } from "../userSettings";
import { setReserveSplitPercent } from "../portfolio/compounding";
import { istToday } from "../../shared/chainLadder";
import { lineMoney } from "../../shared/orderLedger";
import { ratesOn, sortRates, type JourneyClose, type JourneyConfig } from "../../shared/journey";

/** Partha 2026-12-15: the journey starts fresh today with ₹54,000. */
export const JOURNEY_START = { startDate: "2026-12-15", startCapital: 54_000 };

interface JourneyDoc extends JourneyConfig { key: string; autoExitAtTarget?: boolean }

const journeySchema = new Schema<JourneyDoc>(
  {
    key: { type: String, required: true, unique: true },
    startDate: { type: String, required: true },
    startCapital: { type: Number, required: true },
    rates: [{ _id: false, from: String, fromDay: Number, at: Number, targetPct: Number, reservePct: Number }],
    fundAdds: [{ _id: false, date: String, amount: Number }],
    /** Sell all open trades once the day's target is reached. OFF by default (Partha 2026-12-15). */
    autoExitAtTarget: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "journey_config" },
);
const JourneyModel =
  (mongoose.models.JourneyConfig as mongoose.Model<JourneyDoc>) ??
  mongoose.model<JourneyDoc>("JourneyConfig", journeySchema);

/** The app's Settings: daily target % (active broker) + reserve % (user settings). */
async function settingsRates(): Promise<{ targetPct: number; reservePct: number }> {
  const [broker, user] = await Promise.all([getActiveBrokerConfig(), getUserSettings(1)]);
  return {
    targetPct: broker?.settings?.dailyTargetPercent ?? 5,
    reservePct: user?.reserveSplitPercent ?? 25,
  };
}

/**
 * Put a rates entry starting at cycle day `fromDay` on `date`, made at `at` (kept
 * as history). No `fromDay` = the whole date. (Partha 2026-12-15:
 * a change applies to the current day and on — never to days already done.)
 */
export function withRates(
  cfg: JourneyConfig, date: string, r: { targetPct: number; reservePct: number }, fromDay?: number, at?: number,
): JourneyConfig["rates"] {
  // A timed change is ADDED (history kept: trades before it keep the older rate); an untimed one replaces.
  const same = (x: JourneyConfig["rates"][number]) =>
    at == null && x.at == null && x.from === date && (x.fromDay ?? null) === (fromDay ?? null);
  return sortRates([...cfg.rates.filter((x) => !same(x)),
    { from: date, ...(fromDay != null ? { fromDay } : {}), ...(at != null ? { at } : {}), ...r }]);
}

export async function loadConfig(): Promise<JourneyConfig> {
  const today = istToday();
  const now = await settingsRates();
  let doc = await JourneyModel.findOne({ key: "live" }).lean();
  if (!doc) {
    doc = (await JourneyModel.create({
      key: "live", ...JOURNEY_START, fundAdds: [],
      rates: [{ from: JOURNEY_START.startDate, ...now }],
    })).toObject();
  }
  const cfg: JourneyConfig = {
    startDate: doc.startDate, startCapital: doc.startCapital,
    rates: (doc.rates ?? []).map(({ from, fromDay, at, targetPct, reservePct }) =>
      ({ from, ...(fromDay != null ? { fromDay } : {}), ...(at != null ? { at } : {}), targetPct, reservePct })),
    fundAdds: (doc.fundAdds ?? []).map(({ date, amount }) => ({ date, amount })),
  };
  // Settings changed elsewhere (the Settings page) → applies from today.
  const inForce = ratesOn(cfg, today);
  if (inForce.targetPct !== now.targetPct || inForce.reservePct !== now.reservePct) {
    // replaces today's latest entry (keeps its start day) so days already done keep theirs
    const lastToday = sortRates(cfg.rates).filter((x) => x.from === today).pop();
    cfg.rates = withRates(cfg, today, now, lastToday?.fromDay, Date.now());
    await JourneyModel.updateOne({ key: "live" }, { $set: { rates: cfg.rates } });
  }
  return cfg;
}

/** Fully closed trades on saved days from the start up to (not incl.) today. */
export async function pastCloses(startDate: string, today: string): Promise<JourneyClose[]> {
  const days = (await daysWithFills().catch(() => [] as string[])).filter((d) => d >= startDate && d < today);
  const out: JourneyClose[] = [];
  for (const d of days) {
    const snap = await orderLedgerService.getDay(d);
    for (const l of snap.lines) {
      if (l.status !== "CLOSED" || l.closedAt == null) continue;
      const m = lineMoney(l, null);
      out.push({ buyTime: l.buyTime, closedAt: l.closedAt, net: m.net, profit: m.profit });
    }
  }
  return out;
}

/** Is "auto exit at target" on? (default off) */
export async function autoExitOn(): Promise<boolean> {
  const doc = await JourneyModel.findOne({ key: "live" }, { autoExitAtTarget: 1 }).lean();
  return doc?.autoExitAtTarget === true;
}

/** NSE trading holidays (settlement-only days are still trading days). */
function nseHolidays(): string[] {
  return getAllHolidays()
    .filter((h: any) => h.exchange !== "MCX" && h.type !== "settlement")
    .map((h) => h.date);
}

export const journeyRouter = router({
  /** Config + finished trades of earlier days + NSE holidays. Today's trades come from the live ledger. */
  get: publicProcedure.query(async () => {
    const today = istToday();
    const config = await loadConfig();
    const closes = await pastCloses(config.startDate, today);
    return { config, closes, holidays: nseHolidays(), today, autoExitAtTarget: await autoExitOn() };
  }),

  /** Switch: sell all open trades once the day's target is reached (runs on the server). */
  setAutoExit: protectedProcedure
    .input(z.object({ on: z.boolean() }))
    .mutation(async ({ input }) => {
      await loadConfig(); // makes sure the doc exists
      await JourneyModel.updateOne({ key: "live" }, { $set: { autoExitAtTarget: input.on } });
      return { autoExitAtTarget: input.on };
    }),

  /** ⚙ — change daily target % / reserve % from today on; also saved to Settings. */
  setRates: protectedProcedure
    .input(z.object({
      targetPct: z.number().min(0.5).max(20),
      reservePct: z.number().min(0).max(90),
      /** Current cycle day — the change starts here; days already done keep theirs. */
      fromDay: z.number().int().min(1).max(250).optional(),
    }))
    .mutation(async ({ input }) => {
      const today = istToday();
      const cfg = await loadConfig();
      // stamped with NOW: earlier trades keep the old rates (Partha 2026-12-15 — a change
      // re-judged today's earlier trades and rewound the journey a day)
      const rates = withRates(cfg, today, { targetPct: input.targetPct, reservePct: input.reservePct }, input.fromDay, Date.now());
      await JourneyModel.updateOne({ key: "live" }, { $set: { rates } });
      const broker = await getActiveBrokerConfig();
      if (broker) await updateBrokerSettings(broker.brokerId, { dailyTargetPercent: input.targetPct } as any);
      const user = await updateUserSettings(1, { reserveSplitPercent: input.reservePct });
      setReserveSplitPercent(user.reserveSplitPercent);
      return { rates };
    }),
});
