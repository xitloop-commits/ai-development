/**
 * Line exit — the trade engine's sell path for the "My orders" screen (T200).
 *
 * Part of TEA, so the invariant holds: only the executor places orders.
 * Decisions (Partha 2026-12-09): market order, one click (no confirm), always
 * the whole line, and ticked lines of the SAME contract go as ONE sell.
 *
 * Safety: if a chosen line is an order the engine itself is tracking as an open
 * trade, that line is exited through the engine's normal exitTrade instead, so
 * the engine's books close too and the end-of-day square-off can't sell it again.
 */
import { getAdapter, isChannelKillSwitchActive } from "../broker/brokerService";
import { createLogger } from "../broker/logger";
import type { ExchangeSegment, OrderParams, ProductType } from "../broker/types";
import { getTradesForDate } from "../portfolio/state";
import { sellGroups, type LedgerLine } from "../../shared/orderLedger";
import { orderLedgerService } from "../orders/orderLedgerService";
import { saveSellLink } from "../orders/sellLinkModel";
import { tradeExecutor } from "./tradeExecutor";
import { cancelSuperLegs, liveLegs } from "./superLegs";

const log = createLogger("TEA", "LineExit");

export interface ExitLinesResult {
  sent: Array<{ contract: string; qty: number; lines: number; orderId: string }>;
  engineExits: Array<{ contract: string; tradeId: string }>;
  failed: Array<{ contract: string; error: string }>;
  skipped: string[];
}

const PRODUCTS: ProductType[] = ["INTRADAY", "CNC", "MARGIN"];
const productOf = (p: string): ProductType => (PRODUCTS.includes(p as ProductType) ? (p as ProductType) : "INTRADAY");

export async function exitLines(lineIds: string[]): Promise<ExitLinesResult> {
  if (isChannelKillSwitchActive("live")) throw new Error("Kill switch is ON — no orders sent.");
  const out: ExitLinesResult = { sent: [], engineExits: [], failed: [], skipped: [] };

  const ledger = await orderLedgerService.get({ force: true });
  if (ledger.error) throw new Error(`Could not read today's orders from Dhan: ${ledger.error}`);
  const want = new Set(lineIds);
  const chosen = ledger.lines.filter((l) => want.has(l.id) && l.status === "OPEN");
  for (const id of lineIds) if (!chosen.some((l) => l.id === id)) out.skipped.push(id);
  if (!chosen.length) return out;

  // ── Safety: lines the engine is tracking → its own exit ──
  const tracked = await getTradesForDate("live", ledger.day).catch(() => [] as any[]);
  const engineOpen = new Map<string, any>();
  for (const t of tracked as any[]) if (t.status === "OPEN" && t.brokerOrderId) engineOpen.set(String(t.brokerOrderId), t);
  const plain: LedgerLine[] = [];
  const engineJobs: Promise<void>[] = [];
  for (const line of chosen) {
    const t = engineOpen.get(line.id);
    if (!t) { plain.push(line); continue; }
    engineJobs.push(
      tradeExecutor
        .exitTrade({
          executionId: `LX-${Date.now()}-${t.id}`,
          positionId: t.id,
          channel: "live",
          exitType: "MARKET",
          reason: "MANUAL",
          triggeredBy: "USER",
          detail: "My orders screen — line exit",
          timestamp: Date.now(),
        })
        .then(() => { out.engineExits.push({ contract: line.contract.label, tradeId: t.id }); })
        .catch((e: any) => { out.failed.push({ contract: line.contract.label, error: e?.message ?? String(e) }); }),
    );
  }

  // ── Super Order lines: clear their target / stop legs BEFORE selling ──
  // (Partha 2026-12-16) a leg left live on a flat position sells again → SHORT.
  const adapter = getAdapter("live");
  const superIds = new Map<string, string>();   // super order id → contract label
  for (const line of chosen) {
    const t = engineOpen.get(line.id);
    superIds.set(String(t?.superOrderId ?? line.id), line.contract.label);
  }
  const book = typeof adapter.listSuperOrders === "function"
    ? await adapter.listSuperOrders().catch((e: any) => { log.warn(`super order book read failed: ${e?.message ?? e}`); return []; })
    : [];
  const superLines = book.filter((o) => superIds.has(o.orderId));
  await Promise.all(plain
    .filter((l) => superLines.some((o) => o.orderId === l.id && liveLegs(o).length))
    .map((l) => cancelSuperLegs(adapter, l.id, `line exit ${l.id}`)));

  // ── One market sell per contract ──
  const byId = new Map(plain.map((l) => [l.id, l]));
  const sellJobs = sellGroups(plain).map(async (g, i) => {
    const first = byId.get(g.lines[0].lineId)!;
    const c = first.contract;
    const params: OrderParams = {
      instrument: g.securityId, // numeric id → used as-is by the Dhan adapter
      exchange: first.exchange as ExchangeSegment,
      transactionType: "SELL",
      optionType: c.optionType,
      strike: c.strike,
      expiry: c.expiry,
      quantity: g.qty,
      price: 0,
      orderType: "MARKET",
      productType: productOf(first.productType),
      tag: `LX-${Date.now().toString(36)}-${i}`.slice(0, 25),
    };
    try {
      const res = await adapter.placeOrder(params);
      if (!res?.orderId) throw new Error(res?.message ?? "Dhan returned no order id");
      await saveSellLink({ sellOrderId: String(res.orderId), day: ledger.day, lines: g.lines }).catch((e) =>
        log.error(`sell ${res.orderId} placed but link save FAILED (will pair oldest-first): ${e?.message ?? e}`),
      );
      log.info(`exitLines SELL ${c.label} qty=${g.qty} lines=${g.lines.map((l) => l.lineId).join(",")} order=${res.orderId} status=${res.status}`);
      out.sent.push({ contract: c.label, qty: g.qty, lines: g.lines.length, orderId: String(res.orderId) });
    } catch (e: any) {
      log.error(`exitLines SELL FAILED ${c.label} qty=${g.qty}: ${e?.message ?? e}`);
      out.failed.push({ contract: c.label, error: e?.message ?? String(e) });
    }
  });

  await Promise.all([...engineJobs, ...sellJobs]);

  // ── Verify: no target / stop leg of an exited super order may stay live ──
  if (superLines.length && typeof adapter.listSuperOrders === "function") {
    const after = await adapter.listSuperOrders().catch(() => [] as typeof book);
    for (const o of after.filter((x) => superIds.has(x.orderId) && liveLegs(x).length)) {
      const r = await cancelSuperLegs(adapter, o.orderId, "line exit verify");
      if (r.stillLive.length) {
        const msg = `${superIds.get(o.orderId)}: sold, but its super order ${r.stillLive.join(" + ")} is STILL LIVE at Dhan — cancel it in Dhan NOW or it can sell again (short)`;
        log.error(`exitLines ${msg}`);
        out.failed.push({ contract: superIds.get(o.orderId) ?? o.orderId, error: msg });
      }
    }
  }
  orderLedgerService.invalidate();
  return out;
}
