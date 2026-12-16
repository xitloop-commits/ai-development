/**
 * Loans-to-close tracker (Partha 2026-12-16, PROJECT_TODO item 28).
 *
 * Rules agreed:
 *  - Monthly bills (home costs, EMIs, interest) are paid from salary and are NOT
 *    tracked here (Partha: "we don't need to manage monthly needs").
 *  - The 250-day planner's RESERVE (the share of each completed day set aside —
 *    what Partha withdraws to the bank) is fed to ONE loan at a time: the loan
 *    Partha picks ("receiving"; default Bajaj — Partha 2026-12-16). Each day's
 *    reserve goes to the loan receiving on that date; switching keeps what earlier
 *    loans already got. A fully paid loan's extra spills to the next unpaid loan
 *    in list order.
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
  /** Display order (gold smallest first, then the others); also the spill order. */
  loans: Loan[];
  /** Which loan receives the reserve from which date (history kept, oldest first).
   *  Empty → the first loan in the list. */
  receiving?: Array<{ id: string; from: string }>;
}

/** Loan receiving the reserve on `date` (last pick made on or before it). */
export function receivingOn(cfg: NeedsConfig, date: string): string | null {
  let id: string | null = cfg.loans[0]?.id ?? null;
  for (const r of [...(cfg.receiving ?? [])].sort((a, b) => a.from.localeCompare(b.from))) {
    if (r.from <= date && cfg.loans.some((l) => l.id === r.id)) id = r.id;
  }
  return id;
}

/** Pick `id` as the receiving loan from `today` (a same-day pick replaces the earlier one). */
export function withReceiving(cfg: NeedsConfig, id: string, today: string): NeedsConfig["receiving"] {
  return [...(cfg.receiving ?? []).filter((r) => r.from !== today), { id, from: today }];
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
  /** Loan receiving the reserve now. */
  receivingId: string | null;
  /** All reserve since the start — money for closing loans. */
  pot: number;
  /** Total still needed to close every loan today. */
  totalClosing: number;
  loans: LoanProgress[];
}

/** Each day's reserve goes to the loan receiving that day; a full loan spills down the list. */
export function needsModel(cfg: NeedsConfig, incomes: NeedsIncome[], today: string): NeedsModel {
  const ins = incomes.filter((c) => c.date >= cfg.startDate && c.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const closing = new Map(cfg.loans.map((l) => [l.id, loanClosing(l, today)]));
  const got = new Map<string, number>(cfg.loans.map((l) => [l.id, 0]));
  const room = (id: string) => (closing.get(id) ?? 0) - (got.get(id) ?? 0);
  for (const c of ins) {
    let amt = c.amount;
    const first = receivingOn(cfg, c.date);
    const order = [first, ...cfg.loans.map((l) => l.id).filter((id) => id !== first)];
    for (const id of order) {
      if (!id || amt <= 0) continue;
      const put = Math.min(amt, Math.max(0, room(id)));
      got.set(id, (got.get(id) ?? 0) + put);
      amt -= put;
    }
  }
  const pot = Math.round(ins.reduce((a, c) => a + c.amount, 0));
  const loans = cfg.loans.map((l) => {
    const cl = closing.get(l.id) ?? 0;
    const covered = Math.round(got.get(l.id) ?? 0);
    return { ...l, interest: goldInterest(l, today), closing: cl, covered, done: covered >= cl };
  });
  return { receivingId: receivingOn(cfg, today), pot, totalClosing: loans.reduce((a, l) => a + l.closing, 0), loans };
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
