/**
 * Loans to close (Partha 2026-12-16, PROJECT_TODO item 28).
 * Sits under the 250-day planner (left column). The planner is NOT changed.
 *
 *  - Monthly bills are paid from salary and not shown here.
 *  - One bar per loan (gold, Bajaj, personal): the planner's reserve (what is
 *    withdrawn to the bank) fills them one at a time, in the stored order
 *    (gold loans first, smallest first); green when fully covered. No ▲▼ on
 *    screen (removed, Partha 2026-12-16) — order is changed in the database.
 *  - Master bar (Partha 2026-12-16): all reserve ÷ everything to close, loans
 *    closed so far — stays in view when the list is folded.
 *  - Click a bar for its details. Header collapses the section (remembered).
 * Only reads profit — never places or changes an order.
 */
import { useState } from 'react';
import { trpc } from '@/lib/trpc';
import type { LedgerLine } from '@shared/orderLedger';
import { emisLeft, needsModel, type LoanProgress, type NeedsConfig } from '@shared/needs';
import { journeyToday, reserveByDate, type JourneyClose, type JourneyConfig } from '@shared/journey';
import { todayFromLines } from './JourneyPanel';
import { getTickFromStore } from '@/hooks/useTickStream';

const OPEN_KEY = 't201.needs.open';
const GROUPS = [{ key: 'gold', label: 'Gold' }, { key: 'personal', label: 'Personal' }] as const;
const rs = (n: number) => `${n < 0 ? '−' : ''}₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`;
/** Short ₹ for big totals: ₹1.41Cr (crore), else the full amount. */
const rsShort = (n: number) => (Math.abs(n) >= 1e7 ? `₹${(n / 1e7).toFixed(2)}Cr` : rs(n));
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;

function Bar({ value, total, testId, onClick }: { value: number; total: number; testId: string; onClick?: () => void }) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;
  const full = total > 0 && value >= total;
  return (
    <button type="button" data-testid={testId} data-pct={Math.round(pct)} data-full={full || undefined}
      onClick={onClick} className="w-full text-left">
      <div className="h-2 w-full rounded-full bg-secondary/70 overflow-hidden">
        <div className={`h-full rounded-full ${full ? 'bg-bullish' : 'bg-info-cyan'}`} style={{ width: `${pct}%` }} />
      </div>
    </button>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-2"><span className="shrink-0">{k}</span><span className="text-right">{v}</span></div>;
}

function Detail({ l, today }: { l: LoanProgress; today: string }) {
  const left = emisLeft(l, today);
  return (
    <div data-testid={`loan-detail-${l.id}`} className="mt-1 rounded bg-secondary/40 p-1.5 space-y-0.5 tabular-nums text-[0.625rem]">
      {l.kind === 'gold' ? (
        <>
          <Row k="Loan" v={rs(l.principal)} />
          <Row k="Interest" v={l.interestPaidMonthly ? `paid monthly${l.ratePct ? ` · ${l.ratePct}%` : ''}`
            : l.ratePct && l.takenOn ? `${rs(l.interest)} so far · ${l.ratePct}% since ${dmy(l.takenOn)}` : 'rate / date not given'} />
        </>
      ) : l.interestOnly ? (
        <Row k="Interest" v={`only interest paid${l.ratePct ? ` · ${l.ratePct}%` : ''} — never falls`} />
      ) : (
        <>
          <Row k="EMI" v={l.emi ? `${rs(l.emi)}${l.ratePct ? ` · ${l.ratePct}%` : ''}` : '—'} />
          <Row k="EMIs left" v={left != null ? `about ${left}` : '—'} />
        </>
      )}
      <Row k="To close today" v={rs(l.closing)} />
      <Row k="Still needed" v={rs(l.closing - l.covered)} />
    </div>
  );
}

export function NeedsPanel({ lines }: { lines: LedgerLine[] }) {
  const q = trpc.needs.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  // same query as the planner (shared cache) → the same reserve the planner shows
  const jq = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  const [open, setOpenState] = useState<boolean>(() => {
    try { return window.localStorage.getItem(OPEN_KEY) !== '0'; } catch { return true; }
  });
  const setOpen = (v: boolean) => {
    try { window.localStorage.setItem(OPEN_KEY, v ? '1' : '0'); } catch { /* ignore */ }
    setOpenState(v);
  };
  const [detail, setDetail] = useState<string | null>(null);

  const data = q.data as { config: NeedsConfig | null; today: string } | undefined;
  const jd = jq.data as { config: JourneyConfig; closes: JourneyClose[]; today: string } | undefined;
  if (!data?.config || !jd) return null;   // not set up on this machine → nothing shown
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const j = journeyToday(jd.config, [...jd.closes, ...t.closes], jd.today, t.open, t.charges);
  const m = needsModel(data.config, reserveByDate(j.state), data.today);
  const share = m.totalClosing > 0 ? m.pot / m.totalClosing : 0;
  const pctDone = (share * 100).toFixed(share < 0.001 ? 2 : 1);

  return (
    <div data-testid="needs" className="shrink-0 border-t border-border/50 text-[0.6875rem]">
      <button type="button" data-testid="needs-toggle" onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between gap-2 px-3 py-1.5 text-[0.625rem] uppercase tracking-wider text-muted-foreground hover:text-foreground">
        <span>Loans to close</span>
        <span className="normal-case tracking-normal tabular-nums truncate">
          {pctDone}% · {rsShort(Math.max(0, m.totalClosing - m.pot))} to go {open ? '▾' : '▸'}
        </span>
      </button>
      {/* master progress: all loans together, ONE line like each loan (Partha 2026-12-16):
          label · bar · ₹ reserve / everything to close */}
      <div data-testid="loans-master" className="px-3 pb-1.5 flex items-center font-semibold"
        title={`Reserve ${rs(m.pot)} of ${rs(m.totalClosing)} to close · ${pctDone}%`}>
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="w-28 shrink-0 truncate">
            All loans <span className="font-normal text-muted-foreground">{m.loans.filter((l) => l.done).length}/{m.loans.length}</span>
          </span>
          <span data-paid className="w-[4.25rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem]">{rs(m.pot)}</span>
          <div className="flex-1 min-w-0"><Bar value={m.pot} total={m.totalClosing} testId="loans-master-bar" /></div>
          <span data-total className="w-[4.75rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] text-muted-foreground font-normal">{rsShort(m.totalClosing)}</span>
        </div>
      </div>
      {open && (
        <div className="px-3 pb-2 space-y-1 max-h-[40vh] overflow-y-auto">
          {/* grouped: gold loans, then personal loans — each with its own subtotal line (Partha 2026-12-16) */}
          {GROUPS.map((g) => {
            const list = m.loans.filter((l) => (l.kind === 'gold') === (g.key === 'gold'));
            if (!list.length) return null;
            const covered = list.reduce((a, l) => a + l.covered, 0);
            const closing = list.reduce((a, l) => a + l.closing, 0);
            return (
              <div key={g.key} data-testid={`group-${g.key}`} className="space-y-1">
                <div className="flex items-center gap-2 pt-1 text-[0.625rem] uppercase tracking-wider text-muted-foreground">
                  <span className="w-28 shrink-0 truncate">
                    {g.label} <span className="normal-case">{list.filter((l) => l.done).length}/{list.length}</span>
                  </span>
                  <span data-paid className="w-[4.25rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] normal-case tracking-normal">{rs(covered)}</span>
                  <div className="flex-1 min-w-0"><Bar value={covered} total={closing} testId={`group-bar-${g.key}`} /></div>
                  <span data-total className="w-[4.75rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] text-muted-foreground normal-case tracking-normal">{rsShort(closing)}</span>
                </div>
                {list.map((l, i) => (
                  <div key={l.id} data-testid={`loan-${l.id}`}>
                    {/* ONE line per loan (Partha 2026-12-16): label · ₹ paid · progress bar · ₹ to close */}
                    <div className="flex items-center gap-2">
                      <span className="w-28 shrink-0 truncate" title={l.name}>
                        <span className="text-muted-foreground">{i + 1}.</span> {l.name}
                      </span>
                      {/* paid in FRONT of the bar, total after it (Partha 2026-12-16) */}
                      <span data-paid className={`w-[4.25rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] ${l.done ? 'text-bullish' : ''}`}>{rs(l.covered)}</span>
                      <div className="flex-1 min-w-0">
                        <Bar value={l.covered} total={l.closing} testId={`loan-bar-${l.id}`} onClick={() => setDetail((d) => (d === l.id ? null : l.id))} />
                      </div>
                      <span data-total className="w-[4.75rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] text-muted-foreground">{rs(l.closing)}</span>
                    </div>
                    {detail === l.id && <Detail l={l} today={data.today} />}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default NeedsPanel;
