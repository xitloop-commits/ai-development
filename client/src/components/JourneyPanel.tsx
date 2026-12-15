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
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { lineMoney, type LedgerLine } from '@shared/orderLedger';
import {
  journeyGrid, journeyToday, JOURNEY_DAYS,
  type JourneyClose, type JourneyConfig, type JourneyRow,
} from '@shared/journey';

const rs = (n: number) => `${n < 0 ? '−' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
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

  const [gear, setGear] = useState(false);
  const autoExit = trpc.journey.setAutoExit.useMutation();

  if (!q.data) {
    return <div data-testid="journey" className="p-3 text-[0.6875rem] text-muted-foreground">{q.isError ? 'Journey unavailable' : 'Loading journey…'}</div>;
  }
  const { config, closes: past, holidays, today, autoExitAtTarget } = q.data as {
    config: JourneyConfig; closes: JourneyClose[]; holidays: string[]; today: string; autoExitAtTarget?: boolean;
  };
  const autoOn = autoExitAtTarget === true;
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const j = journeyToday(config, [...past, ...t.closes], today, t.open, t.charges);
  const s = j.state;
  const pct = s.target > 0 ? Math.max(-100, Math.min(100, (j.net / s.target) * 100)) : 0;
  /** Fill toward the target, 0–100 (a loss shows as an all-red bar). */
  const fill = Math.max(0, pct);

  return (
    <div data-testid="journey" className="h-full w-full flex flex-col text-[0.6875rem]">
      {/* ── current day ── */}
      <div className="shrink-0 px-3 py-2 flex flex-col gap-1.5 border-b border-border/50">
        <div className="flex items-baseline gap-2">
          <span data-day className="text-[0.875rem] font-bold">Day {s.day} <span className="text-muted-foreground font-normal">of {JOURNEY_DAYS}</span></span>
          <span className="text-muted-foreground">{dmy(today)}</span>
          <span data-remaining className="ml-auto text-muted-foreground">{j.daysRemaining} days left</span>
          {/* Auto exit at target — runs on the server; OFF by default (Partha 2026-12-15) */}
          <label
            title="When on: once today's profit (after charges) reaches the target, ALL open trades are sold at market — works even with this screen closed"
            className={`flex items-center gap-1 text-[0.625rem] ${autoOn ? 'text-bullish font-semibold' : 'text-muted-foreground'}`}
          >
            <input
              data-testid="journey-auto-exit"
              type="checkbox"
              checked={autoOn}
              disabled={autoExit.isPending}
              onChange={async (e) => {
                try {
                  await autoExit.mutateAsync({ on: e.target.checked });
                  toast.success(e.target.checked ? 'Auto exit at target: ON' : 'Auto exit at target: OFF');
                } catch (err: any) {
                  toast.error(`Could not change: ${err?.message ?? err}`);
                }
                void q.refetch();
              }}
            />
            Auto exit at target
          </label>
          <button data-testid="journey-gear" title="Daily target % and reserve %" className="text-muted-foreground hover:text-foreground" onClick={() => setGear((g) => !g)}>⚙</button>
        </div>
        {gear && <RatesEditor targetPct={s.targetPct} reservePct={s.reservePct} onDone={() => { setGear(false); void q.refetch(); }} />}
        {/* ONE bar (Partha 2026-12-15): 0 at the left end, target at the right end,
            after-charges profit above the fill's edge, "₹N to go" centred in the empty
            part; a loss = all-red bar. Capital, reserve, before-charges on hover. */}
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
          className="relative pt-3.5 pb-3"
        >
          {/* profit marker above the fill's edge (Partha 2026-12-15) */}
          <span
            data-mark-profit
            className={`absolute top-0 -translate-x-1/2 whitespace-nowrap text-[0.625rem] font-semibold leading-none tabular-nums ${tone(j.net)}`}
            style={{ left: `clamp(1.25rem, ${fill}%, calc(100% - 1.25rem))` }}
          >{signedRs(j.net)}</span>
          <div className="relative h-4 rounded bg-secondary/60 overflow-hidden">
            <div className={`absolute inset-y-0 left-0 ${j.net < 0 ? 'bg-bearish/70' : 'bg-bullish/70'}`} style={{ width: `${j.net < 0 ? 100 : fill}%` }} />
            {/* still needed — centred in the part not yet filled */}
            {j.net >= 0 && fill < 100 && (
              <span
                data-mark-needed
                className="absolute inset-y-0 flex items-center justify-center text-[0.5625rem] font-semibold tabular-nums text-muted-foreground"
                style={{ left: `${fill}%`, right: 0 }}
              >{rs(j.stillNeeded)} to go</span>
            )}
            {j.net < 0 && (
              <span data-mark-needed className="absolute inset-0 flex items-center justify-center text-[0.5625rem] font-semibold tabular-nums text-white">
                {rs(j.stillNeeded)} to go
              </span>
            )}
            {fill > 0 && fill < 100 && <div className="absolute inset-y-0 w-[2px] bg-foreground/80" style={{ left: `calc(${fill}% - 1px)` }} />}
          </div>
          {/* scale: 0 at the left end, target at the right end */}
          <span data-mark-zero className="absolute bottom-0 left-0 text-[0.5625rem] leading-none text-muted-foreground">0</span>
          <span data-mark-target className="absolute bottom-0 right-0 text-[0.5625rem] leading-none font-semibold tabular-nums">{rs(s.target)}</span>
        </div>
        {j.status !== 'in_progress' && (
          <div className="text-[0.625rem] font-semibold text-bullish">{STATUS_TEXT[j.status]}</div>
        )}
      </div>

      {/* ── full 250-day grid ── */}
      {/* the full 250-day table, always shown under the bar (Partha 2026-12-15) */}
      <Grid rows={journeyGrid(j, today, new Set(holidays))} />
    </div>
  );
}

const GRID_COLS = '2rem 4rem 1fr 1fr 1fr 1fr 1fr 3.5rem';

function Grid({ rows }: { rows: JourneyRow[] }) {
  const box = useRef<HTMLDivElement>(null);
  const cur = useRef<HTMLDivElement>(null);
  // Open at today's row — scroll only the grid itself (never the page).
  useEffect(() => {
    const b = box.current, c = cur.current;
    if (b && c) b.scrollTop = Math.max(0, c.offsetTop - b.offsetTop - b.clientHeight / 2);
  }, []);
  return (
    <div data-testid="journey-grid" className="flex-1 min-h-0 flex flex-col">
      <div className="grid text-[0.5625rem] uppercase text-muted-foreground px-2 py-1 border-b border-border/50" style={{ gridTemplateColumns: GRID_COLS }}>
        {['Day', 'Date', 'Capital', 'Target', 'Profit', 'Needed', 'Reserve', 'Status'].map((h) => <span key={h} className="text-right pr-1 first:text-left">{h}</span>)}
      </div>
      <div ref={box} className="flex-1 min-h-0 overflow-y-auto">
        {rows.map((r, i) => (
          <div
            key={r.day}
            ref={r.status === 'current' ? cur : undefined}
            data-grid-row={r.day}
            data-row-status={r.status}
            className={`grid px-2 py-0.5 text-[0.625rem] tabular-nums border-b border-border/20 ${
              r.status === 'current' ? 'bg-yellow-400/25 font-semibold' : r.status === 'future' ? 'text-muted-foreground' : ''}`}
            style={{ gridTemplateColumns: GRID_COLS }}
          >
            <span>{r.day}</span>
            {/* a date shows once — repeats (several days done the same date) stay blank */}
            <span data-date className="text-right pr-1">{i > 0 && rows[i - 1].date === r.date ? '' : dmy(r.date)}</span>
            <span className="text-right pr-1">{rs(r.capital)}</span>
            <span className="text-right pr-1">{rs(r.target)}</span>
            <span className={`text-right pr-1 ${r.status === 'gift' ? 'text-bullish' : r.profit != null ? tone(r.profit) : ''}`}>{r.profit == null ? '' : rs(r.profit)}</span>
            <span className="text-right pr-1">{r.stillNeeded == null ? '' : rs(r.stillNeeded)}</span>
            <span className="text-right pr-1">{rs(r.reserve)}</span>
            <span className="text-right">{{ done: 'done ✓', gift: 'gift 🎁', current: 'today', rewound: 'rewound', future: '' }[r.status]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function RatesEditor({ targetPct, reservePct, onDone }: { targetPct: number; reservePct: number; onDone: () => void }) {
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
