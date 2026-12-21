/**
 * Heavyweights lead test - silent recorder (Partha 2026-12-21).
 *
 * During NSE hours writes one line a second to data/heavy_lead/YYYY-MM-DD.jsonl:
 * Nifty, Nifty future, the 10 biggest stocks and the options around the money.
 * Read-only: no orders, nothing on screen. Scored later by scripts/heavy-lead-score.ts.
 * Only records while the app server is running.
 */
import { appendFile, mkdir } from "fs/promises";
import path from "path";
import { createLogger } from "../broker/logger";
import { tickBus } from "../broker/tickBus";
import { getActiveBroker } from "../broker/brokerService";
import type { TickData } from "../broker/types";
import { istToday, isNseSessionIST } from "../../shared/chainLadder";
import { HEAVYWEIGHTS } from "../../shared/heavyweights";
import { isTodayHoliday } from "../holidays";
import type { Snap } from "./score";

const log = createLogger("BSA", "HeavyLead");
export const HEAVY_LEAD_DIR = path.resolve("data/heavy_lead");
const STRIKE_STEP = 50;
/** Strikes watched each side of the money, so a strike stays priced after the money moves. */
const STRIKES_EACH_SIDE = 2;
/** Older than this = no fresh price. */
const STALE_MS = 15_000;
/** No tick for this long -> ask for the feed again (e.g. after a reconnect). */
const RESUBSCRIBE_MS = 60_000;

type Tick = Pick<TickData, "ltp" | "volume" | "bidPrice" | "askPrice" | "timestamp"> & { depth?: TickData["depth"] };
type GetTick = (exchange: string, securityId: string) => Tick | undefined;
export interface Legs { future: string | null; lot: number; options: Map<string, string> }

/** Build one snapshot from the latest ticks. Pure. */
export function buildSnap(now: number, get: GetTick, legs: Legs): Snap {
  const fresh = (ex: string, id: string | null) => {
    const k = id ? get(ex, id) : undefined;
    return k && k.ltp > 0 && now - k.timestamp <= STALE_MS ? k : null;
  };
  const n = fresh("IDX_I", "13")?.ltp ?? null;
  const o: Snap["o"] = {};
  legs.options.forEach((id, key) => {
    const k = fresh("NSE_FNO", id);
    if (k && k.bidPrice > 0 && k.askPrice > 0) o[key] = [k.bidPrice, k.askPrice];
  });
  return {
    t: now, n, f: fresh("NSE_FNO", legs.future)?.ltp ?? null,
    s: HEAVYWEIGHTS.map((h) => {
      const k = fresh("NSE_EQ", h.securityId);
      if (!k) return null;
      let bid = 0, ask = 0;
      for (const d of k.depth ?? []) { bid += d.bidQty; ask += d.askQty; }
      return [k.ltp, k.volume, bid, ask];
    }),
    o, k: n ? Math.round(n / STRIKE_STEP) * STRIKE_STEP : null, lot: legs.lot,
  };
}

class HeavyLeadRecorder {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private day = "";
  private legs: Legs = { future: null, lot: 0, options: new Map() };
  private expiry = "";
  /** Feed requests we made: key -> when last asked + how often (released at the close). */
  private asked = new Map<string, { exchange: string; securityId: string; at: number; count: number }>();
  private warnedAt = 0;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (!isNseSessionIST() || isTodayHoliday("NSE").isHoliday) { this.release(); return; }
      const today = istToday();
      if (this.day !== today) {
        this.release();
        await mkdir(HEAVY_LEAD_DIR, { recursive: true });
        this.day = today;
        log.important(`heavyweights lead test: recording ${today} (silent, no orders)`);
      }
      this.resolve(today);
      const now = Date.now();
      this.ensureFeed(now);
      const snap = buildSnap(now, (ex, id) => tickBus.getLatestTick(ex, id), this.legs);
      if (snap.n == null) return; // nothing useful without Nifty
      await appendFile(path.join(HEAVY_LEAD_DIR, `${today}.jsonl`), JSON.stringify(snap) + "\n");
    } catch (e: any) {
      if (Date.now() - this.warnedAt > 60_000) {
        this.warnedAt = Date.now();
        log.warn(`heavyweights lead recorder: ${e?.message ?? e}`);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Find the future + the option legs near the money in the scrip master. */
  private resolve(today: string): void {
    const b = getActiveBroker();
    if (!b?.lookupSecurity || !b.getScripExpiryDates) return;
    if (!this.legs.future) {
      const expiry = b.getScripExpiryDates("NIFTY", "NSE", "FUTIDX").find((d) => d >= today);
      if (expiry) this.legs.future = b.lookupSecurity({ symbol: "NIFTY", exchange: "NSE", instrumentName: "FUTIDX", expiry })?.securityId ?? null;
    }
    if (!this.expiry) this.expiry = b.getScripExpiryDates("NIFTY", "NSE", "OPTIDX").find((d) => d >= today) ?? "";
    const spot = tickBus.getLatestTick("IDX_I", "13")?.ltp;
    if (!this.expiry || !spot) return;
    const atm = Math.round(spot / STRIKE_STEP) * STRIKE_STEP;
    for (let i = -STRIKES_EACH_SIDE; i <= STRIKES_EACH_SIDE; i++) {
      for (const optionType of ["CE", "PE"]) {
        const strike = atm + i * STRIKE_STEP, key = `${strike}${optionType}`;
        if (this.legs.options.has(key)) continue;
        const leg = b.lookupSecurity({ symbol: "NIFTY", exchange: "NSE", instrumentName: "OPTIDX", expiry: this.expiry, strike, optionType });
        if (!leg) continue;
        this.legs.options.set(key, leg.securityId);
        this.legs.lot = leg.lotSize;
      }
    }
  }

  private ensureFeed(now: number): void {
    const b = getActiveBroker();
    if (!b?.subscribeLTP) return;
    const want = [
      { exchange: "IDX_I", securityId: "13", mode: "ticker" },
      ...HEAVYWEIGHTS.map((h) => ({ exchange: "NSE_EQ", securityId: h.securityId, mode: "full" })),
      ...(this.legs.future ? [{ exchange: "NSE_FNO", securityId: this.legs.future, mode: "full" }] : []),
      ...Array.from(this.legs.options.values(), (securityId) => ({ exchange: "NSE_FNO", securityId, mode: "full" })),
    ].filter((w) => {
      const a = this.asked.get(`${w.exchange}:${w.securityId}`);
      if (!a) return true;
      const last = tickBus.getLatestTick(w.exchange, w.securityId)?.timestamp ?? 0;
      return now - Math.max(a.at, last) > RESUBSCRIBE_MS;
    });
    if (!want.length) return;
    b.subscribeLTP(want as any, (t) => tickBus.emitTick(t));
    for (const w of want) {
      const key = `${w.exchange}:${w.securityId}`;
      this.asked.set(key, { exchange: w.exchange, securityId: w.securityId, at: now, count: (this.asked.get(key)?.count ?? 0) + 1 });
    }
  }

  /** Market closed / new day: give back our feed requests and forget the legs. */
  private release(): void {
    if (this.asked.size) {
      const b = getActiveBroker();
      this.asked.forEach((a) => {
        for (let i = 0; i < a.count; i++) b?.unsubscribeLTP?.([{ exchange: a.exchange, securityId: a.securityId }] as any);
      });
      this.asked.clear();
    }
    this.legs = { future: null, lot: 0, options: new Map() };
    this.expiry = "";
    this.day = "";
  }
}

export const heavyLeadRecorder = new HeavyLeadRecorder();
