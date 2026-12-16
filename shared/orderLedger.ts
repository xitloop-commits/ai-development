/**
 * Order ledger — "My orders" screen (T200, agreed with Partha 2026-12-09).
 *
 * Dhan keeps ONE averaged position per contract. This ledger keeps every BUY
 * order as its own line instead, and decides which line each SELL closes:
 *   - a sell sent from the screen carries a saved link → it closes exactly
 *     the lines it was sent for;
 *   - any other sell (Dhan app / web, engine exits without a link) closes the
 *     OLDEST open line of that contract first (FIFO).
 * Pure + stateless: rebuilt from today's fills + saved links each time, so a
 * fill that lands before its link is saved is corrected on the next rebuild.
 *
 * Charges: each order pays its own (₹20 brokerage + taxes). A sell order's
 * charges are shared across the lines it closed, in proportion to quantity.
 */
import { unitsOf } from "./unitsPerQty";
import { DEFAULT_MCX_OPTION_CHARGES, estimateSingleLegCharges, isMcxName, type ChargeBreakdown, type ChargeRate } from "./chargesEngine";

/** MCX orders (Natural Gas) use the MCX option charges; everything else the given (NSE) rates. */
const ratesFor = (exchange: string | null | undefined, rates: ChargeRate[]): ChargeRate[] =>
  isMcxName(exchange) ? DEFAULT_MCX_OPTION_CHARGES : rates;

export interface LedgerFill {
  orderId: string;
  securityId: string;
  side: "BUY" | "SELL";
  qty: number;
  price: number;
  /** UTC ms of the fill. */
  time: number;
  exchange?: string;
  productType?: string;
  /** Nifty 50 index price when the order happened (T201 strike line); absent if unknown. */
  nifty?: number;
  /**
   * An overnight position carried IN from an earlier day (T201, Partha 2026-12-15):
   * a made-up BUY at the start of the day at Dhan's buy average, so today's sell of
   * it counts like Dhan counts it. Its buy charges were paid that earlier day → 0.
   */
  carried?: boolean;
}

export interface LedgerContract {
  /** e.g. "NIFTY 25000 CE · 09 Dec" */
  label: string;
  underlying: string;
  strike: number;
  optionType: "CE" | "PE";
  expiry: string;
  lotSize: number;
  /** Money units per quantity: 1 for NSE; MCX lot size for MCX (Natural Gas 1,250) — 2026-12-16. */
  unitsPerQty?: number;
}

export interface SellLink {
  sellOrderId: string;
  /** Lines (buy order ids) this sell was sent for, with the quantity for each. */
  lines: Array<{ lineId: string; qty: number }>;
}

export interface LedgerLine {
  /** = the buy order id. */
  id: string;
  securityId: string;
  exchange: string;
  productType: string;
  contract: LedgerContract;
  /** Quantity bought (units, not lots). */
  qty: number;
  buyPrice: number;
  buyTime: number;
  /** Units sold so far, the average price they sold at and when. */
  soldQty: number;
  sellPrice: number | null;
  closedAt: number | null;
  status: "OPEN" | "CLOSED";
  buyCharges: number;
  /** This line's share of the sell orders' charges. */
  sellCharges: number;
  chargesBreakdown: ChargeBreakdown[];
  /** Nifty 50 at the buy, and at the (last) sell — where the strike line marks entry / exit. */
  buyNifty: number | null;
  sellNifty: number | null;
  /** Bought on an earlier day and carried in overnight (see LedgerFill.carried). */
  carried?: boolean;
}

export interface Ledger {
  lines: LedgerLine[];
  /** Units sold that matched no open line (e.g. a sell bigger than what is open). */
  unmatchedSellQty: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function mergeBreakdown(into: ChargeBreakdown[], add: ChargeBreakdown[], share = 1): void {
  for (const b of add) {
    const amt = b.amount * share;
    const hit = into.find((x) => x.name === b.name);
    if (hit) hit.amount = round2(hit.amount + amt);
    else into.push({ name: b.name, amount: round2(amt) });
  }
}

/** Collapse fills into orders: one entry per order id at its average price. */
export function ordersFromFills(fills: LedgerFill[]): LedgerFill[] {
  const by = new Map<string, LedgerFill & { value: number }>();
  for (const f of fills) {
    if (!(f.qty > 0)) continue;
    const o = by.get(f.orderId);
    if (!o) by.set(f.orderId, { ...f, value: f.price * f.qty });
    else {
      o.qty += f.qty;
      o.value += f.price * f.qty;
      o.time = Math.min(o.time, f.time);
    }
  }
  return Array.from(by.values())
    .map(({ value, ...o }) => ({ ...o, price: value / o.qty }))
    .sort((a, b) => a.time - b.time || a.orderId.localeCompare(b.orderId));
}

export function buildLedger(
  fills: LedgerFill[],
  links: SellLink[],
  contractOf: (securityId: string) => LedgerContract | undefined,
  rates: ChargeRate[],
): Ledger {
  const linkBy = new Map(links.map((l) => [l.sellOrderId, l]));
  const lines: LedgerLine[] = [];
  const byId = new Map<string, LedgerLine>();
  let unmatchedSellQty = 0;

  for (const o of ordersFromFills(fills)) {
    const contract = contractOf(o.securityId);
    if (!contract) continue; // not an option we can name — not on this screen

    if (o.side === "BUY") {
      const c = o.carried ? { total: 0, breakdown: [] as ChargeBreakdown[] } : estimateSingleLegCharges(o.price, o.qty * unitsOf(contract), true, ratesFor(o.exchange, rates));
      const line: LedgerLine = {
        id: o.orderId,
        securityId: o.securityId,
        exchange: o.exchange ?? "NSE_FNO",
        productType: o.productType ?? "INTRADAY",
        contract,
        qty: o.qty,
        buyPrice: round2(o.price),
        buyTime: o.time,
        soldQty: 0,
        sellPrice: null,
        closedAt: null,
        status: "OPEN",
        buyCharges: c.total,
        sellCharges: 0,
        chargesBreakdown: c.breakdown.map((b) => ({ ...b })),
        buyNifty: o.nifty && o.nifty > 0 ? o.nifty : null,
        sellNifty: null,
        ...(o.carried ? { carried: true } : {}),
      };
      lines.push(line);
      byId.set(line.id, line);
      continue;
    }

    // SELL — linked lines first, then oldest open line of the same contract.
    let left = o.qty;
    const alloc: Array<[LedgerLine, number]> = [];
    const take = (line: LedgerLine, want: number) => {
      const room = line.qty - line.soldQty - (alloc.find(([l]) => l === line)?.[1] ?? 0);
      const q = Math.min(want, room, left);
      if (q <= 0) return;
      const hit = alloc.find(([l]) => l === line);
      if (hit) hit[1] += q;
      else alloc.push([line, q]);
      left -= q;
    };
    for (const t of linkBy.get(o.orderId)?.lines ?? []) {
      const line = byId.get(t.lineId);
      if (line && line.securityId === o.securityId) take(line, t.qty);
    }
    for (const line of lines) {
      if (left <= 0) break;
      if (line.securityId === o.securityId) take(line, Infinity);
    }
    unmatchedSellQty += left;

    const sold = o.qty - left;
    if (sold <= 0) continue;
    const sc = estimateSingleLegCharges(o.price, o.qty * unitsOf(contract), false, ratesFor(o.exchange, rates));
    for (const [line, q] of alloc) {
      const share = q / o.qty;
      const prevValue = (line.sellPrice ?? 0) * line.soldQty;
      line.soldQty += q;
      line.sellPrice = round2((prevValue + o.price * q) / line.soldQty);
      line.sellCharges = round2(line.sellCharges + sc.total * share);
      mergeBreakdown(line.chargesBreakdown, sc.breakdown, share);
      if (o.nifty && o.nifty > 0) line.sellNifty = o.nifty;
      if (line.soldQty >= line.qty) {
        line.status = "CLOSED";
        line.closedAt = o.time;
      }
    }
  }
  return { lines, unmatchedSellQty };
}

// ─── Money per line (live) ─────────────────────────────────────────

export interface LineMoney {
  /** Booked on sold units + running on open units, before charges. */
  profit: number;
  charges: number;
  net: number;
  /** Buy price × quantity bought. */
  invested: number;
  /** profit ÷ invested × 100 — BEFORE charges (Partha 2026-12-09, option 2). */
  profitPct: number;
  /** Points gained (+) / lost (−) per unit = profit ÷ qty, before charges (Partha 2026-12-10). */
  points: number;
}

export function lineMoney(line: LedgerLine, ltp: number | null | undefined): LineMoney {
  const u = unitsOf(line.contract); // MCX lots → units (Natural Gas ×1,250)
  const openQty = line.qty - line.soldQty;
  const booked = line.sellPrice != null ? (line.sellPrice - line.buyPrice) * line.soldQty * u : 0;
  const now = ltp && ltp > 0 ? ltp : line.buyPrice;
  const running = openQty > 0 ? (now - line.buyPrice) * openQty * u : 0;
  const profit = round2(booked + running);
  const charges = round2(line.buyCharges + line.sellCharges);
  const invested = round2(line.buyPrice * line.qty * u);
  const profitPct = invested > 0 ? round2((profit / invested) * 100) : 0;
  const points = line.qty > 0 ? round2(profit / (line.qty * u)) : 0;
  return { profit, charges, net: round2(profit - charges), invested, profitPct, points };
}

/**
 * Average buy price of what is still OPEN per contract (Partha 2026-12-09,
 * option A): weighted by each open line's remaining quantity — the break-even
 * of what you hold on that strike. Contracts with nothing open are absent.
 */
export function openAverages(lines: LedgerLine[]): Map<string, number> {
  const acc = new Map<string, { value: number; qty: number }>();
  for (const l of lines) {
    const q = l.qty - l.soldQty;
    if (l.status !== "OPEN" || q <= 0) continue;
    const a = acc.get(l.securityId) ?? { value: 0, qty: 0 };
    a.value += l.buyPrice * q;
    a.qty += q;
    acc.set(l.securityId, a);
  }
  const out = new Map<string, number>();
  acc.forEach((a, k) => out.set(k, round2(a.value / a.qty)));
  return out;
}

// ─── Tick rules ────────────────────────────────────────────────────

/**
 * Clicking a line ticks it (even in loss) plus every LATER open line on the
 * same side (CE / PE, any strike) whose net is not a loss.
 * `lines` must be in screen order (oldest first).
 */
export function clickSelect(
  lines: LedgerLine[],
  clickedId: string,
  netOf: (line: LedgerLine) => number,
): string[] {
  const i = lines.findIndex((l) => l.id === clickedId);
  if (i < 0 || lines[i].status !== "OPEN") return [];
  const side = lines[i].contract.optionType;
  const out = [clickedId];
  for (const l of lines.slice(i + 1)) {
    if (l.status === "OPEN" && l.contract.optionType === side && netOf(l) >= 0) out.push(l.id);
  }
  return out;
}

/** "Auto-tick winners": open lines with net > 0. */
export function winners(lines: LedgerLine[], netOf: (line: LedgerLine) => number): string[] {
  return lines.filter((l) => l.status === "OPEN" && netOf(l) > 0).map((l) => l.id);
}

/** Group lines to sell into one order per contract (decision 7). */
export function sellGroups(lines: LedgerLine[]): Array<{ securityId: string; qty: number; lines: Array<{ lineId: string; qty: number }> }> {
  const by = new Map<string, { securityId: string; qty: number; lines: Array<{ lineId: string; qty: number }> }>();
  for (const l of lines) {
    const q = l.qty - l.soldQty;
    if (l.status !== "OPEN" || q <= 0) continue;
    const g = by.get(l.securityId) ?? { securityId: l.securityId, qty: 0, lines: [] };
    g.qty += q;
    g.lines.push({ lineId: l.id, qty: q });
    by.set(l.securityId, g);
  }
  return Array.from(by.values());
}
