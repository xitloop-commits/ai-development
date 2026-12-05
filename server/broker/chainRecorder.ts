/**
 * ChainRecorder — keeps the NIFTY current-week chain streaming during market
 * hours so ChainMemory has 5 / 15-minute history before anyone opens the
 * NewDesk screen (T199).
 *
 *   tickBus "tick"        → chainMemory.onTick   (live OI per leg)
 *   every 60 s            → chainMemory.sample   (one snapshot / minute)
 *   tickBus "chainUpdate" → chainMemory.onChain  (IV at the open)
 *   every 5 min (session) → re-pick ATM ± 20 legs of the nearest expiry and
 *                           diff the feed subscription (ref-counted, so the
 *                           screen's own subscriptions are never disturbed)
 *
 * Outside NSE hours (or on an NSE holiday) it releases its legs. Read-only:
 * subscribes market data, never touches orders.
 */
import { tickBus, type ChainUpdate } from "./tickBus";
import { getActiveBroker } from "./brokerService";
import { chainMemory, SAMPLE_MS } from "./chainMemory";
import { isTodayHoliday } from "../holidays";
import { createLogger } from "./logger";
import {
  istToday,
  isNseSessionIST,
  ladderWindow,
  parityForward,
  pickExpiries,
} from "../../shared/chainLadder";
import type { SubscribeParams, TickData } from "./types";

const log = createLogger("BSA", "ChainRec");

const NIFTY_UNDERLYING = "13";
const NIFTY_SEGMENT = "IDX_I";
const REFRESH_MS = 5 * 60_000;

let held = new Map<string, SubscribeParams>();
let sampleTimer: NodeJS.Timeout | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
let onTick: ((t: TickData) => void) | null = null;
let onChain: ((c: ChainUpdate) => void) | null = null;

function inSession(now = new Date()): boolean {
  return isNseSessionIST(now) && !isTodayHoliday("NSE").isHoliday;
}

function setHeld(next: Map<string, SubscribeParams>): void {
  const broker = getActiveBroker();
  if (!broker) return;
  const add: SubscribeParams[] = [];
  const remove: SubscribeParams[] = [];
  next.forEach((p, id) => { if (!held.has(id)) add.push(p); });
  held.forEach((p, id) => { if (!next.has(id)) remove.push(p); });
  if (remove.length) broker.unsubscribeLTP(remove);
  // Ticks reach the bus from the adapter itself; the callback is a no-op.
  if (add.length) broker.subscribeLTP(add, () => {});
  held = next;
  if (add.length || remove.length) log.info(`legs +${add.length} -${remove.length} (holding ${held.size})`);
}

/** Re-pick the current-week ATM ± 20 legs (or release them off-session). */
export async function refreshChainLegs(now = new Date()): Promise<void> {
  if (!inSession(now)) {
    if (held.size) setHeld(new Map());
    return;
  }
  const broker = getActiveBroker();
  if (!broker) return;
  try {
    const expiry = pickExpiries(await broker.getExpiryList(NIFTY_UNDERLYING, NIFTY_SEGMENT), istToday(now), 1)[0];
    if (!expiry) return;
    const chain = await broker.getOptionChain(NIFTY_UNDERLYING, expiry, NIFTY_SEGMENT);
    const spot = tickBus.getLatestTick(NIFTY_SEGMENT, NIFTY_UNDERLYING)?.ltp || parityForward(chain.rows);
    const next = new Map<string, SubscribeParams>();
    for (const r of ladderWindow(chain.rows, spot).rows) {
      for (const id of [r.callSecurityId, r.putSecurityId]) {
        if (id) next.set(id, { securityId: id, exchange: "NSE_FNO", mode: "full" });
      }
    }
    if (next.size) setHeld(next);
  } catch (err: any) {
    log.warn(`refresh failed: ${err?.message ?? err}`);
  }
}

export function startChainRecorder(): void {
  if (sampleTimer) return;
  onTick = (t) => chainMemory.onTick(t);
  onChain = (c) => {
    if (c.underlying === NIFTY_UNDERLYING) chainMemory.onChain(c.data);
  };
  tickBus.on("tick", onTick);
  tickBus.on("chainUpdate", onChain);
  sampleTimer = setInterval(() => chainMemory.sample(), SAMPLE_MS);
  refreshTimer = setInterval(() => void refreshChainLegs(), REFRESH_MS);
  void refreshChainLegs();
}

export function stopChainRecorder(): void {
  if (sampleTimer) clearInterval(sampleTimer);
  if (refreshTimer) clearInterval(refreshTimer);
  sampleTimer = refreshTimer = null;
  if (onTick) tickBus.off("tick", onTick);
  if (onChain) tickBus.off("chainUpdate", onChain);
  onTick = onChain = null;
  setHeld(new Map());
}
