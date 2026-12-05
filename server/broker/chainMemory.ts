/**
 * ChainMemory — short-term memory of the NIFTY option chain (T199, NewDesk).
 *
 * The live feed only says what an option's positions (OI) are NOW. The new
 * screen also shows "added in the last 5 / 15 minutes" and whether the fear
 * level (IV) is up or down since the open, so the server keeps:
 *   - one OI sample per option leg per minute, last 20 minutes (from ticks)
 *   - the first IV seen in today's session per leg (from chain fetches)
 *
 * In memory only: a restart starts the history over (the screen shows "—"
 * until 5 / 15 minutes have passed). Everything resets at the IST day change.
 */
import { istToday, isNseSessionIST } from "../../shared/chainLadder";
import type { OptionChainData, TickData } from "./types";

export const SAMPLE_MS = 60_000;
const KEEP_MS = 20 * 60_000;

export interface LegMemory {
  /** Positions ~5 / ~15 minutes ago (null until that much history exists). */
  oi5: number | null;
  oi15: number | null;
  /** Fear level (IV, %) at the first chain read of today's session. */
  ivOpen: number | null;
}

export class ChainMemory {
  private latestOi = new Map<string, number>();
  private history = new Map<string, Array<{ t: number; oi: number }>>();
  private ivOpen = new Map<string, number>();
  private day = "";

  private rollDay(now: Date): void {
    const d = istToday(now);
    if (d === this.day) return;
    this.day = d;
    this.latestOi.clear();
    this.history.clear();
    this.ivOpen.clear();
  }

  /** Feed every tick in; only NSE F&O legs with OI are kept. */
  onTick(tick: TickData, now = new Date(tick.timestamp || Date.now())): void {
    if (tick.exchange !== "NSE_FNO" || !(tick.oi > 0)) return;
    this.rollDay(now);
    this.latestOi.set(tick.securityId, tick.oi);
  }

  /** Take the once-a-minute OI snapshot of every leg seen so far. */
  sample(now = new Date()): void {
    this.rollDay(now);
    const t = now.getTime();
    this.latestOi.forEach((oi, id) => {
      const h = this.history.get(id) ?? [];
      h.push({ t, oi });
      while (h.length && h[0].t < t - KEEP_MS) h.shift();
      this.history.set(id, h);
    });
  }

  /** Remember each leg's first in-session IV of the day. */
  onChain(chain: OptionChainData, now = new Date()): void {
    if (!isNseSessionIST(now)) return; // pre-open IVs are stale
    this.rollDay(now);
    for (const r of chain.rows) {
      if (r.callSecurityId && r.callIV > 0 && !this.ivOpen.has(r.callSecurityId)) this.ivOpen.set(r.callSecurityId, r.callIV);
      if (r.putSecurityId && r.putIV > 0 && !this.ivOpen.has(r.putSecurityId)) this.ivOpen.set(r.putSecurityId, r.putIV);
    }
  }

  /** OI at the newest sample at least `minutes` old; null if history is shorter. */
  private oiAgo(id: string, minutes: number, nowMs: number): number | null {
    const h = this.history.get(id);
    if (!h) return null;
    const cutoff = nowMs - minutes * 60_000;
    for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= cutoff) return h[i].oi;
    return null;
  }

  lookup(ids: string[], now = new Date()): Record<string, LegMemory> {
    this.rollDay(now);
    const nowMs = now.getTime();
    const out: Record<string, LegMemory> = {};
    for (const id of ids) {
      out[id] = {
        oi5: this.oiAgo(id, 5, nowMs),
        oi15: this.oiAgo(id, 15, nowMs),
        ivOpen: this.ivOpen.get(id) ?? null,
      };
    }
    return out;
  }
}

/** Process-wide instance, fed by the chain recorder. */
export const chainMemory = new ChainMemory();
