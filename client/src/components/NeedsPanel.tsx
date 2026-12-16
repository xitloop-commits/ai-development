/**
 * Loans to close (Partha 2026-12-16, PROJECT_TODO item 28).
 * Sits under the 250-day planner (left column). The planner is NOT changed.
 *
 *  - Monthly bills are paid from salary and not shown here.
 *  - One bar per loan (gold, Bajaj, personal). The reserve (what is withdrawn to
 *    the bank) goes to ONE loan at a time — the one marked ● (click ○ to switch;
 *    default Bajaj). Earlier money stays with the loans it went to. No ▲▼ on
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
  // pick the loan that receives the reserve (Partha 2026-12-16: one account at a time)
  const pick = trpc.needs.setReceiving.useMutation({ onSuccess: () => void q.refetch() });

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
      {/* master progress: all loans together, ONE line like each loan (Partha 2026-12-16):
          label · ₹ paid · bar · ₹ to close. No separate "Loans to close" heading (removed same
          day — it repeated this line); clicking the label folds / unfolds the list. */}
      <div data-testid="loans-master" className="px-3 pt-2 pb-1.5 flex items-center font-semibold"
        title={`Reserve ${rs(m.pot)} of ${rs(m.totalClosing)} to close · ${pctDone}%`}>
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <button type="button" data-testid="needs-toggle" onClick={() => setOpen(!open)}
            className="w-28 shrink-0 truncate text-left hover:text-info-cyan">
            All loans <span className="font-normal text-muted-foreground">{open ? '▾' : '▸'}</span>
          </button>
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
                    {g.label}
                  </span>
                  <span data-paid className="w-[4.25rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] normal-case tracking-normal">{rs(covered)}</span>
                  <div className="flex-1 min-w-0"><Bar value={covered} total={closing} testId={`group-bar-${g.key}`} /></div>
                  <span data-total className="w-[4.75rem] shrink-0 text-right tabular-nums whitespace-nowrap text-[0.625rem] text-muted-foreground normal-case tracking-normal">{rsShort(closing)}</span>
                </div>
                {list.map((l, i) => (
                  <div key={l.id} data-testid={`loan-${l.id}`} data-receiving={l.id === m.receivingId || undefined}
                    className={l.id === m.receivingId ? '-mx-1 px-1 rounded bg-info-cyan/10' : ''}>
                    {/* ONE line per loan (Partha 2026-12-16): label · ₹ paid · progress bar · ₹ to close */}
                    <div className="flex items-center gap-2">
                      <span className="w-28 shrink-0 truncate flex items-center gap-1" title={l.name}>
                        {/* ● = receiving the reserve now; click ○ to send new reserve here */}
                        <button type="button" data-testid={`receive-${l.id}`} disabled={pick.isPending || l.id === m.receivingId}
                          title={l.id === m.receivingId ? 'Receiving the reserve now' : 'Send new reserve to this loan'}
                          onClick={() => pick.mutate({ id: l.id })}
                          className={`shrink-0 text-[0.625rem] leading-none ${l.id === m.receivingId ? 'text-info-cyan' : 'text-muted-foreground/60 hover:text-info-cyan'}`}>
                          {l.id === m.receivingId ? '●' : '○'}
                        </button>
                        <span className="truncate"><span className="text-muted-foreground">{i + 1}.</span> {l.name}</span>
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
