/**
 * Auto exit at target (T201, Partha 2026-12-15) — runs on the SERVER so it works
 * with the browser closed. Switch is OFF by default (journey config).
 *
 * When ON: every second, today's journey profit after charges (closed trades +
 * open trades at live prices) is checked against the current day's target. Once
 * it reaches the target + ₹1,000 (SLIPPAGE_BUFFER_RS — market sells fill a little
 * below the live price; Partha 2026-12-18) while trades are open, ALL open lines on the main account
 * are sold at market through the trade engine's line exit (same path as "Exit all").
 * The day then completes and the next day's target applies; with the switch still
 * on it fires again at that target.
 */
import { createLogger } from "../broker/logger";
import { tickBus } from "../broker/tickBus";
import { getActiveBroker } from "../broker/brokerService";
import { istToday } from "../../shared/chainLadder";
import { lineMoney, type LedgerLine } from "../../shared/orderLedger";
import { journeyToday, type JourneyClose, type JourneyConfig } from "../../shared/journey";

const log = createLogger("TEA", "AutoExitAtTarget");
const TICK_MS = 1000;
/** After firing, wait this long before firing again (orders need time to fill). */
const COOLDOWN_MS = 20_000;
/** Fire only at target + this, so market-sell slippage still leaves the target booked (Partha 2026-12-18). */
export const SLIPPAGE_BUFFER_RS = 1000;

export interface AutoExitCheck {
  fire: boolean;
  net: number;
  target: number;
  /** Profit needed to fire = target + slippage buffer. */
  fireAt: number;
  openIds: string[];
  /** Why it didn't fire (for logs / tests). */
  reason?: "no_open" | "below_target" | "no_price";
}

/**
 * Pure decision. `ltpOf` returns the live price of an open line, or null when
 * unknown — any unknown price blocks firing (never decide on a guess).
 */
export function checkAutoExit(
  cfg: JourneyConfig,
  past: JourneyClose[],
  lines: LedgerLine[],
  ltpOf: (l: LedgerLine) => number | null,
  today: string,
  buffer: number = SLIPPAGE_BUFFER_RS,
): AutoExitCheck {
  const closes: JourneyClose[] = [];
  const open: LedgerLine[] = [];
  let openNet = 0;
  let charges = 0;
  for (const l of lines) {
    if (l.status === "CLOSED" && l.closedAt != null) {
      const m = lineMoney(l, null);
      closes.push({ buyTime: l.buyTime, closedAt: l.closedAt, net: m.net, profit: m.profit });
      charges += m.charges;
    } else if (l.status === "OPEN") open.push(l);
  }
  const base = { openIds: open.map((l) => l.id) };
  if (!open.length) {
    const j = journeyToday(cfg, [...past, ...closes], today, { net: 0, count: 0 }, charges);
    return { ...base, fire: false, net: j.net, target: j.state.target, fireAt: j.state.target + buffer, reason: "no_open" };
  }
  for (const l of open) {
    const ltp = ltpOf(l);
    if (!(ltp != null && ltp > 0)) {
      const j = journeyToday(cfg, [...past, ...closes], today, { net: 0, count: open.length }, charges);
      return { ...base, fire: false, net: j.net, target: j.state.target, fireAt: j.state.target + buffer, reason: "no_price" };
    }
    const m = lineMoney(l, ltp);
    openNet += m.net;
    charges += m.charges;
  }
  const j = journeyToday(cfg, [...past, ...closes], today, { net: openNet, count: open.length }, charges);
  const fireAt = j.state.target + buffer;
  const fire = j.state.target > 0 && j.net >= fireAt;
  return { ...base, fire, net: j.net, target: j.state.target, fireAt, reason: fire ? undefined : "below_target" };
}

export interface AutoExitDeps {
  isOn: () => Promise<boolean>;
  config: () => Promise<JourneyConfig>;
  pastCloses: (cfg: JourneyConfig, today: string) => Promise<JourneyClose[]>;
  ledger: () => Promise<{ lines: LedgerLine[]; error?: string | null }>;
  exit: (ids: string[]) => Promise<{ failed?: Array<{ error: string }> }>;
}

class AutoExitWatcher {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private firedAt = 0;
  private subscribed = new Set<string>();
  private past: { day: string; at: number; closes: JourneyClose[] } | null = null;

  start(deps: AutoExitDeps): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(deps), TICK_MS);
    log.info("auto-exit-at-target watcher started");
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Make sure every open line's price is streaming (browser may be closed). */
  private ensureFeed(lines: LedgerLine[]): void {
    const feed = getActiveBroker();
    if (!feed?.subscribeLTP) return;
    for (const l of lines) {
      const key = `${l.exchange}:${l.securityId}`;
      if (l.status !== "OPEN" || this.subscribed.has(key)) continue;
      this.subscribed.add(key);
      try {
        feed.subscribeLTP([{ exchange: l.exchange as any, securityId: l.securityId, mode: "full" }] as any, (t) => tickBus.emitTick(t));
      } catch (e: any) {
        log.warn(`subscribe ${key} failed: ${e?.message ?? e}`);
      }
    }
  }

  async tick(deps: AutoExitDeps): Promise<void> {
    if (this.busy || Date.now() - this.firedAt < COOLDOWN_MS) return;
    this.busy = true;
    try {
      if (!(await deps.isOn())) return;
      const ledger = await deps.ledger();
      if (ledger.error) return;
      if (!ledger.lines.some((l) => l.status === "OPEN")) return;
      this.ensureFeed(ledger.lines);
      const today = istToday();
      const cfg = await deps.config();
      if (!this.past || this.past.day !== today || Date.now() - this.past.at > 60_000) {
        this.past = { day: today, at: Date.now(), closes: await deps.pastCloses(cfg, today) };
      }
      const c = checkAutoExit(cfg, this.past.closes, ledger.lines, (l) => tickBus.getLatestTick(l.exchange, l.securityId)?.ltp ?? null, today);
      if (!c.fire) return;
      this.firedAt = Date.now();
      log.important(`[AUTO-EXIT-AT-TARGET] profit ₹${c.net} ≥ target ₹${c.target} + ₹${c.fireAt - c.target} buffer → exiting ${c.openIds.length} open line(s)`);
      const r = await deps.exit(c.openIds);
      if (r.failed?.length) log.warn(`[AUTO-EXIT-AT-TARGET] some exits failed: ${r.failed.map((f) => f.error).join("; ")}`);
    } catch (e: any) {
      log.warn(`auto-exit check failed: ${e?.message ?? e}`);
    } finally {
      this.busy = false;
    }
  }
}

export const autoExitWatcher = new AutoExitWatcher();
