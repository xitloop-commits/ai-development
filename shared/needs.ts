/**
 * Loans-to-close tracker (Partha 2026-12-16, PROJECT_TODO item 28).
 *
 * Rules agreed:
 *  - Monthly bills (home costs, EMIs, interest) are paid from salary and are NOT
 *    tracked here (Partha: "we don't need to manage monthly needs").
 *  - The 250-day planner's RESERVE (the share of each completed day set aside —
 *    what Partha withdraws to the bank) closes loans, one at a time, in the order
 *    Partha sets: gold loans first (smallest first), then the others.
 *  - Closing amount per loan:
 *      gold, interest yearly  → principal + simple interest since taken (grows daily)
 *      gold, interest monthly → principal (interest is paid as it comes)
 *      interest-only loan     → principal (never falls)
 *      reducing (EMI) loan    → what is still owed: the balance given on `asOf`,
 *                               lowered by each EMI paid since (shrinks monthly)
 *
 * The amounts are personal: they live only in the local MongoDB, never in git.
 * Pure — the server supplies config, the screen adds the planner's reserve.
 */

export interface Loan {
  id: string;
  name: string;
  /** gold = jewel loan; personal = bank / finance loan. */
  kind?: "gold" | "personal";
  /** gold / interest-only: the principal. EMI loan: balance owed on `asOf`. */
  principal: number;
  /** % a year; null = not given yet. */
  ratePct?: number | null;
  /** gold: YYYY-MM-DD taken (interest builds up from here); null = not given. */
  takenOn?: string | null;
  /** gold: interest paid every month → never builds up; closing = principal. */
  interestPaidMonthly?: boolean;
  /** Interest only: the principal never falls (e.g. Bajaj). */
  interestOnly?: boolean;
  /** EMI loan: monthly instalment + the date `principal` was the balance. */
  emi?: number | null;
  asOf?: string | null;
}

export interface NeedsConfig {
  /** First day reserve counts toward the tracker (YYYY-MM-DD). */
  startDate: string;
  /** In fill order: the reserve fills [0] first. */
  loans: Loan[];
}

/** Money in for the tracker: reserve put aside on a date (YYYY-MM-DD). */
export interface NeedsIncome { date: string; amount: number }

const DAY = 86_400_000;
/** IST calendar date of a ms time. */
export const istDate = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** Whole months from `from` to `to` (YYYY-MM-DD); a month counts once its day is reached. */
export function monthsBetween(from: string, to: string): number {
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
}

/** Gold loan interest built up so far (simple, whole days since taken). */
export function goldInterest(l: Loan, today: string): number {
  if (l.kind !== "gold" || l.interestPaidMonthly || !l.ratePct || !l.takenOn) return 0;
  const days = Math.max(0, Math.round((Date.parse(today) - Date.parse(l.takenOn)) / DAY));
  return Math.round((l.principal * l.ratePct / 100) * days / 365);
}

/** EMI loan balance after the EMIs paid since `asOf` (never below 0). */
export function emiBalance(l: Loan, today: string): number {
  if (l.interestOnly || !l.emi || !l.asOf) return l.principal;
  const r = (l.ratePct ?? 0) / 1200;
  let b = l.principal;
  for (let k = monthsBetween(l.asOf, today); k > 0 && b > 0; k--) b = b * (1 + r) - l.emi;
  return Math.max(0, Math.round(b));
}

/** What it takes to close the loan today. */
export function loanClosing(l: Loan, today: string): number {
  if (l.kind === "gold") return l.principal + goldInterest(l, today);
  return emiBalance(l, today);
}

/** EMIs left on a reducing loan from today (null = interest only / not enough data). */
export function emisLeft(l: Loan, today: string): number | null {
  if (l.interestOnly || !l.emi || !l.ratePct) return null;
  const owed = emiBalance(l, today);
  if (owed <= 0) return 0;
  const r = l.ratePct / 1200;
  const x = 1 - (r * owed) / l.emi;
  if (x <= 0) return null;   // EMI doesn't even cover the interest
  return Math.ceil(-Math.log(x) / Math.log(1 + r));
}

export interface LoanProgress extends Loan { interest: number; closing: number; covered: number; done: boolean }
export interface NeedsModel {
  /** All reserve since the start — money for closing loans. */
  pot: number;
  /** Total still needed to close every loan today. */
  totalClosing: number;
  loans: LoanProgress[];
}

/** The reserve fills the loans in order, one at a time. */
export function needsModel(cfg: NeedsConfig, incomes: NeedsIncome[], today: string): NeedsModel {
  const pot = Math.round(incomes
    .filter((c) => c.date >= cfg.startDate && c.date <= today)
    .reduce((a, c) => a + c.amount, 0));
  let left = pot;
  const loans = cfg.loans.map((l) => {
    const interest = goldInterest(l, today);
    const closing = loanClosing(l, today);
    const covered = Math.min(closing, left);
    left -= covered;
    return { ...l, interest, closing, covered, done: covered >= closing };
  });
  return { pot, totalClosing: loans.reduce((a, l) => a + l.closing, 0), loans };
}

/** Move one loan up (−1) or down (+1) in the fill order. */
export function moveLoan(loans: Loan[], id: string, dir: -1 | 1): Loan[] {
  const i = loans.findIndex((l) => l.id === id);
  const k = i + dir;
  if (i < 0 || k < 0 || k >= loans.length) return loans;
  const out = [...loans];
  [out[i], out[k]] = [out[k], out[i]];
  return out;
}
