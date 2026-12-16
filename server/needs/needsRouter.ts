/**
 * Loans-to-close tracker (Partha 2026-12-16, PROJECT_TODO item 28).
 *
 * Stores only the tracker's loans (local MongoDB, collection `needs_config`).
 * The amounts are personal — they are put into the database on this machine
 * and are never written to the repo. The money in is the 250-day planner's
 * reserve, worked out on the screen from journey.get (same data as the planner).
 * Read-only toward trading: never places or changes an order.
 */
import { z } from "zod";
import mongoose, { Schema } from "mongoose";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { istToday } from "../../shared/chainLadder";
import { moveLoan, withReceiving, type Loan, type NeedsConfig } from "../../shared/needs";

interface NeedsDoc extends NeedsConfig { key: string }

const loanSchema = {
  _id: false, id: String, name: String, kind: String, principal: Number, ratePct: Number,
  takenOn: String, interestPaidMonthly: Boolean, interestOnly: Boolean, emi: Number, asOf: String,
};
const needsSchema = new Schema<NeedsDoc>(
  {
    key: { type: String, required: true, unique: true },
    startDate: { type: String, required: true },
    loans: [loanSchema],
    receiving: [{ _id: false, id: String, from: String }],
  },
  // strict:false — older fields (items, salary, jewels) stay in the doc untouched
  { timestamps: true, collection: "needs_config", strict: false },
);
const NeedsModel =
  (mongoose.models.NeedsConfig as mongoose.Model<NeedsDoc>) ??
  mongoose.model<NeedsDoc>("NeedsConfig", needsSchema);

const clean = <T extends object>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as T;

export async function loadNeeds(): Promise<NeedsConfig | null> {
  const doc = await NeedsModel.findOne({ key: "live" }).lean();
  if (!doc) return null;
  return {
    startDate: doc.startDate,
    loans: (doc.loans ?? []).map((l: Loan) => clean({ ...l })),
    receiving: (doc.receiving ?? []).map(({ id, from }) => ({ id, from })),
  };
}

export const needsRouter = router({
  /** Tracker loans (null = not set up on this machine). */
  get: publicProcedure.query(async () => ({ config: await loadNeeds(), today: istToday() })),

  /** Pick the loan that receives the reserve from today (Partha 2026-12-16). */
  setReceiving: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const cfg = await loadNeeds();
      if (!cfg || !cfg.loans.some((l) => l.id === input.id)) return { receiving: cfg?.receiving ?? [] };
      const receiving = withReceiving(cfg, input.id, istToday());
      await NeedsModel.updateOne({ key: "live" }, { $set: { receiving } });
      return { receiving };
    }),

  /** Change the order the loans are listed / spill in. */
  moveLoan: protectedProcedure
    .input(z.object({ id: z.string().min(1), dir: z.union([z.literal(-1), z.literal(1)]) }))
    .mutation(async ({ input }) => {
      const cfg = await loadNeeds();
      if (!cfg) return { loans: [] };
      const loans = moveLoan(cfg.loans, input.id, input.dir);
      await NeedsModel.updateOne({ key: "live" }, { $set: { loans } });
      return { loans };
    }),
});
