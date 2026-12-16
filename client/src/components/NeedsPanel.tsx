/**
 * Monthly needs + loan targets (Partha 2026-12-16, PROJECT_TODO item 28).
 * Sits under the 250-day planner (left column). The planner is NOT changed.
 *
 *  - Month bar: the month's need (expenses + EMIs) covered by SALARY first, then
 *    the planner's reserve (what is withdrawn to the bank); green when covered.
 *    Reserve not needed for the month goes to the jewel loans (Partha 2026-12-16).
 *  - One bar per jewel loan: leftover profit fills them one at a time, in the
 *    order set with ▲▼ (started smallest first); green when fully covered.
 *  - Click a bar for its details. Header collapses the section (remembered).
 * Only reads profit — never places or changes an order.
 */
import { useState } from 'react';
import { trpc } from '@/lib/trpc';
import type { LedgerLine } from '@shared/orderLedger';
import { emisLeft, needsModel, type NeedsConfig } from '@shared/needs';
import { journeyToday, reserveByDate, type JourneyClose, type JourneyConfig } from '@shared/journey';
import { todayFromLines } from './JourneyPanel';
import { getTickFromStore } from '@/hooks/useTickStream';

const OPEN_KEY = 't201.needs.open';
const rs = (n: number) => `${n < 0 ? '−' : ''}₹${Math.round(Math.abs(n)).toLocaleString('en-IN')}`;

function Bar({ value, total, testId, onClick, children }: {
  value: number; total: number; testId: string; onClick?: () => void; children?: React.ReactNode;
}) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (value / total) * 100)) : 0;
  const full = total > 0 && value >= total;
  return (
    <button type="button" data-testid={testId} data-pct={Math.round(pct)} data-full={full || undefined}
      onClick={onClick} className="w-full text-left">
      <div className="h-2 w-full rounded-full bg-secondary/70 overflow-hidden">
        <div className={`h-full rounded-full ${full ? 'bg-bullish' : 'bg-info-cyan'}`} style={{ width: `${pct}%` }} />
      </div>
      {children}
    </button>
  );
}

export function NeedsPanel({ lines }: { lines: LedgerLine[] }) {
  const q = trpc.needs.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  // same query as the planner (shared cache) → the same reserve the planner shows
  const jq = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  const move = trpc.needs.moveJewel.useMutation({ onSuccess: () => void q.refetch() });
  const [open, setOpenState] = useState<boolean>(() => {
    try { return window.localStorage.getItem(OPEN_KEY) !== '0'; } catch { return true; }
  });
  const setOpen = (v: boolean) => {
    try { window.localStorage.setItem(OPEN_KEY, v ? '1' : '0'); } catch { /* ignore */ }
    setOpenState(v);
  };
  const [detail, setDetail] = useState<string | null>(null);
  const toggle = (id: string) => setDetail((d) => (d === id ? null : id));

  const data = q.data as { config: NeedsConfig | null; today: string } | undefined;
  const jd = jq.data as { config: JourneyConfig; closes: JourneyClose[]; today: string } | undefined;
  if (!data?.config || !jd) return null;   // not set up on this machine → nothing shown
  const cfg = data.config;
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const j = journeyToday(jd.config, [...jd.closes, ...t.closes], jd.today, t.open, t.charges);
  const m = needsModel(cfg, reserveByDate(j.state), data.today);
  const short = Math.max(0, m.need - m.monthCovered);

  return (
    <div data-testid="needs" className="shrink-0 border-t border-border/50 text-[0.6875rem]">
      <button type="button" data-testid="needs-toggle" onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-3 py-1.5 text-[0.625rem] uppercase tracking-wider text-muted-foreground hover:text-foreground">
        <span>Needs &amp; loans</span><span>{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="px-3 pb-2 space-y-2 max-h-[40vh] overflow-y-auto">
          {/* ── this month's need ── */}
          <div data-testid="needs-month">
            <div className="flex justify-between gap-2 mb-0.5">
              <span className="font-semibold truncate min-w-0">Month need</span>
              <span className="tabular-nums whitespace-nowrap">
                <span className={m.monthCovered >= m.need ? 'text-bullish' : ''}>{rs(m.monthCovered)}</span>
                <span className="text-muted-foreground"> / {rs(m.need)}</span>
              </span>
            </div>
            <Bar value={m.monthCovered} total={m.need} testId="needs-month-bar" onClick={() => toggle('month')}>
              <div className="mt-0.5 text-[0.5625rem] text-muted-foreground">
                {short > 0 ? `${rs(short)} still needed` : 'Covered ✓'}
                {m.salary > 0 ? ` · salary ${rs(m.salary)}${m.gap > 0 ? ` + reserve ${rs(Math.min(m.gap, m.monthIn))}` : ''}` : ' · from reserve'}
              </div>
            </Bar>
            {detail === 'month' && (
              <div data-testid="needs-month-detail" className="mt-1 rounded bg-secondary/40 p-1.5 space-y-0.5 text-[0.625rem]">
                {cfg.items.map((i) => {
                  const left = emisLeft(i);
                  return (
                    <div key={i.id} className="flex justify-between gap-2 tabular-nums">
                      <span className="truncate min-w-0" title={i.name}>{i.name}</span>
                      <span className="whitespace-nowrap">
                        {rs(i.amount)}
                        <span className="text-muted-foreground">
                          {i.kind === 'emi' ? (i.interestOnly ? ' · interest only' : left != null ? ` · ${left} EMIs left` : '') : ''}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── jewel loans, in fill order ── */}
          <div className="flex justify-between text-[0.625rem] text-muted-foreground">
            <span>Jewel loans · from reserve {rs(m.pot)}</span>
          </div>
          {m.jewels.map((j, i) => (
            <div key={j.id} data-testid={`jewel-${j.id}`} className="flex gap-1.5 items-start">
              <div className="flex flex-col leading-none pt-0.5">
                <button type="button" data-testid={`jewel-up-${j.id}`} disabled={i === 0 || move.isPending}
                  onClick={() => move.mutate({ id: j.id, dir: -1 })}
                  className="text-[0.5625rem] text-muted-foreground hover:text-foreground disabled:opacity-30">▲</button>
                <button type="button" data-testid={`jewel-down-${j.id}`} disabled={i === m.jewels.length - 1 || move.isPending}
                  onClick={() => move.mutate({ id: j.id, dir: 1 })}
                  className="text-[0.5625rem] text-muted-foreground hover:text-foreground disabled:opacity-30">▼</button>
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex justify-between gap-2 mb-0.5">
                  <span className="truncate min-w-0" title={j.name}><span className="text-muted-foreground">{i + 1}.</span> {j.name}</span>
                  <span className="tabular-nums whitespace-nowrap">
                    <span className={j.done ? 'text-bullish' : ''}>{rs(j.covered)}</span>
                    <span className="text-muted-foreground"> / {rs(j.closing)}</span>
                  </span>
                </div>
                <Bar value={j.covered} total={j.closing} testId={`jewel-bar-${j.id}`} onClick={() => toggle(j.id)} />
                {detail === j.id && (
                  <div data-testid={`jewel-detail-${j.id}`} className="mt-1 rounded bg-secondary/40 p-1.5 space-y-0.5 tabular-nums text-[0.625rem]">
                    <div className="flex justify-between gap-2"><span className="shrink-0">Loan</span><span>{rs(j.principal)}</span></div>
                    <div className="flex justify-between gap-2">
                      <span className="shrink-0">Interest so far</span>
                      <span className="text-right">{j.interestPaidMonthly ? `paid monthly${j.ratePct ? ` · ${j.ratePct}%` : ''}` : j.ratePct && j.takenOn ? `${rs(j.interest)} · ${j.ratePct}% since ${j.takenOn.slice(8, 10)}/${j.takenOn.slice(5, 7)}/${j.takenOn.slice(2, 4)}` : 'rate / date not given'}</span>
                    </div>
                    <div className="flex justify-between gap-2"><span className="shrink-0">To close today</span><span>{rs(j.closing)}</span></div>
                    <div className="flex justify-between gap-2"><span className="shrink-0">Still needed</span><span>{rs(j.closing - j.covered)}</span></div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default NeedsPanel;
