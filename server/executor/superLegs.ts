/**
 * Super Order leg safety (Partha 2026-12-16).
 *
 * Problem seen live: on exit the app sent "cancel super order" (ENTRY_LEG). Once
 * the entry has FILLED, Dhan refuses that ("Order Has Traded"), so the resting
 * SELL legs (target + stop) stayed PENDING after the position was sold. If either
 * had fired it would have sold contracts we no longer hold → a SHORT.
 *
 * Fix: cancel the exit legs ONE BY ONE (TARGET_LEG, STOP_LOSS_LEG) when the entry
 * has traded; whole order (ENTRY_LEG) only while the entry is still pending. Then
 * re-read Dhan's super order book and report any leg still live.
 *
 * Plus a guard (`sweepOrphanLegs`): any live exit leg on a contract whose position
 * is already flat (net ≤ 0) can only create a short → cancel it and shout.
 *
 * Lives in the executor (TEA): only the executor sends order actions.
 */
import type { BrokerAdapter, SuperOrderBookEntry, SuperOrderLeg } from "../broker/types";
import { createLogger } from "../broker/logger";

const log = createLogger("TEA", "SuperLegs");

/** Dhan statuses where an order can still execute. */
const LIVE = new Set(["PENDING", "TRIGGERED", "TRANSIT", "PART_TRADED", "OPEN"]);
export const isLive = (status: string) => LIVE.has(String(status).toUpperCase());

const EXIT_LEGS: SuperOrderLeg[] = ["TARGET_LEG", "STOP_LOSS_LEG"];

/** Exit legs of this order that can still execute. */
export function liveLegs(o: SuperOrderBookEntry | undefined): SuperOrderLeg[] {
  if (!o) return [];
  return o.legs.filter((l) => EXIT_LEGS.includes(l.leg) && isLive(l.status)).map((l) => l.leg);
}

export interface LegCancelResult {
  /** Legs still able to execute after the attempt (empty = safe). */
  stillLive: SuperOrderLeg[];
  /** Book could not be read — state unknown. */
  unknown?: string;
}

type Adapter = Pick<BrokerAdapter, "cancelSuperOrder" | "listSuperOrders">;

/**
 * Make sure no exit leg of `superOrderId` can fire. Safe to call any time:
 * legs already traded / cancelled are left alone.
 */
export async function cancelSuperLegs(adapter: Adapter, superOrderId: string, why: string): Promise<LegCancelResult> {
  if (typeof adapter.cancelSuperOrder !== "function" || typeof adapter.listSuperOrders !== "function") {
    return { stillLive: [], unknown: "adapter has no super order support" };
  }
  let book: SuperOrderBookEntry[];
  try {
    book = await adapter.listSuperOrders();
  } catch (e: any) {
    // Can't see the book → try both legs blind (harmless if already done).
    log.warn(`cancelSuperLegs ${superOrderId} (${why}): book read failed, cancelling blind: ${e?.message ?? e}`);
    for (const leg of EXIT_LEGS) await adapter.cancelSuperOrder(superOrderId, leg).catch(() => undefined);
    return { stillLive: [], unknown: e?.message ?? String(e) };
  }
  const o = book.find((x) => x.orderId === superOrderId);
  if (!o) return { stillLive: [] };

  if (isLive(o.status)) {
    // Entry not filled yet → cancelling the whole order takes the legs with it.
    await adapter.cancelSuperOrder(superOrderId, "ENTRY_LEG").catch((e: any) =>
      log.warn(`cancelSuperLegs ${superOrderId} ENTRY_LEG: ${e?.message ?? e}`));
  } else {
    for (const leg of liveLegs(o)) {
      try {
        await adapter.cancelSuperOrder(superOrderId, leg);
        log.info(`cancelSuperLegs ${superOrderId} ${leg} cancelled (${why})`);
      } catch (e: any) {
        log.warn(`cancelSuperLegs ${superOrderId} ${leg} cancel failed (${why}): ${e?.message ?? e}`);
      }
    }
  }

  // Verify against Dhan.
  try {
    const after = (await adapter.listSuperOrders()).find((x) => x.orderId === superOrderId);
    const stillLive = liveLegs(after);
    if (stillLive.length) log.error(`cancelSuperLegs ${superOrderId}: STILL LIVE after cancel: ${stillLive.join(", ")} (${why})`);
    return { stillLive };
  } catch (e: any) {
    return { stillLive: [], unknown: e?.message ?? String(e) };
  }
}

/** Net position per securityId (signed). */
export type NetBySecurity = Map<string, number>;

/**
 * Orphan legs: live exit legs on a contract whose position is flat or short.
 * Pure — the sweep below does the I/O.
 */
export function findOrphans(book: SuperOrderBookEntry[], net: NetBySecurity): SuperOrderBookEntry[] {
  return book.filter((o) => !isLive(o.status) && o.status.toUpperCase() === "TRADED"
    // Contract must be IN the positions list with net ≤ 0. A missing contract
    // (e.g. positions read failed → empty list) is never treated as flat.
    && liveLegs(o).length > 0 && net.has(o.securityId) && (net.get(o.securityId) ?? 0) <= 0);
}

/**
 * Guard: cancel orphan exit legs (position already flat). An order must look
 * orphaned in TWO sweeps in a row (`suspects` from the previous sweep) before
 * anything is cancelled — right after an entry fills, the order book can say
 * TRADED a moment before the position shows it, and we must never strip a live
 * trade's protection. Returns what it cancelled. Never places a buy or sell.
 *
 * Each order gets at most `MAX_CANCEL_TRIES` cancels. If Dhan still shows the leg
 * live after that, the guard logs ONE "giving up" line and leaves the order
 * alone (22 Dec 2026: Dhan kept a cancelled stop leg "live" and the guard sent
 * 141 cancels in 50 minutes, flooding the order alerts).
 */
export const MAX_CANCEL_TRIES = 3;

export async function sweepOrphanLegs(
  adapter: Adapter & Pick<BrokerAdapter, "getPositions">,
  suspects: Set<string> = new Set(),
  tries: Map<string, number> = new Map(),
): Promise<Array<{ orderId: string; securityId: string; legs: SuperOrderLeg[]; stillLive: SuperOrderLeg[] }>> {
  if (typeof adapter.listSuperOrders !== "function") return [];
  const [book, positions] = await Promise.all([adapter.listSuperOrders(), adapter.getPositions()]);
  const net: NetBySecurity = new Map();
  for (const p of positions) {
    if (!p.securityId) continue;
    net.set(String(p.securityId), (net.get(String(p.securityId)) ?? 0) + (Number(p.quantity) || 0));
  }
  const out: Array<{ orderId: string; securityId: string; legs: SuperOrderLeg[]; stillLive: SuperOrderLeg[] }> = [];
  const orphans = findOrphans(book, net);
  const seenNow = new Set(orphans.map((o) => o.orderId));
  for (const o of orphans) {
    if (!suspects.has(o.orderId)) {
      log.warn(`possible orphan super-order legs: order=${o.orderId} sec=${o.securityId} — re-checking next sweep`);
      continue;
    }
    const done = tries.get(o.orderId) ?? 0;
    if (done >= MAX_CANCEL_TRIES) {
      if (done === MAX_CANCEL_TRIES) {
        log.error(`ORPHAN legs still live after ${MAX_CANCEL_TRIES} cancels: order=${o.orderId} sec=${o.securityId} — giving up, cancel it in Dhan by hand`);
        tries.set(o.orderId, done + 1);
      }
      continue;
    }
    tries.set(o.orderId, done + 1);
    const legs = liveLegs(o);
    log.error(`ORPHAN super-order legs: order=${o.orderId} sec=${o.securityId} legs=${legs.join(",")} but position is flat — cancelling`);
    const r = await cancelSuperLegs(adapter, o.orderId, "orphan sweep");
    out.push({ orderId: o.orderId, securityId: o.securityId, legs, stillLive: r.stillLive });
  }
  suspects.clear();
  seenNow.forEach((id) => suspects.add(id));
  return out;
}

// ── Periodic guard ────────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;

/** Market hours IST, Mon–Fri (NSE F&O): 09:15–15:35. */
export function inMarketHours(now = Date.now()): boolean {
  const ist = new Date(now + 5.5 * 3600_000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 35;
}

/** Start the orphan-leg sweep (every `everyMs`, market hours only). */
export function startOrphanLegGuard(getLiveAdapter: () => (Adapter & Pick<BrokerAdapter, "getPositions">) | null, everyMs = 15_000): void {
  if (timer) return;
  let busy = false;
  const suspects = new Set<string>();
  const tries = new Map<string, number>();
  timer = setInterval(async () => {
    if (busy || !inMarketHours()) return;
    const a = getLiveAdapter();
    if (!a) return;
    busy = true;
    try {
      const hits = await sweepOrphanLegs(a, suspects, tries);
      for (const h of hits) {
        if (h.stillLive.length) log.error(`ORPHAN legs could NOT be cancelled: order=${h.orderId} legs=${h.stillLive.join(",")} — cancel in Dhan NOW`);
      }
    } catch (e: any) {
      log.warn(`orphan-leg sweep failed: ${e?.message ?? e}`);
    } finally {
      busy = false;
    }
  }, everyMs);
  timer.unref?.();
  log.info(`orphan super-order leg guard started (every ${everyMs / 1000}s, market hours)`);
}

export function stopOrphanLegGuard(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
