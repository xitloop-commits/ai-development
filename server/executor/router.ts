/**
 * Trade Executor Agent — tRPC router.
 *
 * Exposes spec §4 inputs as `executor.*` procedures. Every other agent /
 * UI consumer uses these to submit trade intent; nothing else should call
 * brokerService directly.
 *
 * Two flavours of write API:
 *   - Formal (spec §4): `submitTrade`, `modifyOrder`, `exitTrade` — used
 *     by RCA, AI, future SEA. Caller supplies fully-resolved fields.
 *   - UI-compat: `placeTrade`, `updateTrade` — used by the Trading Desk
 *     and signal trade buttons. Server resolves lot size, contract
 *     securityId, default SL/TP %, then delegates to the formal API.
 *     UI's `exitTrade` shape is small enough that the client translates
 *     it on the fly into the formal `exitTrade` request.
 */

import { unitsOf } from "../../shared/unitsPerQty";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { publicProcedure, protectedProcedure, router } from "../_core/trpc";
import { sprintOpeningLevels } from "../portfolio/aiModeConfig";
import { tradeExecutor } from "./tradeExecutor";
import {
  resolveContract,
  resolveLotSize,
  resolveNearestExpiry,
} from "./tradeResolution";
import { getExecutorSettings, updateExecutorSettings } from "./settings";
import { getCapitalState, getDayRecord } from "../portfolio/state";
import { notifyTradeExit } from "../_core/tradeEventNotifier";
import { calculateAvailableCapital, calculatePositionSize } from "../portfolio/compounding";
import { getActiveBrokerConfig } from "../broker/brokerConfig";
import { getActiveBroker } from "../broker/brokerService";
import { portfolioAgent } from "../portfolio";
import { tickHandler } from "../portfolio/tickHandler";
import { planPanelStopLoss, applyPanelStopLoss } from "./panelStopLoss";

const channelSchema = z.enum([
  "paper", "live",
]);

const trailingStopSchema = z.object({
  enabled: z.boolean(),
  distance: z.number().nonnegative(),
  trigger: z.number().nonnegative(),
});

const submitTradeSchema = z.object({
  executionId: z.string().min(1),
  tradeId: z.string().optional(),
  channel: channelSchema,
  origin: z.enum(["RCA", "AI", "USER"]),

  instrument: z.string().min(1),
  direction: z.enum(["BUY", "SELL"]),
  quantity: z.number().positive(),
  entryPrice: z.number().positive(),

  stopLoss: z.number().nullable(),
  takeProfit: z.number().nullable(),
  trailingStopLoss: trailingStopSchema.optional(),

  orderType: z.enum(["MARKET", "LIMIT"]),
  productType: z.enum(["INTRADAY", "BO", "MIS", "CNC"]),

  optionType: z.enum(["CE", "PE", "FUT"]).optional(),
  strike: z.number().optional(),
  expiry: z.string().optional(),
  contractSecurityId: z.string().optional(),

  capitalPercent: z.number().min(0).max(100).optional(),
  timestamp: z.number(),
});

const modifyOrderSchema = z.object({
  executionId: z.string().min(1),
  positionId: z.string().min(1),
  channel: channelSchema,
  modifications: z.object({
    stopLoss: z.number().nullable().optional(),
    takeProfit: z.number().nullable().optional(),
    stopLossPrice: z.number().nullable().optional(),
    targetPrice: z.number().nullable().optional(),
    trailingStopLoss: trailingStopSchema.optional(),
  }),
  reason: z.enum([
    "MOMENTUM_ADJUSTMENT",
    "VOLATILITY_ADJUSTMENT",
    "AI_SIGNAL",
    "DISCIPLINE_REQUEST",
    "USER",
  ]),
  detail: z.string().optional(),
  timestamp: z.number(),
});

const exitTradeSchema = z.object({
  executionId: z.string().min(1),
  positionId: z.string().min(1),
  channel: channelSchema,
  exitType: z.enum(["MARKET", "LIMIT"]),
  exitPrice: z.number().positive().optional(),
  reason: z.enum([
    "MOMENTUM_EXIT",
    "VOLATILITY_EXIT",
    "SL_HIT",
    "TSL_HIT",
    "TP_HIT",
    "AGE_EXIT",
    "STALE_PRICE_EXIT",
    "DISCIPLINE_EXIT",
    "AI_EXIT",
    "MANUAL",
    "EOD",
    "EOD_SQUAREOFF",
    "EXPIRY",
  ]),
  triggeredBy: z.enum(["RCA", "BROKER", "DISCIPLINE", "AI", "USER", "PA"]),
  detail: z.string().optional(),
  currentPrice: z.number().optional(),
  currentPnl: z.number().optional(),
  exitAll: z.boolean().optional(),
  partialExit: z.boolean().optional(),
  timestamp: z.number(),
});

// ─── UI-compat schemas (legacy NewTradeForm shape) ──────────────

const uiTradeTypeSchema = z.enum([
  "CALL_BUY",
  "CALL_SELL",
  "PUT_BUY",
  "PUT_SELL",
  "BUY",
  "SELL",
]);

const placeTradeUiSchema = z.object({
  channel: channelSchema,
  instrument: z.string(),
  type: uiTradeTypeSchema,
  strike: z.number().nullable().default(null),
  entryPrice: z.number().positive(),
  // Optional: a trade may be sized by fixed lots (qty), % of capital, or a fixed
  // ₹ amount to spend (lots derived from it, server-side, using the lot size).
  capitalPercent: z.number().min(0).max(100).optional(),
  capitalAmount: z.number().min(0).optional(),
  expiry: z.string().optional().default(""),
  contractSecurityId: z.string().optional().nullable(),
  qty: z.number().int().positive().optional(),
  lotSize: z.number().int().positive().optional(),
  // Equity only: MIS (intraday) or CNC (delivery). Ignored for options.
  productType: z.enum(["INTRADAY", "CNC"]).optional(),
  targetPercent: z.number().optional(),
  stopLossPercent: z.number().optional(),
  targetPrice: z.number().nullable().optional(),
  stopLossPrice: z.number().nullable().optional(),
  trailingStopEnabled: z.boolean().optional(),
  /**
   * Exit strategy for THIS trade. Without it the executor falls back to
   * "sprint", which made the AI menu's manual strategy pills decorative — a book
   * configured for Runway still ran every manual trade on Sprint.
   */
  exitStrategy: z.enum(["sprint", "runway", "anchor", "glide", "ladder", "rider"]).optional(),
  /** T201 trade panel: send MARKET (or LIMIT) instead of the broker default. */
  orderType: z.enum(["MARKET", "LIMIT"]).optional(),
  /**
   * T201 trade panel: the operator exits this trade by hand. The app's automatic
   * target / trailing stop / age exits skip it; only its own fixed stop-loss
   * (if one was given) and the end-of-day close still apply. Partha 2026-12-15.
   */
  manualExitOnly: z.boolean().optional(),
  /** T201 trade panel: send as a Dhan SUPER ORDER (stop + target held at Dhan). */
  superOrder: z.boolean().optional(),
  /** T201 trade panel: trailing stop — the stop stays this % below the peak. */
  trailPercent: z.number().min(0.5).max(90).optional(),
});

const updateTradeUiSchema = z.object({
  channel: channelSchema,
  tradeId: z.string(),
  targetPrice: z.number().positive().optional(),
  stopLossPrice: z.number().positive().optional(),
  trailingStopEnabled: z.boolean().optional(),
});

// ─── B4: BROKER_DESYNC reconciliation ──────────────────────────
//
// After exitTrade or modifyOrder fails at the broker, the trade is
// flagged as desync'd. The operator goes to Dhan to determine TRUE
// state, then calls reconcileDesync with the appropriate action:
//
//   confirm-closed   → broker confirms position gone. Close locally at
//                      the operator-supplied exit price.
//   confirm-still-open → broker confirms position alive. Restore status
//                        and (optionally) overwrite local SL/TP to match
//                        what's currently at broker.
//   cancel-modify    → MODIFY-desync only. Keep local SL/TP unchanged;
//                      just clear the desync flag.
//
const reconcileDesyncSchema = z
  .object({
    channel: channelSchema,
    tradeId: z.string().min(1),
    action: z.enum(["confirm-closed", "confirm-still-open", "cancel-modify"]),
    /** Required when action="confirm-closed" — broker's reported exit price. */
    exitPrice: z.number().positive().optional(),
    /** Required when action="confirm-closed" — operator's chosen reason
     *  for the broker-side close. Stamped on trade.exitReason; status
     *  is always "CLOSED". */
    exitReason: z
      .enum([
        "SL_HIT",
        "TSL_HIT",
        "TP_HIT",
        "MOMENTUM_EXIT",
        "VOLATILITY_EXIT",
        "AGE_EXIT",
        "STALE_PRICE_EXIT",
        "DISCIPLINE_EXIT",
        "AI_EXIT",
        "MANUAL",
        "EOD",
        "EOD_SQUAREOFF",
        "EXPIRY",
      ])
      .optional(),
    /** Required when action="confirm-still-open" — broker's current SL. */
    stopLossPrice: z.number().nullable().optional(),
    /** Required when action="confirm-still-open" — broker's current TP. */
    targetPrice: z.number().nullable().optional(),
    /** Free-text operator note for the audit log. */
    note: z.string().optional(),
  })
  .strict();

export const executorRouter = router({
  // ── Formal API (RCA / AI / SEA) ─────────────────────────────

  /** Spec §4.1 — submit an approved trade for execution. */
  submitTrade: protectedProcedure
    .input(submitTradeSchema)
    .mutation(({ input }) => tradeExecutor.submitTrade(input)),

  /** Spec §4.2 — modify SL / TP / TSL on an open position (live only). */
  modifyOrder: protectedProcedure
    .input(modifyOrderSchema)
    .mutation(({ input }) => tradeExecutor.modifyOrder(input)),

  /** Spec §4.3 — exit a position (paper or live). */
  exitTrade: protectedProcedure
    .input(exitTradeSchema)
    .mutation(({ input }) => tradeExecutor.exitTrade(input)),

  // ── UI-compat (NewTradeForm + signal trade buttons) ─────────

  /**
   * UI-friendly placement: takes the legacy `portfolio.placeTrade` input
   * shape (type / qty / lotSize / capital%, with optional TP/SL %), runs
   * server-side resolution (lot size, option contract, defaults), then
   * delegates to tradeExecutor.submitTrade. Single writer is preserved —
   * this procedure is just an input adapter.
   */
  placeTrade: protectedProcedure
    .input(placeTradeUiSchema)
    .mutation(async ({ input }) => {
      // ── 1. Resolve nearest expiry for option trades when missing ──
      const isOption = /^(CALL|PUT)_/.test(input.type);
      let expiry = input.expiry;
      if (isOption && !expiry) {
        const resolved = await resolveNearestExpiry(input.instrument);
        if (resolved) expiry = resolved;
      }

      // ── 2. Resolve lot size when missing ────────────────────────
      let lotSize = input.lotSize;
      if (isOption && !lotSize) {
        const ls = await resolveLotSize(input.instrument);
        if (ls) lotSize = ls;
      }

      // ── 3. Resolve option contract + LTP delta-shift ────────────
      let contractSecurityId = input.contractSecurityId ?? undefined;
      let strike = input.strike;
      let entryPrice = input.entryPrice;
      let targetPriceOverride = input.targetPrice ?? null;
      let stopLossPriceOverride = input.stopLossPrice ?? null;
      if (isOption && !contractSecurityId && expiry && strike != null) {
        const isCall = input.type.startsWith("CALL");
        const resolved = await resolveContract(input.instrument, expiry, strike, isCall);
        if (resolved) {
          contractSecurityId = resolved.secId;
          strike = resolved.strike;
          const delta = resolved.ltp - entryPrice;
          entryPrice = resolved.ltp;
          if (targetPriceOverride != null) targetPriceOverride += delta;
          if (stopLossPriceOverride != null) stopLossPriceOverride += delta;
        }
      }

      // Safety net: an option must have a resolved contract securityId before
      // it can be placed. If the chain returned no match (bad strike/expiry, or
      // an empty chain), reject here with a clear message instead of letting the
      // bare underlying name ("NIFTY 50") leak to the broker as a securityId.
      if (isOption && !contractSecurityId) {
        const ceOrPe = input.type.startsWith("CALL") ? "CE" : "PE";
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            `Could not resolve a tradeable contract for ${input.instrument} ` +
            `${strike ?? "?"} ${ceOrPe} ${expiry || "(no expiry)"}. ` +
            `The option chain returned no match — check the strike and expiry.`,
        });
      }

      // ── 4. Compute qty + margin ─────────────────────────────────
      const state = await getCapitalState(input.channel);
      const day = await portfolioAgent.ensureCurrentDay(input.channel);
      const openMargin = day.trades
        .filter((t) => t.status === "OPEN")
        .reduce((sum, t) => sum + t.entryPrice * t.qty * unitsOf(t), 0);
      const available = calculateAvailableCapital(state.tradingPool, openMargin);

      let qty: number;
      let margin: number;
      if (input.qty != null && input.qty > 0) {
        qty = input.qty * (lotSize ?? 1);
        margin = qty * entryPrice;
      } else if (input.capitalPercent != null && input.capitalPercent > 0) {
        ({ qty, margin } = calculatePositionSize(
          available,
          input.capitalPercent,
          entryPrice,
          lotSize ?? 1,
        ));
      } else if (input.capitalAmount != null && input.capitalAmount > 0) {
        // Fixed ₹ to spend → lots = floor(₹ / (premium × lotSize)), min 1.
        const ls = lotSize ?? 1;
        const lots = Math.max(1, Math.floor(input.capitalAmount / (entryPrice * ls)));
        qty = lots * ls;
        margin = qty * entryPrice;
      } else {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Provide qty (lots), capitalPercent, or capitalAmount to size the trade",
        });
      }

      // Intraday stocks are leveraged — block the REAL Dhan margin (per-stock
      // 1x–5x, e.g. REC 1000 = ~₹71k not ₹355k), not full value. Falls back to
      // full value if the margin quote is unavailable (conservative). Delivery
      // (CNC) + options stay at full value / premium.
      const equityIntraday =
        (input.type === "BUY" || input.type === "SELL") &&
        (input.productType ?? "INTRADAY") === "INTRADAY";
      if (equityIntraday && input.contractSecurityId) {
        const broker = getActiveBroker();
        if (broker?.getOrderMargin) {
          try {
            const m = await broker.getOrderMargin({
              securityId: input.contractSecurityId,
              exchangeSegment: "NSE_EQ",
              transactionType: input.type === "SELL" ? "SELL" : "BUY",
              quantity: qty,
              productType: "INTRADAY",
              price: entryPrice,
            });
            if (m.totalMargin > 0) margin = m.totalMargin;
          } catch {
            /* keep full-value margin — conservative fallback */
          }
        }
      }

      if (margin > available) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Insufficient capital for this trade",
        });
      }

      // ── 5. Resolve TP / SL — absolute → explicit %-from-entry → configured
      //    default (percent OR fixed ₹, per slMode/targetMode) ─
      const isBuy = input.type.includes("BUY");
      // Equity = a plain BUY/SELL (options are CALL_/PUT_). A discretionary stock
      // market-buy carries no auto SL/TP — the option-tuned defaults produce a
      // nonsensical R:R and would trip the pre-trade gate. Managed manually.
      const isEquity = input.type === "BUY" || input.type === "SELL";
      const config = await getActiveBrokerConfig();
      // Opening SL/TP defaults come from the AI menu's Sprint block — the single
      // authority for these. What the operator explicitly typed still wins (the
      // branches below check input first); this only fills a field left blank.
      //
      // Replaces resolveRiskLevels(broker settings). Two knowingly dropped
      // behaviours, neither in use on the active broker config:
      //   - per-instrument SL (`settings.instrumentSl`) — the AI menu has no
      //     per-instrument SL, so one % now applies to every instrument;
      //   - fixed-₹ NET target (`targetMode: "fixed"`), which sized the target
      //     to clear charges. The AI menu's Sprint TP is a percentage only.
      const aiLevels = sprintOpeningLevels(input.channel, entryPrice, isBuy, qty);

      let resolvedTakeProfit: number | null;
      if (input.targetPrice !== undefined) {
        resolvedTakeProfit = targetPriceOverride; // absolute override (delta-shifted)
      } else if (input.targetPercent !== undefined) {
        resolvedTakeProfit = isBuy
          ? Math.round(entryPrice * (1 + input.targetPercent / 100) * 100) / 100
          : Math.round(entryPrice * (1 - input.targetPercent / 100) * 100) / 100;
      } else if (isEquity) {
        resolvedTakeProfit = null; // no auto target on a discretionary stock buy
      } else {
        // AI menu, NOT broker settings. See sprintOpeningLevels.
        resolvedTakeProfit = aiLevels.takeProfit;
      }

      let resolvedStopLoss: number | null;
      if (input.stopLossPrice !== undefined) {
        resolvedStopLoss = stopLossPriceOverride;
      } else if (input.stopLossPercent !== undefined) {
        resolvedStopLoss = isBuy
          ? Math.round(entryPrice * (1 - input.stopLossPercent / 100) * 100) / 100
          : Math.round(entryPrice * (1 + input.stopLossPercent / 100) * 100) / 100;
      } else if (isEquity) {
        resolvedStopLoss = null; // no auto stop on a discretionary stock buy (skips R:R gate)
      } else {
        // AI menu, NOT broker settings. See sprintOpeningLevels.
        resolvedStopLoss = aiLevels.stopLoss;
      }

      // ── 5a. T201 trade panel buys MUST carry a stop loss AND a target — no
      //     stop/target, no order (Partha 2026-12-15). Panel buys = manualExitOnly.
      if (input.manualExitOnly && isBuy) {
        if (!(resolvedStopLoss != null && resolvedStopLoss > 0)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Stop loss is required for trade panel buys." });
        }
        if (!(resolvedTakeProfit != null && resolvedTakeProfit > 0)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Target is required for trade panel buys." });
        }
      }

      // ── 5b. T201 panel Super Order: Dhan needs BOTH legs — both always come
      //     from the panel (step 5a).
      //     Trailing: Dhan keeps the stop gap (buy × stop%) and lifts it by
      //     `trailingJump` ₹ each time the price rises that much — 1% of the buy.
      const sup = panelSuperLevels({
        superOrder: input.superOrder === true && isOption && isBuy,
        entryPrice,
        stopLoss: resolvedStopLoss,
        takeProfit: resolvedTakeProfit,
        trailPercent: input.trailPercent,
      });
      resolvedStopLoss = sup.stopLoss;
      resolvedTakeProfit = sup.takeProfit;

      // ── 6. Resolve order type / product type from broker config (reuses `config`) ─
      // Equity is a discretionary market buy/sell — send MARKET so it fills
      // reliably (a LIMIT-at-LTP can hang if the price moves). Options keep the
      // configured order type.
      const orderType = isEquity
        ? "MARKET"
        : (input.orderType ?? (config?.settings?.orderType as "MARKET" | "LIMIT" | undefined) ?? "LIMIT");
      // Equity (stock) trades route to NSE_EQ cash and carry their own product
      // type — MIS→INTRADAY (default) or CNC (delivery); options keep the config
      // default. (`isEquity` computed above.)
      const productType = isEquity
        ? (input.productType ?? "INTRADAY")
        : ((config?.settings?.productType as "INTRADAY" | "CNC" | undefined) ?? "INTRADAY");

      // ── 7. Hand off to TEA's formal API ─────────────────────────
      const optionTypeForExec: "CE" | "PE" | "FUT" | undefined = isEquity
        ? undefined
        : input.type.startsWith("CALL") ? "CE" : input.type.startsWith("PUT") ? "PE" : "FUT";
      const direction: "BUY" | "SELL" = isBuy ? "BUY" : "SELL";

      const submitResp = await tradeExecutor.submitTrade({
        executionId: `UI-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        channel: input.channel,
        origin: "USER",
        instrument: input.instrument,
        direction,
        quantity: qty,
        // The router already resolved this to compute qty; it was being dropped
        // here, so every trade persisted lotSize: null and the desk's lot
        // tooltip fabricated "1 lot of 1" beside a 650-unit position.
        lotSize,
        entryPrice,
        stopLoss: resolvedStopLoss,
        takeProfit: resolvedTakeProfit,
        // Trailing stop: honour the form's explicit toggle when present,
        // otherwise fall back to the broker-wide trailingStopEnabled default.
        // Resolved here (like the SL/TP %-defaults above) so the trade record
        // carries a concrete value that survives persistence — the position
        // schema coerces an unset flag to false on save.
        trailingStopLoss: {
          enabled: input.trailingStopEnabled ?? config?.settings?.trailingStopEnabled ?? false,
          distance: 0,
          trigger: 0,
        },
        orderType,
        productType,
        assetClass: isEquity ? "equity" : "option",
        optionType: optionTypeForExec,
        strike: strike ?? undefined,
        expiry: expiry || undefined,
        contractSecurityId,
        capitalPercent: input.capitalPercent,
        // Carry the caller's strategy through; the executor defaults to sprint
        // when absent, which is what silently ignored the manual config.
        exitStrategy: input.exitStrategy,
        manualExitOnly: input.manualExitOnly,
        superOrder: sup.superOrder || undefined,
        trailingJump: sup.trailingJump,
        trailPercent: input.trailPercent,
        timestamp: Date.now(),
      });
      if (!submitResp.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: submitResp.error ?? "Trade submission rejected",
        });
      }

      // Return the trade record + day (matches legacy `portfolio.placeTrade`
      // response shape for backward compat with existing UI code).
      const updatedDay = await getDayRecord(input.channel, state.currentDayIndex);
      const trade = updatedDay?.trades.find((t) => t.id === submitResp.tradeId);
      void margin;
      return { trade, day: updatedDay };
    }),

  // ── Settings (shared TEA / RCA / recovery tunables) ────────

  /** Read the executor settings doc. Defaults applied when Mongo empty. */
  getSettings: publicProcedure.query(() => getExecutorSettings()),

  /** Update one or more executor settings fields. Cache invalidated. */
  updateSettings: protectedProcedure
    .input(
      z.object({
        rcaMaxAgeMs: z.number().int().min(60_000).max(24 * 60 * 60 * 1000).optional(),
        rcaStaleTickMs: z.number().int().min(30_000).max(60 * 60 * 1000).optional(),
        rcaVolThreshold: z.number().min(0).max(2).optional(),
        rcaChannels: z.array(channelSchema).min(0).max(7).optional(),
        // B4-followup — desync auto kill-switch
        desyncKillSwitchEnabled: z.boolean().optional(),
        desyncKillSwitchThreshold: z.number().int().min(1).max(50).optional(),
        desyncKillSwitchWindowSeconds: z.number().int().min(60).max(86_400).optional(),
        // T86 γ — EOD auto square-off (IST "HH:mm" per exchange)
        eodSquareoffEnabled: z.boolean().optional(),
        eodSquareoffNseTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:mm").optional(),
        eodSquareoffMcxTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:mm").optional(),
      }),
    )
    .mutation(({ input }) => updateExecutorSettings(input)),

  /**
   * B4 — Reconcile a BROKER_DESYNC trade. Operator-driven; assumes the
   * operator has verified the trade's true state at the broker (Dhan UI)
   * before calling. This procedure mutates local state to match.
   */
  reconcileDesync: protectedProcedure
    .input(reconcileDesyncSchema)
    .mutation(async ({ input }) => {
      const day = await portfolioAgent.ensureCurrentDay(input.channel);
      const trade = day.trades.find((t) => t.id === input.tradeId);
      if (!trade) {
        throw new TRPCError({ code: "NOT_FOUND", message: `Trade not found: ${input.tradeId}` });
      }
      if (!trade.desync) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Trade ${input.tradeId} is not in BROKER_DESYNC state`,
        });
      }

      switch (input.action) {
        case "confirm-closed": {
          if (input.exitPrice == null || !input.exitReason) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "confirm-closed requires exitPrice + exitReason",
            });
          }
          const result = await portfolioAgent.closeTrade(
            input.channel,
            input.tradeId,
            input.exitPrice,
            input.exitReason,
          );
          // closeTrade already drops the desync marker on success.
          // 2026-07-01: Telegram push for reconciled-closed trades.
          // Previously this path was silent — the two other exit paths
          // (tradeExecutor.exitTrade + recordAutoExit) fired notifications,
          // but a trade closed via desync reconcile skipped the notifier.
          // Result: whenever the operator confirmed a stuck trade closed
          // via the UI, no yow-partha message went out. Now covered.
          const grossEntryValue = result.trade.entryPrice * result.trade.qty;
          notifyTradeExit({
            channel: input.channel,
            instrument: result.trade.instrument,
            type: result.trade.type,
            strike: result.trade.strike ?? null,
            qty: result.trade.qty,
            entryPrice: result.trade.entryPrice,
            exitPrice: input.exitPrice,
            realizedPnl: result.pnl,
            realizedPnlPercent:
              grossEntryValue > 0 ? (result.pnl / grossEntryValue) * 100 : 0,
            reason: input.exitReason,
            triggeredBy: "USER",
            durationSeconds: Math.round(
              ((result.trade.closedAt ?? Date.now()) - result.trade.openedAt) / 1000,
            ),
            cohort: result.trade.cohort ?? null,
            exitStrategy: result.trade.exitStrategy,
          });
          return {
            success: true as const,
            action: input.action,
            trade: result.trade,
            pnl: result.pnl,
          };
        }

        case "confirm-still-open": {
          // clearTradeDesync flips BROKER_DESYNC → OPEN and removes the
          // marker. After it runs the trade is in OPEN state, so PA's
          // updateTrade (which guards on OPEN) can apply SL/TP corrections
          // captured from the broker UI.
          await portfolioAgent.clearTradeDesync(input.channel, input.tradeId);
          if (input.stopLossPrice !== undefined || input.targetPrice !== undefined) {
            await portfolioAgent.updateTrade(input.channel, input.tradeId, {
              stopLossPrice: input.stopLossPrice ?? undefined,
              targetPrice: input.targetPrice ?? undefined,
            });
          }
          const refreshed = (await portfolioAgent.ensureCurrentDay(input.channel))
            .trades.find((t) => t.id === input.tradeId);
          return { success: true as const, action: input.action, trade: refreshed };
        }

        case "cancel-modify": {
          if (trade.desync.kind !== "MODIFY") {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "cancel-modify only valid for MODIFY-kind desync",
            });
          }
          await portfolioAgent.clearTradeDesync(input.channel, input.tradeId);
          const refreshed = (await portfolioAgent.ensureCurrentDay(input.channel))
            .trades.find((t) => t.id === input.tradeId);
          return { success: true as const, action: input.action, trade: refreshed };
        }
      }
    }),

  /**
   * Roll the exit strategy on an OPEN trade (the desk's strategy pill).
   *
   * Goes straight to portfolioAgent.updateTrade rather than through
   * modifyOrder: this is LOCAL state only. There is no broker order to modify —
   * routing it through the broker path could fire a real modify call for a
   * change the exchange knows nothing about.
   *
   * Glide is refused for any cohort but MA-Signal: it has no stop of its own and
   * relies on MA's leg-end EXIT, so on another cohort nothing would ever close
   * the trade (same rule as resolveExitStrategy and the RCA fan-out).
   */
  setExitStrategy: protectedProcedure
    .input(z.object({
      channel: channelSchema,
      tradeId: z.string().min(1),
      exitStrategy: z.enum(["sprint", "runway", "anchor", "glide", "ladder", "rider"]),
    }))
    .mutation(async ({ input }) => {
      const day = await portfolioAgent.ensureCurrentDay(input.channel);
      const existing = day.trades.find((t) => t.id === input.tradeId);
      if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Trade not found" });
      if (existing.status !== "OPEN") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Only an OPEN trade's strategy can be changed" });
      }
      if (input.exitStrategy === "glide" && existing.cohort !== "ma_signal") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Glide needs the MA-Signal cohort — nothing would close this trade otherwise.",
        });
      }
      const { trade } = await portfolioAgent.updateTrade(input.channel, input.tradeId, {
        exitStrategy: input.exitStrategy,
      });
      return { trade };
    }),

  /**
   * UI-friendly SL / TP / TSL update. Wraps tradeExecutor.modifyOrder with
   * the legacy `portfolio.updateTrade` input shape.
   */
  updateTrade: protectedProcedure
    .input(updateTradeUiSchema)
    .mutation(async ({ input }) => {
      const positionId = `POS-${input.tradeId.replace(/^T/, "")}`;
      const resp = await tradeExecutor.modifyOrder({
        executionId: `UI-MOD-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        positionId,
        channel: input.channel,
        modifications: {
          stopLossPrice: input.stopLossPrice,
          targetPrice: input.targetPrice,
          trailingStopLoss: input.trailingStopEnabled !== undefined
            ? { enabled: input.trailingStopEnabled, distance: 0, trigger: 0 }
            : undefined,
        },
        reason: "USER",
        timestamp: Date.now(),
      });
      if (!resp.success) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: resp.error ?? "Modify rejected",
        });
      }
      // Drop the tick engine's cached copy of this channel so the next tick
      // re-reads the trade FRESH (with the new SL/TP + override flags). Without
      // this the ~2s stale cache recomputes over the edit and re-persists the old
      // level — the "dragged line resets after a moment" bug.
      tickHandler.clearStateCache(input.channel);
      const day = await portfolioAgent.ensureCurrentDay(input.channel);
      const trade = day.trades.find((t) => t.id === input.tradeId);
      return { trade };
    }),

  /**
   * Toggle per-trade risk overrides (paper): `stopLossDisabled` suppresses the
   * hard-floor stoploss exit (the trailing stop still exits once the stop moves);
   * `tslMode` switches the trailing stop between "auto" (server trails) and
   * "manual" (frozen — operator sets the stop via updateTrade). Direct
   * portfolio-state edit — no broker call, since these govern the paper exit loop.
   */
  /**
   * T201 trade panel — stop loss on trades ALREADY OPEN. `slPct` null = remove.
   * plan = what would change (screen shows a confirm); apply = write it.
   */
  planPanelStopLoss: protectedProcedure
    .input(z.object({ slPct: z.number().min(1).max(90).nullable() }))
    .mutation(({ input }) => planPanelStopLoss(input.slPct)),
  applyPanelStopLoss: protectedProcedure
    .input(z.object({ slPct: z.number().min(1).max(90).nullable() }))
    .mutation(({ input }) => applyPanelStopLoss(input.slPct)),

  setTradeRisk: protectedProcedure
    .input(
      z.object({
        channel: channelSchema,
        tradeId: z.string(),
        stopLossDisabled: z.boolean().optional(),
        targetDisabled: z.boolean().optional(),
        tslMode: z.enum(["auto", "manual"]).optional(),
        manualExitOnly: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { trade } = await portfolioAgent.updateTrade(input.channel, input.tradeId, {
        stopLossDisabled: input.stopLossDisabled,
        targetDisabled: input.targetDisabled,
        tslMode: input.tslMode,
        manualExitOnly: input.manualExitOnly,
      });
      return { trade };
    }),
});

/**
 * T201 trade panel — levels for a Dhan Super Order (Partha 2026-12-15). Dhan
 * needs both a stop and a target — both are always the user's (panel buys
 * require them, step 5a; nothing is invented here). TSL → `trailingJump` =
 * 1% of the buy (min ₹0.05). Not a Super Order → levels pass through unchanged.
 */
export function panelSuperLevels(p: {
  superOrder: boolean;
  entryPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  trailPercent?: number;
}): { superOrder: boolean; stopLoss: number | null; takeProfit: number | null; trailingJump?: number } {
  if (!p.superOrder || !(p.entryPrice > 0)) {
    return { superOrder: false, stopLoss: p.stopLoss, takeProfit: p.takeProfit };
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    superOrder: true,
    stopLoss: p.stopLoss,
    takeProfit: p.takeProfit,
    trailingJump: p.trailPercent && p.trailPercent > 0 ? Math.max(0.05, r2(p.entryPrice * 0.01)) : undefined,
  };
}
