/**
 * ChainMemory — short-term memory of the NIFTY option chain (T199, NewDesk).
 *
 * The live feed only says what an option's positions (OI) are NOW. The new
 * screen also shows "added in the last 5 / 15 minutes" and whether the fear
 * level (IV) is up or down since the open, so the server keeps:
 *   - one OI + price sample per option leg per minute, last 20 minutes
 *     (from ticks) — the price drives the "who is acting (last 5 min)" label
 *   - the first IV seen in today's session per leg (from chain fetches)
 *
 *   - "who is acting" (last 5 min) per leg, worked out at each minute
 *     sample, and since when it has stayed the same
 *
 * In memory only: a restart starts the history over (the screen shows "—"
 * until 5 / 15 minutes have passed). Everything resets at the IST day change.
 */
import { istToday, isNseSessionIST, whoIsActingNow, type Buildup } from "../../shared/chainLadder";
import type { OptionChainData, TickData } from "./types";

export const SAMPLE_MS = 60_000;
const KEEP_MS = 20 * 60_000;

export interface LegMemory {
  /** Positions ~5 / ~15 minutes ago (null until that much history exists). */
  oi5: number | null;
  oi15: number | null;
  /** Price ~5 minutes ago (null until that much history exists). */
  ltp5: number | null;
  /** Fear level (IV, %) at the first chain read of today's session. */
  ivOpen: number | null;
  /** Who is acting over the last 5 min, as of the latest minute sample. */
  acting: Buildup | null;
  /** ms since epoch when `acting` last changed to its current value. */
  actingSince: number | null;
}

export class ChainMemory {
  private latest = new Map<string, { oi: number; ltp: number }>();
  private history = new Map<string, Array<{ t: number; oi: number; ltp: number }>>();
  private ivOpen = new Map<string, number>();
  private acting = new Map<string, { label: Buildup | null; since: number }>();
  private day = "";

  private rollDay(now: Date): void {
    const d = istToday(now);
    if (d === this.day) return;
    this.day = d;
    this.latest.clear();
    this.history.clear();
    this.ivOpen.clear();
    this.acting.clear();
  }

  /** Feed every tick in; only NSE F&O legs with OI are kept. */
  onTick(tick: TickData, now = new Date(tick.timestamp || Date.now())): void {
    if (tick.exchange !== "NSE_FNO" || !(tick.oi > 0)) return;
    this.rollDay(now);
    const prev = this.latest.get(tick.securityId);
    this.latest.set(tick.securityId, { oi: tick.oi, ltp: tick.ltp > 0 ? tick.ltp : prev?.ltp ?? 0 });
  }

  /** Take the once-a-minute OI snapshot of every leg seen so far. */
  sample(now = new Date()): void {
    this.rollDay(now);
    const t = now.getTime();
    this.latest.forEach(({ oi, ltp }, id) => {
      const h = this.history.get(id) ?? [];
      h.push({ t, oi, ltp });
      while (h.length && h[0].t < t - KEEP_MS) h.shift();
      this.history.set(id, h);
      // Label as of this minute; the clock restarts only when it changes.
      const s5 = this.ago(id, 5, t);
      const label = whoIsActingNow(oi, s5?.oi, ltp, s5?.ltp);
      const cur = this.acting.get(id);
      if (!cur || cur.label !== label) this.acting.set(id, { label, since: t });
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

  /** Newest sample at least `minutes` old; null if history is shorter. */
  private ago(id: string, minutes: number, nowMs: number): { oi: number; ltp: number } | null {
    const h = this.history.get(id);
    if (!h) return null;
    const cutoff = nowMs - minutes * 60_000;
    for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= cutoff) return h[i];
    return null;
  }

  lookup(ids: string[], now = new Date()): Record<string, LegMemory> {
    this.rollDay(now);
    const nowMs = now.getTime();
    const out: Record<string, LegMemory> = {};
    for (const id of ids) {
      const s5 = this.ago(id, 5, nowMs);
      out[id] = {
        oi5: s5?.oi ?? null,
        oi15: this.ago(id, 15, nowMs)?.oi ?? null,
        ltp5: s5 && s5.ltp > 0 ? s5.ltp : null,
        ivOpen: this.ivOpen.get(id) ?? null,
        acting: this.acting.get(id)?.label ?? null,
        actingSince: this.acting.get(id)?.label ? this.acting.get(id)!.since : null,
      };
    }
    return out;
  }
}

/** Process-wide instance, fed by the chain recorder. */
export const chainMemory = new ChainMemory();
