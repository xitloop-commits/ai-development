/**
 * "My orders" ledger service (T200).
 *
 * Builds today's per-order ledger for the MAIN Dhan account (live channel,
 * dhan-primary-ac) from:
 *   - Dhan's LIVE ORDER MESSAGES (order WebSocket): every buy / sell — from
 *     this screen or the Dhan app — lands here within a second, no API call;
 *   - Dhan's trade book, read ONCE at start (orders placed before the app
 *     opened) and as a rare safety re-read — it counts against Dhan's order
 *     rate limit (HTTP 429 DH-904 seen live 2026-12-09 when polled often);
 *   - saved sell → lines links (sells sent from this screen);
 *   - the trade engine's own closed trades (buy order → exit order), so an
 *     engine exit (EOD square-off, SL, …) closes its own line, not the oldest.
 * The spouse account is never read.
 */
import { getMcxLot } from "../broker/adapters/dhan/mcxLots";
import { MCX_LOT_FALLBACK } from "../../shared/unitsPerQty";
import { getAdapter } from "../broker/brokerService";
import { tickBus } from "../broker/tickBus";
import { getScripBySecurityId, resolveMCXFutcom } from "../broker/adapters/dhan/scripMaster";
import { createLogger } from "../broker/logger";
import { getUserSettings } from "../userSettings";
import { getTradesForDate } from "../portfolio/state";
import { DEFAULT_CHARGES, type ChargeRate } from "../../shared/chargesEngine";
import { istToday } from "../../shared/chainLadder";
import {
  buildLedger,
  ordersFromFills,
  type Ledger,
  type LedgerContract,
  type LedgerFill,
  type SellLink,
} from "../../shared/orderLedger";
import { sellLinksForDay } from "./sellLinkModel";
import { daysWithFills, fillsForDay, saveOrderFill } from "./orderFillModel";

const log = createLogger("BSA", "OrderLedger");
const PRIMARY = "dhan-primary-ac";
/** Nifty 50 index on Dhan — kept subscribed all session by the chain recorder. */
const NIFTY_SEGMENT = "IDX_I";
const NIFTY_ID = "13";
const niftyNow = (): number | undefined => {
  const t = tickBus.getLatestTick(NIFTY_SEGMENT, NIFTY_ID);
  return t && t.ltp > 0 ? t.ltp : undefined;
};
/**
 * The underlying's price when an order happens — Nifty for NSE options, the
 * Natural Gas future for MCX options (Natural Gas tab, Partha 2026-12-16).
 * Stored on the fill as `nifty` (the strike line's marker level).
 */
export const underlyingNow = (securityId: string): number | undefined => {
  if (exchangeOf(securityId) !== "MCX_COMM") return niftyNow();
  const und = getScripBySecurityId(securityId)?.underlyingSymbol || "NATURALGAS";
  const fut = resolveMCXFutcom(und);
  const t = fut ? tickBus.getLatestTick("MCX_COMM", fut.securityId) : undefined;
  return t && t.ltp > 0 ? t.ltp : undefined;
};
/** Safety re-read of the trade book (orders the live messages may have missed). */
const BOOK_REFRESH_MS = 5 * 60_000;
/** After a failed read (e.g. 429), wait at least this long before the next one. */
const BOOK_BACKOFF_MS = 60_000;
/** Links + engine trades are local (Mongo) — refresh them this often. */
const LOCAL_MAX_AGE_MS = 1500;

export interface LedgerSnapshot extends Ledger {
  day: string;
  updatedAt: number;
  error?: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** 09:00 IST on `day` — before any trade, so a carried-in buy is always first. */
export function dayStartMs(day: string): number {
  return Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), 3, 30);
}

/** Made-up start-of-day BUYs for overnight positions carried in (pure; tested). */
export function carryFills(
  positions: Array<{ securityId?: string; exchange?: string; productType?: string; carryBuyQty?: number; carryBuyAvg?: number }>,
  day: string,
): LedgerFill[] {
  const out: LedgerFill[] = [];
  for (const p of positions) {
    if (!p.securityId || !(p.carryBuyQty && p.carryBuyQty > 0) || !(p.carryBuyAvg && p.carryBuyAvg > 0)) continue;
    out.push({
      orderId: `CF-${day}-${p.securityId}-${p.productType ?? ""}`,
      securityId: String(p.securityId),
      side: "BUY",
      qty: p.carryBuyQty,
      price: Math.round(p.carryBuyAvg * 100) / 100,
      time: dayStartMs(day),
      exchange: p.exchange ?? "NSE_FNO",
      productType: p.productType,
      carried: true,
    });
  }
  return out;
}

export function contractFromScrip(securityId: string): LedgerContract | undefined {
  const s = getScripBySecurityId(securityId);
  if (!s || (s.optionType !== "CE" && s.optionType !== "PE")) return undefined;
  const [, m, d] = (s.expiryDateOnly ?? "").split("-");
  const exp = d && m ? `${d} ${MONTHS[Number(m) - 1]}` : s.expiryDateOnly;
  const und = s.underlyingSymbol || s.tradingSymbol.split("-")[0];
  return {
    label: `${und} ${s.strikePrice} ${s.optionType} · ${exp}`,
    underlying: und,
    strike: s.strikePrice,
    optionType: s.optionType,
    expiry: s.expiryDateOnly,
    lotSize: s.lotSize > 0 ? s.lotSize : 1,
    // MCX options are counted in lots by Dhan → rupees ×lot size (Natural Gas 1,250), 2026-12-16
    unitsPerQty: s.exchange === "MCX" && !(s.lotSize > 1) ? (getMcxLot(und) ?? MCX_LOT_FALLBACK[und.toUpperCase()] ?? 1) : 1,
  };
}

async function chargeRates(): Promise<ChargeRate[]> {
  try {
    const s = await getUserSettings(1);
    const r = s?.charges?.rates as ChargeRate[] | undefined;
    return r && r.length ? r : DEFAULT_CHARGES;
  } catch {
    return DEFAULT_CHARGES;
  }
}

/** Engine-placed buys that the engine itself exited → link exit order → that line. */
async function engineLinks(day: string): Promise<SellLink[]> {
  try {
    const trades = await getTradesForDate("live", day);
    return trades
      .filter((t: any) => t.brokerOrderId && t.exitBrokerOrderId)
      .map((t: any) => ({ sellOrderId: String(t.exitBrokerOrderId), lines: [{ lineId: String(t.brokerOrderId), qty: t.qty }] }));
  } catch {
    return [];
  }
}

function exchangeOf(securityId: string): string {
  const s = getScripBySecurityId(securityId);
  if (s?.exchange === "MCX") return "MCX_COMM";
  return s?.exchange === "BSE" ? "BSE_FNO" : "NSE_FNO";
}

/**
 * Fold one live order message into the per-order map. Dhan reports the
 * order's CUMULATIVE traded quantity and average price, so the message simply
 * replaces what we know about that order (never adds to it).
 */
export function applyOrderUpdate(orders: Map<string, LedgerFill>, u: any, now = Date.now(), niftyNow?: number): boolean {
  const qty = Number(u?.filledQuantity ?? 0);
  const price = Number(u?.averagePrice ?? 0);
  const side = u?.transactionType;
  if (!u?.orderId || !u?.securityId || !(qty > 0) || !(price > 0) || (side !== "BUY" && side !== "SELL")) return false;
  const id = String(u.orderId);
  const had = orders.get(id);
  if (had && had.qty >= qty) return false; // older / repeated message
  orders.set(id, {
    orderId: id,
    securityId: String(u.securityId),
    side,
    qty,
    price,
    time: had?.time ?? (u.timestamp || now),
    exchange: had?.exchange ?? exchangeOf(String(u.securityId)),
    productType: u.productType ?? had?.productType,
    // Nifty when the order first showed up (≈ when it happened — messages land within a second).
    nifty: had?.nifty ?? (niftyNow && niftyNow > 0 ? niftyNow : undefined),
  });
  return true;
}

class OrderLedgerService {
  private day = "";
  /** One entry per order (aggregate of its fills). */
  private orders = new Map<string, LedgerFill>();
  private bookAt = 0;
  private bookFailedAt = 0;
  private bookLoaded = false;
  private bookInflight: Promise<void> | null = null;
  private lastBookError: string | null = null;
  private localAt = 0;
  private links: SellLink[] = [];
  private rates: ChargeRate[] = DEFAULT_CHARGES;
  private wired = false;
  /** Today's saved orders read back from the database (once per day). */
  private restored = false;

  private rollDay(): void {
    const d = istToday();
    if (d === this.day) return;
    this.day = d;
    this.orders.clear();
    this.bookLoaded = false;
    this.bookAt = 0;
    this.restored = false;
  }

  /** Keep the order under its day (day tabs). Options only; never blocks the screen. */
  private persist(o: LedgerFill): void {
    const contract = contractFromScrip(o.securityId);
    if (!contract) return;
    saveOrderFill({ ...o, day: this.day, contract }).catch((e) =>
      log.warn(`save order ${o.orderId} failed: ${e?.message ?? e}`),
    );
  }

  /** After a restart: today's orders already saved, so the screen has them even if Dhan is slow. */
  private async restore(): Promise<void> {
    if (this.restored) return;
    this.restored = true;
    try {
      for (const d of await fillsForDay(this.day)) {
        const { day: _day, contract: _c, ...o } = d;
        const had = this.orders.get(o.orderId);
        if (!had || o.qty > had.qty) this.orders.set(o.orderId, o);
      }
    } catch (e: any) {
      log.warn(`restore today's orders failed: ${e?.message ?? e}`);
    }
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    tickBus.on("orderUpdate", (u: any) => {
      if (u?.brokerId !== PRIMARY) return;
      this.rollDay();
      if (applyOrderUpdate(this.orders, u, Date.now(), underlyingNow(String(u.securityId)))) this.persist(this.orders.get(String(u.orderId))!);
    });
  }

  /** Re-read links / engine trades on the next request (e.g. right after a sell). */
  invalidate(): void {
    this.localAt = 0;
  }

  /**
   * Overnight positions carried in (T201, Partha 2026-12-15): a made-up BUY at
   * the start of the day at Dhan's buy average, so selling it today counts like
   * Dhan counts it. Saved like any order, so a restart / later day rebuilds it.
   */
  private async loadCarry(day: string): Promise<void> {
    try {
      const positions = await getAdapter("live").getPositions();
      if (day !== this.day) return;
      for (const f of carryFills(positions, day)) {
        if (this.orders.has(f.orderId)) continue;
        this.orders.set(f.orderId, f);
        this.persist(f);
        log.info(`carried-in position ${f.securityId}: ${f.qty} @ ${f.price.toFixed(2)}`);
      }
    } catch (e: any) {
      log.warn(`positions read (carried-in) failed: ${e?.message ?? e}`);
    }
  }

  /** Read Dhan's trade book: fills missed by the live messages (e.g. before start). */
  private loadBook(): Promise<void> {
    if (this.bookInflight) return this.bookInflight;
    this.bookInflight = (async () => {
      const day = this.day;
      try {
        const book = await getAdapter("live").getTradeBook();
        // The adapter returns [] on a failed read; a real empty day only counts
        // as loaded when we know of no orders from live messages either.
        if (book.length === 0 && this.orders.size > 0) throw new Error("trade book read came back empty");
        const fills: LedgerFill[] = book
          .filter((t) => t.securityId && (t.transactionType === "BUY" || t.transactionType === "SELL"))
          .map((t) => ({
            orderId: String(t.orderId),
            securityId: String(t.securityId),
            side: t.transactionType as "BUY" | "SELL",
            qty: t.quantity,
            price: t.price,
            time: t.timestamp,
            exchange: t.exchange,
            productType: t.productType,
          }));
        if (day !== this.day) return;
        for (const o of ordersFromFills(fills)) {
          const had = this.orders.get(o.orderId);
          // Keep the bigger fill (the live message may already know more); the
          // book's time is the real exchange time.
          if (!had || o.qty >= had.qty) this.orders.set(o.orderId, { ...o, exchange: o.exchange ?? had?.exchange, nifty: had?.nifty });
          else had.time = Math.min(had.time, o.time);
          this.persist(this.orders.get(o.orderId)!);
        }
        await this.loadCarry(day);
        this.bookLoaded = true;
        this.bookAt = Date.now();
        this.lastBookError = null;
      } catch (e: any) {
        this.bookFailedAt = Date.now();
        this.lastBookError = e?.message ?? String(e);
        log.warn(`trade book read failed (next try in ${BOOK_BACKOFF_MS / 1000}s): ${this.lastBookError}`);
      }
    })().finally(() => { this.bookInflight = null; });
    return this.bookInflight;
  }

  private async loadLocal(): Promise<void> {
    const [saved, engine, rates] = await Promise.all([
      sellLinksForDay(this.day).catch(() => [] as SellLink[]),
      engineLinks(this.day),
      chargeRates(),
    ]);
    // Saved screen links win over engine links for the same sell.
    const seen = new Set(saved.map((l) => l.sellOrderId));
    this.links = [...saved, ...engine.filter((l) => !seen.has(l.sellOrderId))];
    this.rates = rates;
    this.localAt = Date.now();
  }

  async get(opts: { force?: boolean } = {}): Promise<LedgerSnapshot> {
    this.wire();
    this.rollDay();
    await this.restore();
    const now = Date.now();
    // Long back-off only when Dhan pushed back (429 / short read); anything else
    // (e.g. adapter not connected yet at startup) retries quickly.
    const pushedBack = /429|DH-904|short|empty/i.test(this.lastBookError ?? "");
    const backedOff = now - this.bookFailedAt < (pushedBack ? BOOK_BACKOFF_MS : 3000);
    const bookDue = !this.bookLoaded || now - this.bookAt > BOOK_REFRESH_MS;
    if (bookDue && !backedOff) {
      // First load must finish before we answer; safety re-reads run in the background.
      if (!this.bookLoaded) await this.loadBook();
      else void this.loadBook();
    }
    if (opts.force || now - this.localAt > LOCAL_MAX_AGE_MS) await this.loadLocal().catch(() => {});
    const ledger = buildLedger(Array.from(this.orders.values()), this.links, contractFromScrip, this.rates);
    return {
      ...ledger,
      day: this.day,
      updatedAt: now,
      // Only an error when we have nothing to show; otherwise the live messages carry on.
      error: !this.bookLoaded && this.orders.size === 0 && this.lastBookError ? this.lastBookError : undefined,
    };
  }

  /** Any day: today = live ledger; an earlier day = rebuilt from saved orders. */
  async getDay(day?: string): Promise<LedgerSnapshot> {
    const today = istToday();
    if (!day || day === today) return this.get();
    const [docs, saved, engine, rates] = await Promise.all([
      fillsForDay(day),
      sellLinksForDay(day).catch(() => [] as SellLink[]),
      engineLinks(day),
      chargeRates(),
    ]);
    const contracts = new Map(docs.map((d) => [d.securityId, d.contract]));
    const seen = new Set(saved.map((l) => l.sellOrderId));
    const links = [...saved, ...engine.filter((l) => !seen.has(l.sellOrderId))];
    const fills = docs.map(({ day: _d, contract: _c, ...o }) => o);
    const ledger = buildLedger(fills, links, (id) => contracts.get(id) ?? contractFromScrip(id), rates);
    return { ...ledger, day, updatedAt: Date.now() };
  }

  /** Tabs: today first, then earlier days that have saved orders. */
  async days(): Promise<string[]> {
    const today = istToday();
    const saved = await daysWithFills().catch(() => [] as string[]);
    return [today, ...saved.filter((d) => d !== today)];
  }
}

export const orderLedgerService = new OrderLedgerService();
