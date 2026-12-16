/**
 * Monthly needs + loan targets tracker (Partha 2026-12-16, PROJECT_TODO item 28).
 *
 * Rules agreed:
 *  - The planner's RESERVE (the share of each completed day set aside, which is
 *    what Partha withdraws to the bank) pays the month's need first
 *    (expenses + EMIs). Was all profit; changed 2026-12-16 (option a).
 *  - What is left over goes to closing the jewel loans, one at a time, in the
 *    order Partha sets (started smallest first).
 *  - A jewel loan's closing amount = principal + simple interest from the date
 *    it was taken (grows daily). No rate / date yet → principal only.
 *
 * The amounts are personal: they live only in the local MongoDB, never in git.
 * Pure — the server supplies config + finished trades, the screen adds today.
 */

export interface NeedItem {
  id: string;
  name: string;
  /** expense = monthly spending; emi = a personal-loan instalment. */
  kind: "expense" | "emi";
  /** ₹ per month (the EMI for a loan). */
  amount: number;
  /** emi only: ₹ still owed, yearly rate %, interest-only (principal never falls). */
  outstanding?: number | null;
  ratePct?: number | null;
  interestOnly?: boolean;
}

export interface JewelLoan {
  id: string;
  name: string;
  principal: number;
  /** Simple interest % a year; null = not given yet. */
  ratePct?: number | null;
  /** YYYY-MM-DD taken; null = not given yet. */
  takenOn?: string | null;
  /** Interest is paid every month (listed as a monthly need) → it never builds
   *  up; closing = principal only. */
  interestPaidMonthly?: boolean;
}

export interface NeedsConfig {
  /** First day profit counts toward the tracker (YYYY-MM-DD). */
  startDate: string;
  /** Monthly salary (₹). It pays the month's need FIRST (Partha 2026-12-16:
   *  EMIs, interest and home costs all come out of salary); the reserve only
   *  covers what salary doesn't, then goes to the jewel loans. */
  salary?: number | null;
  items: NeedItem[];
  /** In fill order: the pot fills [0] first. */
  jewels: JewelLoan[];
}

/** Money in for the tracker: reserve put aside on a date (YYYY-MM-DD). */
export interface NeedsIncome { date: string; amount: number }

const DAY = 86_400_000;
/** IST calendar date of a ms time. */
export const istDate = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);

export const monthlyNeed = (c: NeedsConfig) => c.items.reduce((a, i) => a + (i.amount || 0), 0);

/** Interest so far (simple, whole days from the date taken up to `today`). */
export function jewelInterest(j: JewelLoan, today: string): number {
  if (j.interestPaidMonthly || !j.ratePct || !j.takenOn) return 0;
  const days = Math.max(0, Math.round((Date.parse(today) - Date.parse(j.takenOn)) / DAY));
  return Math.round((j.principal * j.ratePct / 100) * days / 365);
}
export const jewelClosing = (j: JewelLoan, today: string) => j.principal + jewelInterest(j, today);

/** EMIs left on a reducing loan (null = interest only / not enough data). */
export function emisLeft(i: NeedItem): number | null {
  if (i.kind !== "emi" || i.interestOnly || !i.outstanding || !i.ratePct || !(i.amount > 0)) return null;
  const r = i.ratePct / 1200;
  const x = 1 - (r * i.outstanding) / i.amount;
  if (x <= 0) return null;   // EMI doesn't even cover the interest
  return Math.ceil(-Math.log(x) / Math.log(1 + r));
}

export interface JewelProgress extends JewelLoan { interest: number; closing: number; covered: number; done: boolean }
export interface NeedsModel {
  /** YYYY-MM of today. */
  month: string;
  need: number;
  /** Reserve put aside this month. */
  monthIn: number;
  /** Salary per month (0 = none). */
  salary: number;
  /** Part of the need the reserve must cover after salary (0 when salary covers it). */
  gap: number;
  /** Part of the need covered this month by salary + reserve (0 … need). */
  monthCovered: number;
  /** Leftover reserve for the jewel loans (earlier months + this month's extra). */
  pot: number;
  jewels: JewelProgress[];
}

/**
 * Salary pays the month's need first; the reserve covers the rest (`gap`).
 * Reserve per month from `startDate` → pot. A finished month adds (reserve − gap)
 * to the pot; a short month takes its shortfall from the pot (never below 0).
 * The current month only ADDS (it isn't over yet, so its shortfall isn't charged).
 * The pot then fills the jewel loans in order.
 */
export function needsModel(cfg: NeedsConfig, incomes: NeedsIncome[], today: string): NeedsModel {
  const need = monthlyNeed(cfg);
  const salary = Math.max(0, cfg.salary ?? 0);
  const gap = Math.max(0, need - salary);
  const month = today.slice(0, 7);
  const byMonth = new Map<string, number>();
  for (const c of incomes) {
    const d = c.date;
    if (d < cfg.startDate || d > today) continue;
    byMonth.set(d.slice(0, 7), (byMonth.get(d.slice(0, 7)) ?? 0) + c.amount);
  }
  let pot = 0;
  for (const m of Array.from(byMonth.keys()).sort()) {
    if (m >= month) continue;
    pot = Math.max(0, pot + (byMonth.get(m) ?? 0) - gap);
  }
  const monthIn = Math.round(byMonth.get(month) ?? 0);
  pot = Math.round(pot + Math.max(0, monthIn - gap));
  let left = pot;
  const jewels = cfg.jewels.map((j) => {
    const interest = jewelInterest(j, today);
    const closing = j.principal + interest;
    const covered = Math.min(closing, left);
    left -= covered;
    return { ...j, interest, closing, covered, done: covered >= closing };
  });
  return { month, need, monthIn, salary, gap, monthCovered: Math.max(0, Math.min(need, salary + monthIn)), pot, jewels };
}

/** Move one jewel loan up (−1) or down (+1) in the fill order. */
export function moveJewel(jewels: JewelLoan[], id: string, dir: -1 | 1): JewelLoan[] {
  const i = jewels.findIndex((j) => j.id === id);
  const k = i + dir;
  if (i < 0 || k < 0 || k >= jewels.length) return jewels;
  const out = [...jewels];
  [out[i], out[k]] = [out[k], out[i]];
  return out;
}
