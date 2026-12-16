/**
 * "My orders" screen API (T200): today's per-order ledger + line exits.
 * Exits go through the trade engine (server/executor/lineExit.ts).
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, publicProcedure, router } from "../_core/trpc";
import { orderLedgerService } from "./orderLedgerService";
import { exitLines } from "../executor/lineExit";
import { openStops } from "../executor/panelStopLoss";

export const myOrdersRouter = router({
  /** One day's lines on the main account (one per buy order). No day = today (live). */
  ledger: publicProcedure
    .input(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional())
    .query(({ input }) => orderLedgerService.getDay(input?.day)),

  /** Day tabs: today first, then earlier days with saved orders. */
  days: publicProcedure.query(() => orderLedgerService.days()),

  /** Stop inputs of open trades → trade rows show profit locked by the trailing stop. */
  openStops: publicProcedure.query(() => openStops()),

  /** Market-sell the whole of each chosen line; same contract = one sell. */
  exitLines: protectedProcedure
    .input(z.object({ lineIds: z.array(z.string().min(1)).min(1).max(200) }))
    .mutation(async ({ input }) => {
      try {
        return await exitLines(input.lineIds);
      } catch (e: any) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: e?.message ?? String(e) });
      }
    }),
});
