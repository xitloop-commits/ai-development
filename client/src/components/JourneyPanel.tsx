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
  const q = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, staleTime: 60_000 });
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

  const [expanded, setExpanded] = useState(false);
  const [gear, setGear] = useState(false);

  if (!q.data) {
    return <div data-testid="journey" className="p-3 text-[0.6875rem] text-muted-foreground">{q.isError ? 'Journey unavailable' : 'Loading journey…'}</div>;
  }
  const { config, closes: past, holidays, today } = q.data as { config: JourneyConfig; closes: JourneyClose[]; holidays: string[]; today: string };
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const j = journeyToday(config, [...past, ...t.closes], today, t.open, t.charges);
  const s = j.state;
  const pct = s.target > 0 ? Math.max(-100, Math.min(100, (j.net / s.target) * 100)) : 0;

  return (
    <div data-testid="journey" className="h-full w-full flex flex-col text-[0.6875rem]">
      {/* ── current day ── */}
      <div className="shrink-0 px-3 py-2 flex flex-col gap-1.5 border-b border-border/50">
        <div className="flex items-baseline gap-2">
          <span data-day className="text-[0.875rem] font-bold">Day {s.day} <span className="text-muted-foreground font-normal">of {JOURNEY_DAYS}</span></span>
          <span className="text-muted-foreground">{dmy(today)}</span>
          <span data-remaining className="ml-auto text-muted-foreground">{j.daysRemaining} days left</span>
          <button data-testid="journey-gear" title="Daily target % and reserve %" className="text-muted-foreground hover:text-foreground" onClick={() => setGear((g) => !g)}>⚙</button>
          <button data-testid="journey-expand" title={expanded ? 'Show today only' : 'Show all 250 days'} className="text-muted-foreground hover:text-foreground" onClick={() => setExpanded((e) => !e)}>{expanded ? '▴' : '▾'}</button>
        </div>
        {gear && <RatesEditor targetPct={s.targetPct} reservePct={s.reservePct} onDone={() => { setGear(false); void q.refetch(); }} />}
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 tabular-nums">
          <span className="text-muted-foreground">Capital</span><span data-capital className="text-right">{rs(s.dayCapital)}</span>
          <span className="text-muted-foreground">Target ({s.targetPct}%)</span><span data-target className="text-right font-semibold">{rs(s.target)}</span>
          <span className="text-muted-foreground">Profit today</span>
          <span data-profit className="text-right" title="before charges / after charges">
            <span className={tone(j.gross)}>{signedRs(j.gross)}</span>
            <span className="text-muted-foreground"> / </span>
            <b className={tone(j.net)}>{signedRs(j.net)}</b>
          </span>
          <span className="text-muted-foreground">Still needed</span><span data-needed className="text-right">{rs(j.stillNeeded)}</span>
          <span className="text-muted-foreground">Reserve ({s.reservePct}%)</span><span data-reserve className="text-right">{rs(s.reserve)}</span>
        </div>
        {/* progress: green toward the target, red side for a loss */}
        <div data-progress={Math.round(pct)} className="relative h-2 rounded bg-secondary/60 overflow-hidden">
          {pct >= 0
            ? <div className="absolute inset-y-0 left-0 bg-bullish" style={{ width: `${pct}%` }} />
            : <div className="absolute inset-y-0 left-0 bg-bearish" style={{ width: `${-pct}%` }} />}
        </div>
        <div data-status={j.status} className={`text-[0.625rem] font-semibold ${j.status === 'in_progress' ? 'text-muted-foreground' : 'text-bullish'}`}>
          {STATUS_TEXT[j.status]}
        </div>
      </div>

      {/* ── full 250-day grid ── */}
      {expanded && <Grid rows={journeyGrid(j, today, new Set(holidays))} />}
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
        {rows.map((r) => (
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
            <span className="text-right pr-1">{dmy(r.date)}</span>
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
