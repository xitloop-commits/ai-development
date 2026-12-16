/**
 * Monthly needs + loan targets tracker (Partha 2026-12-16, PROJECT_TODO item 28).
 *
 * Stores only the tracker's items (local MongoDB, collection `needs_config`).
 * The amounts are personal — they are put into the database on this machine
 * and are never written to the repo. The money in is the 250-day planner's
 * reserve, worked out on the screen from journey.get (same data as the planner).
 * Read-only toward trading: never places or changes an order.
 */
import { z } from "zod";
import mongoose, { Schema } from "mongoose";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { istToday } from "../../shared/chainLadder";
import { moveJewel, type NeedsConfig } from "../../shared/needs";

interface NeedsDoc extends NeedsConfig { key: string }

const needsSchema = new Schema<NeedsDoc>(
  {
    key: { type: String, required: true, unique: true },
    startDate: { type: String, required: true },
    salary: { type: Number, default: null },
    items: [{ _id: false, id: String, name: String, kind: String, amount: Number,
      outstanding: Number, ratePct: Number, interestOnly: Boolean }],
    jewels: [{ _id: false, id: String, name: String, principal: Number, ratePct: Number, takenOn: String,
      interestPaidMonthly: Boolean }],
  },
  { timestamps: true, collection: "needs_config" },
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
    ...(doc.salary != null ? { salary: doc.salary } : {}),
    items: (doc.items ?? []).map((i) => clean({ ...i })),
    jewels: (doc.jewels ?? []).map((j) => clean({ ...j })),
  };
}

export const needsRouter = router({
  /** Tracker items (null = not set up on this machine). */
  get: publicProcedure.query(async () => ({ config: await loadNeeds(), today: istToday() })),

  /** Change the order the jewel loans are filled in. */
  moveJewel: protectedProcedure
    .input(z.object({ id: z.string().min(1), dir: z.union([z.literal(-1), z.literal(1)]) }))
    .mutation(async ({ input }) => {
      const cfg = await loadNeeds();
      if (!cfg) return { jewels: [] };
      const jewels = moveJewel(cfg.jewels, input.id, input.dir);
      await NeedsModel.updateOne({ key: "live" }, { $set: { jewels } });
      return { jewels };
    }),
});
