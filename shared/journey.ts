/**
 * 250-day journey (T201 step 3, Partha 2026-12-15) — PURE rules, shared by
 * server + screen. Nothing here is stored: the journey is re-worked every time
 * from its small config + the real (Dhan) trades, so it can never drift.
 *
 * Rules (the app's, server/portfolio/compounding.ts):
 *   - Day N's target = capital at the start of Day N × daily target %.
 *   - A day COMPLETES only when its profit (after charges) ≥ target AND no
 *     trade is open. Profit carries across dates until then.
 *   - On completion the target amount is banked: (100 − reserve)% to capital,
 *     reserve% to the reserve (which is never touched again).
 *   - Extra profit beyond the target fills the next days as GIFT days while it
 *     covers a whole target; what is left starts the next day's profit.
 *   - CLAWBACK: when the current day's result is a loss at least as big as its
 *     target (and nothing is open), the loss eats the banked capital shares of
 *     earlier days, newest first. A fully eaten day is undone (the journey
 *     rewinds to it); a part-eaten day reopens with what is left as its profit.
 *     Loss beyond everything banked stays as the current day's (negative) profit.
 *   - Target % / reserve % changes apply from the cycle DAY they were made on
 *     (`fromDay`) — the current day picks them up; every completed day keeps its
 *     own, even days completed earlier on the same date (Partha 2026-12-15).
 *   - From ₹100 crore of day capital the daily target is always 1% (Partha 2026-12-15).
 */

export const JOURNEY_DAYS = 250;

/** From ₹100 crore of day capital the daily target is always 1% (Partha 2026-12-15). */
export const BIG_CAPITAL = 100_00_00_000;
export const BIG_CAPITAL_PCT = 1;
/** Target % actually used for a day starting with `capital`. */
export function dayTargetPct(capital: number, pct: number): number {
  return capital >= BIG_CAPITAL ? BIG_CAPITAL_PCT : pct;
}

export interface JourneyRates {
  /** First date (YYYY-MM-DD) these rates apply from. */
  from: string;
  /** First cycle day (on `from`) they apply from — days done earlier that date keep
   *  the older rates. Missing = the whole date (older entries / Settings page). */
  fromDay?: number;
  /** ms time the change was made: trades closed BEFORE it keep the older rates, so a
   *  change never re-judges earlier trades (no surprise clawback / rewind). */
  at?: number;
  targetPct: number;
  reservePct: number;
}

export interface JourneyConfig {
  startDate: string;
  startCapital: number;
  rates: JourneyRates[];
  /** Money added to the account later (capital changes only through these). */
  fundAdds: Array<{ date: string; amount: number }>;
}

/** One finished trade (a fully closed order line). */
export interface JourneyClose {
  /** ms time the trade was bought / fully closed. */
  buyTime: number;
  closedAt: number;
  /** Profit after charges (₹). */
  net: number;
  /** Profit before charges (₹). */
  profit: number;
}

export type JourneyStatus = 'done' | 'gift' | 'current' | 'rewound' | 'future';

/**
 * Day icon (the old trade-plan ratings, Partha 2026-12-15):
 * one-date day by profit % of that day's capital — 👍 ≥ target, 💰 ≥10%, 🏆 ≥20%, 👑 ≥50%;
 * ⭐ = target reached but it took more than one date; 🎁 gift day; 🏁 Day 250 still ahead.
 */
export type JourneyRating = 'thumbs' | 'money' | 'trophy' | 'crown' | 'star' | 'gift' | 'finish';

export function dayRating(earned: number, capital: number, multiDay: boolean): JourneyRating {
  if (multiDay) return 'star';
  const pct = capital > 0 ? (earned / capital) * 100 : 0;
  if (pct >= 50) return 'crown';
  if (pct >= 20) return 'trophy';
  if (pct >= 10) return 'money';
  return 'thumbs';
}

export interface JourneyRow {
  day: number;
  date: string | null;
  /** Capital at the start of this day. */
  capital: number;
  targetPct: number;
  target: number;
  /** Profit booked for the day (done / gift = the target; current = so far). */
  profit: number | null;
  stillNeeded: number | null;
  /** Reserve after this day. */
  reserve: number;
  status: JourneyStatus;
  /** Icon for done / gift days and for Day 250 ahead. */
  rating?: JourneyRating;
  /** Done day: the whole profit that completed it (incl. what spilled into the gift days after it). */
  earned?: number;
}

interface Banked {
  day: number;
  date: string;
  capital: number;
  targetPct: number;
  target: number;
  /** Capital share still standing (shrinks on clawback). */
  share: number;
  reserve: number;
  gift: boolean;
  /** Whole profit that completed the day (incl. what spilled into gift days); 0 for gifts. */
  earned: number;
  /** Profit toward this day came in on an earlier date than the one it completed. */
  multiDay: boolean;
}

export interface JourneyState {
  /** Current day number (1..250). */
  day: number;
  /** Capital now (trading capital, after banked days). */
  capital: number;
  /** Capital at the start of the current day — the target is worked on this. */
  dayCapital: number;
  reserve: number;
  targetPct: number;
  reservePct: number;
  target: number;
  /** Profit already counted toward the current day (carry / gift leftovers / closed trades). */
  progress: number;
  banked: Banked[];
  /** Days that were completed once and then undone by a clawback. */
  rewound: Set<number>;
  /** Date of the first profit / loss counted toward the current day (null = none yet). */
  firstDate: string | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** IST calendar date of a ms time. */
export function istDate(ms: number): string {
  return new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/** Entries in time order: by date, then cycle day (whole-date first), then when made. */
export function sortRates(rates: JourneyRates[]): JourneyRates[] {
  return [...rates].sort((a, b) => a.from.localeCompare(b.from) || (a.fromDay ?? 0) - (b.fromDay ?? 0) || (a.at ?? 0) - (b.at ?? 0));
}

/**
 * Rates in force for cycle `day` on `date` at ms `time`: the latest entry that
 * started on an earlier date, or on this date at or before this day — and was
 * made at or before `time`. No `day` / `time` = what is in force now.
 */
export function ratesOn(cfg: JourneyConfig, date: string, day?: number, time?: number): { targetPct: number; reservePct: number } {
  const sorted = sortRates(cfg.rates);
  let pick = sorted[0] ?? { targetPct: 5, reservePct: 0, from: '' };
  for (const r of sorted) {
    if (time != null && r.at != null && time < r.at) continue;
    if (r.from < date || (r.from === date && (day == null || r.fromDay == null || day >= r.fromDay))) pick = r;
  }
  return { targetPct: pick.targetPct, reservePct: pick.reservePct };
}

function startDay(s: JourneyState, cfg: JourneyConfig, date: string, time?: number) {
  const { targetPct, reservePct } = ratesOn(cfg, date, s.day, time);
  s.dayCapital = s.capital;
  s.targetPct = dayTargetPct(s.capital, targetPct);
  s.reservePct = reservePct;
  s.target = r2((s.capital * s.targetPct) / 100);
}

function bank(s: JourneyState, date: string, gift: boolean, earned = 0) {
  const resShare = r2((s.target * s.reservePct) / 100);
  const capShare = r2(s.target - resShare);
  s.capital = r2(s.capital + capShare);
  s.reserve = r2(s.reserve + resShare);
  s.banked.push({
    day: s.day, date, capital: s.dayCapital, targetPct: s.targetPct, target: s.target,
    share: capShare, reserve: s.reserve, gift,
    earned: gift ? 0 : earned,
    multiDay: !gift && s.firstDate != null && s.firstDate !== date,
  });
  s.rewound.delete(s.day);
  s.day += 1;
}

/** Completion / clawback check at a moment when no trade is open. */
function settle(s: JourneyState, cfg: JourneyConfig, date: string, time?: number) {
  // Re-read the rates: a change made today applies to the current day.
  const { reservePct } = ratesOn(cfg, date, s.day, time);
  const targetPct = dayTargetPct(s.dayCapital, ratesOn(cfg, date, s.day, time).targetPct);
  if (targetPct !== s.targetPct || reservePct !== s.reservePct) {
    s.targetPct = targetPct;
    s.reservePct = reservePct;
    s.target = r2((s.dayCapital * targetPct) / 100);
  }
  if (s.target > 0 && s.progress >= s.target && s.day <= JOURNEY_DAYS) {
    let extra = r2(s.progress - s.target);
    bank(s, date, false, s.progress);
    startDay(s, cfg, date, time);
    while (s.target > 0 && extra >= s.target && s.day <= JOURNEY_DAYS) {
      extra = r2(extra - s.target);
      bank(s, date, true);
      startDay(s, cfg, date, time);
    }
    s.progress = extra;
    // leftover profit already counts toward the next day, from today
    s.firstDate = extra !== 0 ? date : null;
    return;
  }
  if (s.target > 0 && s.progress <= -s.target) clawback(s);
}

/**
 * Clawback (reserve rule — Partha 2026-12-15, Option 1): undoing a banked day
 * takes back BOTH its parts — the capital share AND the reserve share — so a day
 * undone and then redone can't put its reserve in twice. A loss eats each day's
 * whole target, newest first; capital + reserve + progress stays = real money.
 */
function clawback(s: JourneyState) {
  let loss = -s.progress;
  while (loss > 0 && s.banked.length) {
    const last = s.banked[s.banked.length - 1];
    const resShare = r2(last.target - last.share);
    s.capital = r2(s.capital - last.share);
    s.reserve = r2(s.reserve - resShare);
    s.banked.pop();
    s.rewound.add(last.day);
    s.day = last.day;
    s.dayCapital = last.capital;
    s.targetPct = last.targetPct;
    s.target = last.target;
    if (loss >= last.target) {
      loss = r2(loss - last.target);
      s.progress = 0;
    } else {
      // Part-eaten: that day reopens; what is left of it counts as its profit.
      s.progress = r2(last.target - loss);
      return;
    }
  }
  s.progress = loss > 0 ? -loss : 0;
}

/**
 * Replay the journey from its start through every finished trade.
 * Trades before the start date are ignored.
 */
export function replayJourney(cfg: JourneyConfig, closes: JourneyClose[]): JourneyState {
  const s: JourneyState = {
    day: 1, capital: cfg.startCapital, dayCapital: cfg.startCapital, reserve: 0,
    targetPct: 0, reservePct: 0, target: 0, progress: 0, banked: [], rewound: new Set(),
    firstDate: null,
  };
  startDay(s, cfg, cfg.startDate, 0);   // the start: only rates in force before any change
  const funds = [...cfg.fundAdds].sort((a, b) => a.date.localeCompare(b.date));
  let fi = 0;
  const addFunds = (date: string, time: number) => {
    while (fi < funds.length && funds[fi].date <= date) {
      s.capital = r2(s.capital + funds[fi].amount);
      s.dayCapital = r2(s.dayCapital + funds[fi].amount);
      s.targetPct = dayTargetPct(s.dayCapital, ratesOn(cfg, date, s.day, time).targetPct);
      s.target = r2((s.dayCapital * s.targetPct) / 100);
      fi += 1;
    }
  };
  const list = closes
    .filter((c) => istDate(c.buyTime) >= cfg.startDate)
    .sort((a, b) => a.closedAt - b.closedAt);
  list.forEach((c, i) => {
    const date = istDate(c.closedAt);
    addFunds(date, c.closedAt);
    s.progress = r2(s.progress + c.net);
    if (s.firstDate == null) s.firstDate = date;
    // Anything still open at this moment? (bought before, closed after)
    const openNow = list.some((o, j) => j !== i && o.buyTime <= c.closedAt && o.closedAt > c.closedAt);
    if (!openNow) settle(s, cfg, date, c.closedAt);
  });
  return s;
}

export interface JourneyToday {
  state: JourneyState;
  /** Current-day profit incl. open trades (after / before charges). */
  net: number;
  gross: number;
  hasOpen: boolean;
  stillNeeded: number;
  status: 'in_progress' | 'reached_close_open' | 'complete';
  completedDays: number;
  daysRemaining: number;
}

/**
 * Today's view: the replayed state + live profit of trades still open.
 * `open.net` = their running profit after charges; `chargesToday` = charges on
 * today's trades (closed + open), used only for the before-charges figure.
 */
export function journeyToday(
  cfg: JourneyConfig,
  closes: JourneyClose[],
  today: string,
  open: { net: number; count: number },
  chargesToday = 0,
): JourneyToday {
  const state = replayJourney(cfg, closes);
  // Rates changed today apply to the current day even before a trade settles.
  const { reservePct } = ratesOn(cfg, today, state.day);
  const targetPct = dayTargetPct(state.dayCapital, ratesOn(cfg, today, state.day).targetPct);
  if (targetPct !== state.targetPct || reservePct !== state.reservePct) {
    state.targetPct = targetPct;
    state.reservePct = reservePct;
    state.target = r2((state.dayCapital * targetPct) / 100);
  }
  const net = r2(state.progress + open.net);
  const gross = r2(net + chargesToday);
  const hasOpen = open.count > 0;
  const completedDays = state.banked.length;
  return {
    state,
    net,
    gross,
    hasOpen,
    stillNeeded: r2(Math.max(0, state.target - net)),
    status: net >= state.target && state.target > 0 ? (hasOpen ? 'reached_close_open' : 'complete') : 'in_progress',
    completedDays,
    daysRemaining: JOURNEY_DAYS - completedDays,
  };
}

/** Reserve put aside by each completed day (date it completed, ₹) — what can be
 *  withdrawn for the needs & loans tracker (Partha 2026-12-16). Undone days are
 *  already gone from `banked`, so their reserve is not counted. */
export function reserveByDate(state: JourneyState): Array<{ date: string; amount: number }> {
  return state.banked.map((b) => ({ date: b.date, amount: r2(b.target - b.share) }));
}

/** Next trading dates after `from` (weekends + holidays skipped). */
export function nextTradingDates(from: string, count: number, holidays: Set<string>): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  while (out.length < count) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    const iso = d.toISOString().slice(0, 10);
    if (wd === 0 || wd === 6 || holidays.has(iso)) continue;
    out.push(iso);
  }
  return out;
}

/** The full 250-row grid: banked days, the current day, then planned future days. */
export function journeyGrid(t: JourneyToday, today: string, holidays: Set<string>): JourneyRow[] {
  const s = t.state;
  const rows: JourneyRow[] = s.banked.map((b) => ({
    day: b.day, date: b.date, capital: b.capital, targetPct: b.targetPct, target: b.target,
    profit: b.target, stillNeeded: 0, reserve: b.reserve, status: b.gift ? 'gift' : 'done',
    rating: b.gift ? 'gift' : dayRating(b.earned, b.capital, b.multiDay),
    ...(b.gift ? {} : { earned: b.earned }),
  }));
  if (s.day > JOURNEY_DAYS) return rows;
  rows.push({
    day: s.day, date: today, capital: s.dayCapital, targetPct: s.targetPct, target: s.target,
    profit: t.net, stillNeeded: t.stillNeeded, reserve: s.reserve, status: 'current',
  });
  const n = JOURNEY_DAYS - s.day;
  const dates = nextTradingDates(today, n, holidays);
  let cap = r2(s.dayCapital + (s.target * (100 - s.reservePct)) / 100);
  let res = r2(s.reserve + (s.target * s.reservePct) / 100);
  for (let i = 0; i < n; i++) {
    const day = s.day + 1 + i;
    // planned days use today's rate — except from ₹100 crore, always 1%
    // (below ₹100 crore the current day's % IS the set rate; once there it stays 1% as capital only grows)
    const pct = dayTargetPct(cap, s.targetPct);
    const target = r2((cap * pct) / 100);
    rows.push({
      day, date: dates[i], capital: cap, targetPct: pct, target,
      profit: null, stillNeeded: null, reserve: res,
      status: s.rewound.has(day) ? 'rewound' : 'future',
      ...(day === JOURNEY_DAYS ? { rating: 'finish' as const } : {}),
    });
    cap = r2(cap + (target * (100 - s.reservePct)) / 100);
    res = r2(res + (target * s.reservePct) / 100);
  }
  return rows;
}
