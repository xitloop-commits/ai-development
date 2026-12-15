/**
 * 250-day journey — left column of the new main screen (T201 step 3, Partha 2026-12-15).
 *
 * Default: the CURRENT day (Day N of 250 · date · capital · target · profit
 * today before / after charges · still needed · progress bar · status · days
 * remaining · reserve · ⚙ · expand). Expand = the full 250-day grid, opened at
 * the current day. Rules: shared/journey.ts (the app's — clawback, reserve,
 * gift days; a day completes only with the target reached and nothing open).
 * Today's profit = today's closed trades (from Dhan) + live profit of open ones.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { setJourneyDay } from '@/lib/journeyDay';
import { lineMoney, type LedgerLine } from '@shared/orderLedger';
import {
  journeyGrid, journeyToday, istDate, JOURNEY_DAYS,
  type JourneyClose, type JourneyConfig, type JourneyRow,
  type JourneyRating,
} from '@shared/journey';

/** ₹ amount; ₹1 crore and above → short form ₹1.23Cr (Partha 2026-12-15). */
export const rs = (n: number) => {
  const a = Math.abs(n), sign = n < 0 ? '−' : '';
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2).replace(/\.00$/, '')}Cr`;   // ₹2.00Cr → ₹2Cr
  return `${sign}₹${Math.round(a).toLocaleString('en-IN')}`;
};
const signedRs = (n: number) => `${n > 0 ? '+' : ''}${rs(n)}`;
const tone = (n: number) => (n > 0 ? 'text-bullish' : n < 0 ? 'text-bearish' : 'text-muted-foreground');
const dmy = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : '—');

/** Today's trades → finished trades + live open profit + charges (pure; tested). */
export function todayFromLines(lines: LedgerLine[], ltpOf: (l: LedgerLine) => number | null) {
  const closes: JourneyClose[] = [];
  let openNet = 0;
  let openCount = 0;
  let charges = 0;
  for (const l of lines) {
    if (l.status === 'CLOSED' && l.closedAt != null) {
      const m = lineMoney(l, null);
      closes.push({ buyTime: l.buyTime, closedAt: l.closedAt, net: m.net, profit: m.profit });
      charges += m.charges;
    } else if (l.status === 'OPEN') {
      const m = lineMoney(l, ltpOf(l));
      openNet += m.net;
      openCount += 1;
      charges += m.charges;
    }
  }
  return { closes, open: { net: openNet, count: openCount }, charges };
}

/** Hand the current day to the top bar (after render — never set another component's state while rendering). */
function publishDay(d: number, completed: number) {
  queueMicrotask(() => setJourneyDay(d, completed));
}

const STATUS_TEXT = {
  in_progress: 'In progress',
  reached_close_open: 'Target reached — close open trades',
  complete: 'Day complete ✓',
} as const;

export function JourneyPanel({ lines }: { lines: LedgerLine[] }) {
  // Re-read every minute: picks up the new date after midnight (app left open)
  // and anything saved while away. Everything is rebuilt from saved orders, so a
  // restart on any day shows the same table (Partha 2026-12-15).
  const q = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  useEffect(() => () => setJourneyDay(null), []);   // leaving the screen → top bar hides "Day N"
  // Earlier days only change when a day rolls over — refetch when trades close.
  const closedCount = lines.filter((l) => l.status === 'CLOSED').length;
  const lastClosed = useRef(closedCount);
  useEffect(() => {
    if (closedCount !== lastClosed.current) void q.refetch();
    lastClosed.current = closedCount;
  }, [closedCount, q]);

  const openKeys = useMemo(
    () => lines.filter((l) => l.status === 'OPEN').map((l) => `${l.exchange}:${l.securityId}`),
    [lines],
  );
  useTicksVersion(openKeys, 500);

  if (!q.data) {
    return <div data-testid="journey" className="p-3 text-[0.6875rem] text-muted-foreground">{q.isError ? 'Journey unavailable' : 'Loading journey…'}</div>;
  }
  // ("Auto exit at target" moved to the trade panel's settings strip, 2026-12-15.)
  const { config, closes: past, holidays, today } = q.data as {
    config: JourneyConfig; closes: JourneyClose[]; holidays: string[]; today: string;
  };
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const j = journeyToday(config, [...past, ...t.closes], today, t.open, t.charges);
  const s = j.state;
  publishDay(s.day, j.completedDays);
  const pct = s.target > 0 ? Math.max(-100, Math.min(100, (j.net / s.target) * 100)) : 0;
  /** Fill toward the target, 0–100 (a loss shows as an all-red bar). */
  const fill = Math.max(0, pct);

  return (
    <div data-testid="journey" className="h-full w-full flex flex-col text-[0.6875rem]">
      {/* ── current day ── */}
      <div className="shrink-0 px-3 py-2 flex flex-col gap-1.5 border-b border-border/50">
        {/* "Day N" moved to the top bar next to "days left" (Partha 2026-12-15) — published via setJourneyDay */}
        <div className="flex items-center gap-2">
        {/* ONE bar (Partha 2026-12-15): amount still needed above the bar at the right end;
            after-charges profit BELOW the bar at the fill's edge; target below at the
            right end; no 0 marker; a loss = all-red bar. Capital, reserve, before-charges on hover. */}
        <div
          data-progress={Math.round(pct)}
          data-status={j.status}
          title={[
            `Capital ${rs(s.dayCapital)} · target ${s.targetPct}%`,
            `Profit before charges ${signedRs(j.gross)} · after ${signedRs(j.net)}`,
            `Still needed ${rs(j.stillNeeded)}`,
            `Reserve ${rs(s.reserve)} (${s.reservePct}%)`,
            STATUS_TEXT[j.status],
          ].join('\n')}
          className="relative flex-1 min-w-0 pt-3.5 pb-3"
        >
          {/* still needed — above the bar, right end (Partha 2026-12-15) */}
          {fill < 100 && (
            <span data-mark-needed className="absolute top-0 right-0 text-[0.5625rem] font-semibold leading-none tabular-nums text-muted-foreground">
              {rs(j.stillNeeded)}
            </span>
          )}
          <div className="relative h-4 rounded bg-secondary/60 overflow-hidden">
            <div className={`absolute inset-y-0 left-0 ${j.net < 0 ? 'bg-bearish/70' : 'bg-bullish/70'}`} style={{ width: `${j.net < 0 ? 100 : fill}%` }} />
            {fill > 0 && fill < 100 && <div className="absolute inset-y-0 w-[2px] bg-foreground/80" style={{ left: `calc(${fill}% - 1px)` }} />}
          </div>
          {/* profit below the bar at the fill's edge; target at the right end (no 0 marker) */}
          <span
            data-mark-profit
            data-at={(j.net < 0 ? 0 : fill).toFixed(2)}
            className={`absolute bottom-0 -translate-x-1/2 whitespace-nowrap text-[0.625rem] font-semibold leading-none tabular-nums ${tone(j.net)}`}
            style={{ left: `clamp(1.75rem, ${j.net < 0 ? 0 : fill}%, calc(100% - 4.5rem))` }}
          >{signedRs(j.net)}</span>
          <span data-mark-target className="absolute bottom-0 right-0 text-[0.5625rem] leading-none font-semibold tabular-nums">{rs(s.target)}</span>
        </div>
        </div>
        {j.status !== 'in_progress' && (
          <div className="text-[0.625rem] font-semibold text-bullish">{STATUS_TEXT[j.status]}</div>
        )}
      </div>

      {/* ── full 250-day grid ── */}
      {/* the full 250-day table, always shown under the bar (Partha 2026-12-15) */}
      {(() => {
        const rows = journeyGrid(j, today, new Set(holidays));
        return <Grid rows={rows} sums={dateSummaries(rows, [...past, ...t.closes], today, t.open.net)} />;
      })()}
    </div>
  );
}

// money columns may shrink (minmax 0) so the table always fits its column — no sideways scroll (Partha 2026-12-15)
const M = 'minmax(0,1fr)';
const GRID_COLS = `1.75rem 3.75rem ${M} 2rem ${M} ${M} 2.5rem ${M} ${M} 3rem`;
/** Softer text for completed days + today (not as bright as plain white). */
const SOFT_TEXT = 'text-foreground/60 [&_.text-bullish]:text-bullish/60 [&_.text-bearish]:text-bearish/60';
/** Very light cell borders across the whole table (Partha 2026-12-15) — every column + row. */
const CELL_LINES = '[&>span]:border-r [&>span]:border-white/[0.06] [&>span:first-child]:border-l [&>span]:px-0.5 [&>span]:py-0.5 [&>span]:whitespace-nowrap [&>span]:overflow-hidden [&>span]:text-ellipsis';
/** Columns: a % after Target = that day's target %; a % after Profit = profit ÷ capital (Partha 2026-12-15). */
const GRID_HEAD: [string, string][] = [
  ['Day', ''], ['Date', ''], ['Capital', ''], ['%', "That day's target %"], ['Target', ''],
  ['Profit', ''], ['%', "Profit as a % of the day's capital — the whole profit that completed it, incl. what filled gift days"], ['Needed', ''], ['Reserve', ''], ['Status', ''],
];
const pctTxt = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

/** One date's total (Partha 2026-12-15): real profit that date after charges, % of the date's starting capital, reserve at its end. */
export interface DateSummary { date: string; profit: number; pct: number | null; reserve: number }

/**
 * Summary per completed date + today, keyed by the index of the date's LAST row
 * (the summary row goes right under it). Profit = trades closed that date (after
 * charges) + today's open trades at the live price; start capital = the date's
 * first row. Future days get none.
 */
export function dateSummaries(rows: JourneyRow[], closes: JourneyClose[], today: string, openNet: number): Map<number, DateSummary> {
  const byDate = new Map<string, number>();
  for (const c of closes) { const d = istDate(c.closedAt); byDate.set(d, (byDate.get(d) ?? 0) + c.net); }
  byDate.set(today, (byDate.get(today) ?? 0) + openNet);
  const out = new Map<number, DateSummary>();
  rows.forEach((r, i) => {
    if (!r.date || !['done', 'gift', 'current'].includes(r.status)) return;
    const next = rows[i + 1];
    if (next && next.date === r.date && ['done', 'gift', 'current'].includes(next.status)) return;   // not the date's last row
    let k = i;
    while (k > 0 && rows[k - 1].date === r.date) k -= 1;
    const startCap = rows[k].capital;
    const profit = Math.round((byDate.get(r.date) ?? 0) * 100) / 100;
    out.set(i, { date: r.date, profit, pct: startCap > 0 ? (profit / startCap) * 100 : null, reserve: r.reserve });
  });
  return out;
}

function Grid({ rows, sums }: { rows: JourneyRow[]; sums?: Map<number, DateSummary> }) {
  const box = useRef<HTMLDivElement>(null);
  const cur = useRef<HTMLDivElement>(null);
  // Open at today's row — scroll only the grid itself (never the page).
  useEffect(() => {
    const b = box.current, c = cur.current;
    if (b && c) b.scrollTop = Math.max(0, c.offsetTop - b.offsetTop - b.clientHeight / 2);
  }, []);
  return (
    <div data-testid="journey-grid" className="flex-1 min-h-0 flex flex-col">
      {/* header INSIDE the scroll area (sticky) — same width as the rows even when a scrollbar
          takes space, so every column lines up (Partha 2026-12-15) */}
      <div ref={box} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
      <div data-grid-head className={`sticky top-0 z-10 bg-background grid text-[0.5625rem] uppercase text-muted-foreground px-2 border-y border-white/[0.06] ${CELL_LINES}`} style={{ gridTemplateColumns: GRID_COLS }}>
        {GRID_HEAD.map(([h, tip], k) => <span key={k} data-col={h} title={tip || undefined} className="text-right first:text-left">{h}</span>)}
      </div>
        {rows.map((r, i) => (
          <Fragment key={r.day}>
          <div
            ref={r.status === 'current' ? cur : undefined}
            data-grid-row={r.day}
            data-row-status={r.status}
            // completed days, today and the date totals use softer text (Partha 2026-12-15)
            className={`grid px-2 text-[0.625rem] tabular-nums border-b border-white/[0.06] ${CELL_LINES} ${
              r.status === 'future' ? 'text-muted-foreground'
                : `${SOFT_TEXT} ${r.status === 'current' ? 'bg-yellow-400/25 font-semibold' : ''}`}`}
            style={{ gridTemplateColumns: GRID_COLS }}
          >
            <span>{r.day}</span>
            {/* a date shows once — repeats (several days done the same date) stay blank */}
            <span data-date className="text-right">{i > 0 && rows[i - 1].date === r.date ? '' : dmy(r.date)}</span>
            <span className="text-right">{rs(r.capital)}</span>
            <span data-target-pct className="text-right text-muted-foreground">{pctTxt(r.targetPct)}</span>
            <span className="text-right">{rs(r.target)}</span>
            <span className={`text-right ${r.status === 'gift' ? 'text-bullish' : r.profit != null ? tone(r.profit) : ''}`}>{r.profit == null ? '' : rs(r.profit)}</span>
            <span data-profit-pct className={`text-right ${r.profit != null ? tone(r.earned ?? r.profit) : ''}`}>
              {/* gift days: none — the whole profit's % shows on the day that earned it (Partha 2026-12-15) */}
              {r.status === 'gift' || r.profit == null || !(r.capital > 0) ? '' : `${((r.earned ?? r.profit) / r.capital * 100).toFixed(1)}%`}
            </span>
            <span className="text-right">{r.stillNeeded == null ? '' : rs(r.stillNeeded)}</span>
            <span className="text-right">{rs(r.reserve)}</span>
            <span className="text-right">
              {r.rating
                ? <span data-rating={r.rating} title={RATING[r.rating][1]}>{RATING[r.rating][0]}</span>
                : { done: 'done', gift: '🎁', current: 'today', rewound: 'rewound', future: '' }[r.status]}
            </span>
          </div>
          {sums?.get(i) && <SummaryRow s={sums.get(i)!} />}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/** Date total row: profit + % under the Profit / % columns, reserve under Reserve. */
function SummaryRow({ s }: { s: DateSummary }) {
  // every column drawn as a cell so the column + row borders show (Partha 2026-12-15)
  const cells: Array<[string | null, string]> = [
    [null, ''], [null, ''], [null, ''], [null, ''], [null, ''],
    ['data-sum-profit', rs(s.profit)],
    ['data-sum-pct', s.pct == null ? '' : `${s.pct.toFixed(1)}%`],
    [null, ''],
    ['data-sum-reserve', rs(s.reserve)],
    [null, ''],
  ];
  return (
    <div data-date-summary={s.date} title={`${dmy(s.date)} total`} data-tone={s.profit < 0 ? 'loss' : 'profit'}
      className={`grid px-2 text-[0.625rem] tabular-nums font-semibold text-white/60 border-y border-white/15 ${s.profit < 0 ? 'bg-red-950' : 'bg-green-950'}`}
      style={{ gridTemplateColumns: GRID_COLS }}>
      {cells.map(([attr, txt], k) => (
        <span key={k} {...(attr ? { [attr]: '' } : {})} data-sum-cell
          // borders only around the columns that show a value (Partha 2026-12-15)
          className={`text-right px-0.5 py-0.5 whitespace-nowrap overflow-hidden border-white/15 ${attr ? `border-r ${cells[k - 1]?.[0] ? '' : 'border-l'}` : ''}`}>{txt}</span>
      ))}
    </div>
  );
}

/** Old trade-plan day icons (Partha 2026-12-15): icon + hover meaning. */
const RATING: Record<JourneyRating, [string, string]> = {
  thumbs: ['👍', 'Target reached in one day'],
  money: ['💰', '10% or more in one day'],
  trophy: ['🏆', '20% or more in one day'],
  crown: ['👑', '50% or more in one day'],
  star: ['⭐', 'Target reached over more than one day'],
  gift: ['🎁', 'Gift day — filled by extra profit'],
  finish: ['🏁', 'Day 250 — the finish'],
};

export function RatesEditor({ targetPct, reservePct, onDone }: { targetPct: number; reservePct: number; onDone: () => void }) {
  const [t, setT] = useState(String(targetPct));
  const [r, setR] = useState(String(reservePct));
  const save = trpc.journey.setRates.useMutation();
  const submit = async () => {
    const tp = Number(t), rp = Number(r);
    if (!(tp >= 0.5 && tp <= 20) || !(rp >= 0 && rp <= 90)) { toast.error('Target 0.5–20%, reserve 0–90%'); return; }
    try {
      await save.mutateAsync({ targetPct: tp, reservePct: rp });
      toast.success('Saved — applies from today');
      onDone();
    } catch (e: any) {
      toast.error(`Save failed: ${e?.message ?? e}`);
    }
  };
  return (
    <div data-testid="journey-rates" className="flex items-center gap-2 rounded border border-border bg-secondary/30 px-2 py-1">
      <label className="flex items-center gap-1">Target <input data-testid="rates-target" type="number" step="0.5" value={t} onChange={(e) => setT(e.target.value)} className="w-12 rounded border border-border bg-background px-1" />%</label>
      <label className="flex items-center gap-1">Reserve <input data-testid="rates-reserve" type="number" step="5" value={r} onChange={(e) => setR(e.target.value)} className="w-12 rounded border border-border bg-background px-1" />%</label>
      <button data-testid="rates-save" className="ml-auto rounded bg-info-cyan/30 px-2 py-0.5 font-semibold" onClick={submit}>Save</button>
    </div>
  );
}

export default JourneyPanel;
