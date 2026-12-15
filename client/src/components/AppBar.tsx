/**
 * AppBar — Sticky top bar for the single-screen command center.
 * Contains: left drawer toggle, brand, module heartbeats,
 * service indicators, discipline score, IST clock, right drawer toggle.
 *
 * Data: Broker status from tRPC broker.getStatus, discipline score from
 * tRPC discipline.getDashboard, module heartbeats from props (polling).
 */
import { useState, useMemo, useEffect, useRef, memo } from 'react';
import * as signalsStore from '@/stores/signalsStore';
import { Calendar,
  Menu, Target,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { holidayCue } from '@/lib/holidayCue';
import { StrikeDriftAlert } from './StrikeDriftAlert';
import { trpc } from '@/lib/trpc';
import { useCapital, useChannel } from '@/contexts/CapitalContext';
import { setDeskMode, useDeskMode } from '@/lib/replaySelection';
import { useMarketOpen } from '@/hooks/useMarketOpen';
import { useSeaStatus } from '@/stores/seaStatusStore';
import { useInstrumentColors } from '@/lib/useInstrumentColors';
import { formatINR } from '@/lib/formatINR';
import type { MarketHoliday } from '@/lib/types';
import {
  type Workspace,
  type Mode,
  channelOf,
  channelToWorkspace,
  channelToMode,
} from '@/lib/tradeTypes';
// The AI/My workspace tabs (ChannelTabs) were removed in T87 — one desk always;
// the app bar keeps only the My Paper/Live mode tabs (ChannelModeToggle).
import { toast } from 'sonner';
import { SHOW_AI } from '@/lib/features';
import { useJourneyDay, useJourneyDone } from '@/lib/journeyDay';
import { AppBarBalance } from './BalanceStrip';

/**
 * Pop out one chart window per Phase-1 instrument (NIFTY + BANK). A stable
 * window name per instrument means re-clicking reuses/refocuses the existing
 * window instead of spawning duplicates; the two open side-by-side so each can
 * be dragged to its own monitor. Triggered by a click (browsers block windows
 * opened without a user gesture).
 *
 * Chrome/Edge let the FIRST window.open per click through and silently block the
 * rest as pop-ups — so without the browser allowing pop-ups you'd get only the
 * first chart. We detect the blocked ones (window.open returns null) and toast a
 * one-time instruction, so it never fails silently.
 */
/** T173 — one instrument's own window (underlying · chain · CE/PE). Reopens at
 *  the screen box the window last saved (so it lands on its own monitor); a
 *  never-placed window opens top-left of the current screen. The window name is
 *  per instrument, so a second click focuses the existing one. */
function openInstrumentWindow(inst: string) {
  let box: { x: number; y: number; w: number; h: number } | null = null;
  try { box = JSON.parse(localStorage.getItem(`lubasWin:${inst}`) || "null"); } catch { box = null; }
  const w = box?.w ?? Math.round((window.screen.availWidth || 1600) * 0.95);
  const h = box?.h ?? Math.round((window.screen.availHeight || 900) * 0.95);
  const left = box?.x ?? 0;
  const top = box?.y ?? 0;
  const win = window.open(
    `${window.location.origin}/?view=instwin&inst=${encodeURIComponent(inst)}`,
    `lubas-instwin-${inst}`,
    `popup=yes,width=${w},height=${h},left=${left},top=${top}`,
  );
  if (!win) {
    toast.error('Pop-up blocked: allow pop-ups for this site (address-bar icon → “Always allow”), then click again.', { duration: 9000 });
  }
}

function openCharts() {
  // ONE window, 2×2 — one pane per instrument (Crude · Nifty50 / NatGas ·
  // BankNifty), each following its active side (2026-08-18, merges the old
  // per-exchange NSE/MCX windows).
  const w = Math.round((window.screen.availWidth || 1280) * 0.95);
  const h = Math.round((window.screen.availHeight || 800) * 0.95);
  const win = window.open(
    `${window.location.origin}/?view=multichart`,
    'lubas-multichart',
    `popup=yes,width=${w},height=${h},left=0,top=0`,
  );
  if (!win) {
    toast.error(
      'Pop-up blocked: the chart window didn’t open. Click the pop-up-blocked icon in the address bar → “Always allow pop-ups from this site”, then click CHARTS again.',
      { duration: 9000 },
    );
  }
}

// ── Right-side status cluster (API · FEED · AI · Discipline) ──
// All four indicators consolidated into a single component so AppBar
// doesn't carry per-indicator queries / derived state. See Indicators.tsx.
import { Indicators } from './Indicators';

// ── Holiday helpers ──────────────────────────────────────────

function getDaysUntil(dateStr: string): number {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + 'T00:00:00');
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}
function getDaysLabel(days: number): string {
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `In ${days} days`;
}
function formatDateShort(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

// "Once per launch" guard for the 7–19-day holiday alert. Module-level so it
// survives a component remount (incl. a StrictMode double-mount) within the same
// app session; a fresh app launch re-evaluates the module and re-arms it.
let holidayAlertShown = false;

// ── Market status (NSE / MCX) ────────────────────────────────
// Two open/closed lights: green = at least one of the exchange's instruments
// reports is_market_open (NSE = NIFTY/BANKNIFTY, MCX = CRUDE/NATURALGAS);
// grey = closed or status not yet loaded. NSE and MCX close independently.
function MarketStatusIndicator() {
  const { isOpen } = useMarketOpen();
  const nseOpen = isOpen('NIFTY 50') || isOpen('BANK NIFTY');
  const mcxOpen = isOpen('CRUDE OIL') || isOpen('NATURAL GAS');

  // SEA engine liveness — pushed over /ws/ticks (no polling). One dot per
  // engine, in the instrument's bright colour when live, grey when not.
  const sea = useSeaStatus();
  const { hexOf } = useInstrumentColors();
  const seaByInst = new Map(sea.instruments.map((i) => [i.instrument, i]));
  // Always show the engines we auto-start, plus any others that have pinged.
  const seaInsts = Array.from(new Set(['nifty50', 'banknifty', ...sea.instruments.map((i) => i.instrument)]));
  // What SEA is RUNNING — model + cohorts. The server broadcasts sea_control on
  // every change; usePushInvalidations invalidates this query on that push, so
  // the badge updates the instant SEA swaps (e.g. a replay model hot-swap). The
  // 10s poll is just a fallback if a push is ever missed.
  const cohortState = trpc.trading.seaCohortState.useQuery(undefined, { refetchInterval: 10_000 });
  const seaModels = (cohortState.data?.models ?? {}) as Record<string, string>;
  const distinctModels = Array.from(new Set(Object.values(seaModels)));
  const seaModelLabel = distinctModels.length === 0
    ? null
    : distinctModels.length === 1
      // Both instruments on the same version — show it once.
      ? distinctModels[0].slice(0, 8)
      : 'mixed';
  const enabledCohorts = (['scalp', 'trend', 'ma'] as const).filter((c) => (cohortState.data as any)?.[c]);
  const seaCohortLabel = enabledCohorts.length
    ? enabledCohorts.map((c) => (c === 'ma' ? 'MA' : c[0].toUpperCase() + c.slice(1))).join('/')
    : null;

  const light = (label: string, open: boolean, title: string) => (
    <span className="flex items-center gap-1" title={title}>
      <span className={`inline-block h-2 w-2 rounded-full ${open ? 'bg-bullish' : 'bg-muted-foreground/40'}`} />
      <span className="text-[0.5625rem] tracking-wider text-muted-foreground">{label}</span>
    </span>
  );

  return (
    <div className="flex items-center gap-2.5">
      {light('NSE', nseOpen, `NSE market ${nseOpen ? 'open' : 'closed'}`)}
      {light('MCX', mcxOpen, `MCX market ${mcxOpen ? 'open' : 'closed'}`)}
      {/* SEA — one coloured tick per signal engine (hidden with AI off) */}
      {SHOW_AI && <span className="flex items-center gap-1">
        <span className="text-[0.5625rem] tracking-wider text-muted-foreground">SEA</span>
        {seaInsts.map((inst) => {
          const st = seaByInst.get(inst);
          const alive = !!st?.alive;
          // T97 — say WHAT the engine is running, not just that it is. The
          // model version and enabled cohorts are the two things that change
          // what SEA emits, and both were previously invisible on screen.
          const modelV = cohortState.data?.models?.[inst];
          const on = ['scalp', 'trend', 'ma'].filter((c) => (cohortState.data as any)?.[c]);
          const title =
            `SEA ${inst}: ${alive ? 'running' : st ? `last ping ${st.ageSec}s ago` : 'not running'}` +
            `
model: ${modelV ?? 'LATEST'}` +
            `
cohorts: ${on.length ? on.join(', ') : 'none enabled'}`;
          return (
            <span
              key={inst}
              title={title}
              className={`inline-block h-2 w-2 rounded-full ${alive ? '' : 'bg-muted-foreground/40'}`}
              style={alive ? { backgroundColor: hexOf(inst) } : undefined}
            />
          );
        })}
        {/* Visible readout of what SEA is actually running. A dot only says the
            engine is alive; these say which model and which cohorts, which is
            what determines the signals you get. */}
        {seaModelLabel && (
          <span
            className="text-[0.5rem] tabular-nums text-muted-foreground/80"
            title="Model version SEA is scoring with · enabled cohorts"
          >
            {seaModelLabel}
          </span>
        )}
        {seaCohortLabel && (
          <span
            className="text-[0.5rem] uppercase tracking-wide text-info-cyan/80"
            title="Cohorts currently enabled"
          >
            {seaCohortLabel}
          </span>
        )}
      </span>}
    </div>
  );
}

function HolidayIndicator() {
  const [holidayTab, setHolidayTab] = useState<'ALL' | 'NSE' | 'MCX'>('ALL');
  const holidaysQuery = trpc.holidays.upcoming.useQuery(
    { exchange: 'ALL', daysAhead: 60 },
    { refetchInterval: 3600000, retry: 1 },
  );
  const holidaysDialogQuery = trpc.holidays.upcoming.useQuery(
    { exchange: holidayTab, daysAhead: 365 },
    { refetchInterval: 3600000, retry: 1 },
  );

  const allHolidays = holidaysQuery.data ?? [];
  const nextHoliday = allHolidays.find((h: MarketHoliday) => getDaysUntil(h.date) >= 0);
  const daysUntil = nextHoliday ? getDaysUntil(nextHoliday.date) : null;
  const cue = holidayCue(daysUntil);
  const ctaVisible = cue === 'bright' || cue === 'light';

  // Once-per-launch heads-up for the 7–19-day window (never fires when a CTA
  // shows). A bottom toast that auto-closes in 5s — deliberately NOT a modal,
  // so it never blocks the operator (changed from AlertDialog 2026-08-11).
  useEffect(() => {
    if (cue === 'alert' && nextHoliday && !holidayAlertShown) {
      holidayAlertShown = true;
      toast(`In ${getDaysUntil(nextHoliday.date)} days, ${nextHoliday.description} holiday is coming`, {
        duration: 10_000,
        position: 'bottom-center',  // this toast only; others stay bottom-right
        icon: <Calendar className="h-4 w-4" />,
        // Keep the message on ONE line — let the toast grow instead of wrapping.
        // Amber notice styling (same warning-amber family as the expiry badges).
        style: {
          whiteSpace: 'nowrap', width: 'max-content', maxWidth: 'none',
          background: '#FBBF24', color: '#1c1917', border: '1px solid #D97706',
        },
      });
    }
  }, [cue, nextHoliday]);

  const dialogHolidays = useMemo(() => {
    const holidays = holidaysDialogQuery.data ?? [];
    if (holidayTab !== 'ALL') return holidays;
    const seen = new Map<string, MarketHoliday>();
    for (const h of holidays) {
      const key = `${h.date}-${h.description}`;
      if (!seen.has(key)) seen.set(key, h);
    }
    return Array.from(seen.values()).sort((a: MarketHoliday, b: MarketHoliday) => a.date.localeCompare(b.date));
  }, [holidaysDialogQuery.data, holidayTab]);

  return (
    <>
      {ctaVisible && nextHoliday && (
        <>
          {/* Own the leading divider so the whole cell vanishes cleanly when silent. */}
          <div className="w-px self-stretch bg-border shrink-0" />
          <div className="px-3 flex items-center shrink-0">
            <Dialog>
              <DialogTrigger asChild>
                <button
                  className={`flex items-center gap-1 rounded px-2 py-0.5 text-[0.5625rem] font-bold tracking-wider transition-colors cursor-pointer ${
                    cue === 'bright'
                      ? 'bg-destructive text-destructive-foreground hover:brightness-110'
                      : 'bg-destructive/15 text-destructive hover:bg-destructive/25'
                  }`}
                  title="Upcoming market holiday — click for the full calendar"
                >
                  <Calendar className="h-3 w-3" />
                  <span>{getDaysLabel(daysUntil!)}: {nextHoliday.description}</span>
                </button>
              </DialogTrigger>
      <DialogContent className="bg-card border-border text-foreground max-w-lg max-h-[70vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-sm font-bold tracking-wider uppercase flex items-center gap-2">
            <Calendar className="h-4 w-4 text-info-cyan" />
            Market Holidays
          </DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-1 px-1 py-2">
          {(['ALL', 'NSE', 'MCX'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setHolidayTab(t)}
              className={`text-[0.6875rem] px-2 py-1 rounded font-bold tracking-wider transition-colors ${
                holidayTab === t
                  ? 'bg-info-cyan/15 text-info-cyan border border-info-cyan/30'
                  : 'text-muted-foreground hover:text-foreground border border-transparent'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-border/50">
          {dialogHolidays.length === 0 ? (
            <div className="px-3 py-6 text-center">
              <span className="text-xs text-muted-foreground">No upcoming holidays</span>
            </div>
          ) : (
            dialogHolidays.map((h: MarketHoliday, i: number) => {
              const days = getDaysUntil(h.date);
              const isImminent = days <= 3;
              return (
                <div
                  key={`${h.date}-${h.description}-${h.exchange}-${i}`}
                  className={`flex items-center gap-3 px-3 py-2 ${isImminent ? 'bg-warning-amber/5' : ''}`}
                >
                  <div className="w-[52px] shrink-0">
                    <div className="text-xs font-bold tabular-nums text-foreground">
                      {formatDateShort(h.date)}
                    </div>
                    <div className="text-[0.625rem] text-muted-foreground">{h.day?.slice(0, 3)}</div>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs leading-tight truncate text-foreground">
                      {h.description}
                    </div>
                    <div className="flex items-center gap-1 mt-0.5">
                      <span className={`text-[0.5625rem] px-1 py-0 rounded border font-bold ${
                        h.exchange === 'NSE' ? 'bg-info-cyan/10 text-info-cyan border-info-cyan/20' :
                        h.exchange === 'MCX' ? 'bg-warning-amber/10 text-warning-amber border-warning-amber/20' :
                        'bg-muted/30 text-muted-foreground border-border'
                      }`}>
                        {h.exchange}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className={`text-[0.6875rem] font-bold tabular-nums ${isImminent ? 'text-warning-amber' : 'text-muted-foreground'}`}>
                      {getDaysLabel(days)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
            </Dialog>
          </div>
        </>
      )}

      {/* Once-per-launch alert — only in the 7–19-day window (no CTA then). */}
    </>
  );
}

// ── Channel Tabs + separate Mode Toggle ──────────────────────
//
// The 3 tabs render in the centered slot of the AppBar (clean labels only).
// The mode toggle (LIVE/PAPER pill + CLEAR) renders on the right side
// before the API/FEED indicators — see <ChannelModeToggle/> below.
//
// Per-workspace mode memory is shared via a module-level ref. Both
// components read/write it, so switching tabs lands on each workspace's
// last-used mode without needing to hoist state into the React tree.

const MODE_LABELS: Record<Mode, string> = { live: 'LIVE', paper: 'PAPER' };
// Modes offered per workspace. Testing is live-only (sandbox removed), so it
// has a single entry and the toggle renders just one (non-switching) button.
const MODES_FOR: Record<Workspace, Mode[]> = {
  ai: ['paper', 'live'],
  my: ['paper', 'live'],
};

function ChannelModeToggle() {
  // Channel-only subscription — does NOT re-render on capital/P&L churn.
  const { channel, setChannel } = useChannel();
  const deskMode = useDeskMode();
  const currentWs = channelToWorkspace(channel);
  const currentMode = channelToMode(channel);
  // While a replay is RUNNING, the desk is locked to the Replay workspace: every
  // trade is routed to the run server-side, so viewing/placing on paper or live
  // would be misleading. Auto-switch on start and keep it there; the Paper/Live
  // tabs are disabled until the run stops. (Partha 2026-08-22)
  const utils = trpc.useUtils();
  const replayQ = trpc.replay.status.useQuery(undefined, { refetchInterval: 3000, refetchOnWindowFocus: false });
  const replayRunning = !!replayQ.data?.running;
  const wasReplayRunning = useRef(false);
  useEffect(() => {
    if (replayRunning) {
      // Replay just started → fresh slate: clear the signals tray (the server
      // also cleared its store) so old signals don't bleed into the new run.
      if (!wasReplayRunning.current) {
        signalsStore.clear();
        void utils.trading.signals.invalidate();
      }
      if (deskMode !== 'replay') setDeskMode('replay');
    }
    wasReplayRunning.current = replayRunning;
  }, [replayRunning, deskMode, utils]);
  // CLEAR moved into the desk's day-jump bar (T130) — a destructive control
  // shouldn't sit permanently in the app-bar chrome.

  // Full-height PAPER / LIVE / REPLAY tabs. Paper/Live switch the book (immediate,
  // no confirm); Replay puts the desk into the replay section (runs picker + the
  // selected run's trades). A run is STARTED from the chart window's Replay
  // control; here you only view its trades.
  return (
    <div className="flex items-stretch shrink-0">
      {MODES_FOR[currentWs].map((m) => {
        const active = deskMode === 'book' && m === currentMode;
        const activeTone = m === 'live'
          ? 'text-bullish border-bullish bg-bullish/10'
          : 'text-warning-amber border-warning-amber bg-warning-amber/10';
        return (
          <button
            key={m}
            disabled={replayRunning}
            onClick={() => { if (replayRunning) return; setDeskMode('book'); if (m !== currentMode) setChannel(channelOf(currentWs, m)); }}
            className={`px-4 flex items-center justify-center text-[0.6875rem] font-bold tracking-wider border-b-2 transition-colors ${
              active ? activeTone : 'text-muted-foreground border-transparent hover:text-foreground hover:bg-accent'
            } ${replayRunning ? 'opacity-40 cursor-not-allowed' : ''}`}
            title={replayRunning ? 'Locked to Replay while a simulation is running' : `Switch the desk + My book to ${MODE_LABELS[m]}`}
          >
            {MODE_LABELS[m]}
          </button>
        );
      })}
      <button
        onClick={() => setDeskMode('replay')}
        className={`px-4 flex items-center justify-center text-[0.6875rem] font-bold tracking-wider border-b-2 transition-colors ${
          deskMode === 'replay'
            ? 'text-info-cyan border-info-cyan bg-info-cyan/10'
            : 'text-muted-foreground border-transparent hover:text-foreground hover:bg-accent'
        }`}
        title="Replay — view replay-run trades (start a run from the chart window)"
      >
        REPLAY
      </button>
    </div>
  );
}

/**
 * IST date + running clock, CENTRED in the app bar.
 *
 * Everything in this app is stamped in IST (signal logs, day records, the
 * square-off schedule), so the bar shows IST explicitly rather than the
 * machine's local time — a laptop on the wrong timezone silently misreads every
 * timestamp on screen.
 *
 * Ticks on a 1s interval, cleared on unmount so it can't outlive the component.
 *
 * 12-hour format (Partha, 2026-07-23). The am/pm suffix is what makes a bare
 * "3:04" unambiguous on a bar that also shows a trading day; 24-hour needed a
 * mental conversion against every other clock in the room.
 */
// NSE closes at 15:30 IST; the "wrap up" alert fires over the last 15 minutes.
const NSE_CLOSE_MIN = 15 * 60 + 30; // 930
const CLOSE_ALERT_WINDOW_MIN = 15;

function IstClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  const { isOpen } = useMarketOpen();

  const opts = { timeZone: 'Asia/Kolkata' } as const;
  const date = now.toLocaleDateString('en-IN', { ...opts, day: '2-digit', month: 'short' });
  const time = now.toLocaleTimeString('en-IN', { ...opts, hour12: true });

  // Minutes-to-NSE-close, in IST. Only alert while NSE is actually open (skips
  // weekends/holidays), and only inside the final window — the rest of the day
  // the clock stays calm so the alert genuinely stands out.
  const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const istMin = ist.getHours() * 60 + ist.getMinutes();
  const minsToClose = NSE_CLOSE_MIN - istMin;
  const nseOpen = isOpen('NIFTY 50') || isOpen('BANK NIFTY');
  const closingSoon = nseOpen && minsToClose > 0 && minsToClose <= CLOSE_ALERT_WINDOW_MIN;

  if (closingSoon) {
    // Loud on purpose: red, pulsing, with a minutes-left countdown. This is the
    // "square off / stop opening new positions" cue.
    return (
      <div
        className="px-2.5 flex items-center gap-1.5 shrink-0 cursor-default select-none rounded bg-destructive/20 border border-destructive/50 animate-pulse"
        title={`NSE closes in ${minsToClose} min (${now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'medium' })} IST)`}
      >
        <span className="text-[0.625rem] font-bold uppercase tracking-wider text-destructive">NSE closes</span>
        <span className="text-sm font-black tabular-nums text-destructive">{minsToClose}m</span>
        <span className="text-xs font-bold tabular-nums text-destructive/80">{time}</span>
      </div>
    );
  }

  return (
    <div
      className="px-2.5 flex items-baseline gap-1.5 shrink-0 cursor-default select-none"
      title={now.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full', timeStyle: 'medium' })}
    >
      <span className="text-[0.625rem] font-bold uppercase tracking-wide text-info-cyan">{date}</span>
      {/* tabular-nums so the seconds digit doesn't shuffle the layout each tick */}
      <span className="text-xs font-bold tabular-nums text-warning-amber">{time}</span>
      <span className="text-[0.5rem] font-bold text-muted-foreground">IST</span>
    </div>
  );
}


interface AppBarProps {
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
}

/**
 * Days-left badge + journey tooltip. Reads `capital` itself so that the live
 * net-worth churn (recomputed every poll) re-renders ONLY this tiny badge, not
 * the whole AppBar shell.
 */
function AppBarDayBadge() {
  const { capital } = useCapital();
  // New 250-day journey (real Dhan trades) when its column is on screen: left = 250 − days done
  // (Partha 2026-12-15 — the old engine counter showed 241 with 10 done). Else the old counter.
  const journeyDone = useJourneyDone();
  const currentDay = journeyDone ?? capital.currentDayIndex;
  const dayProgress = (currentDay / 250) * 100;
  const netWorth = capital.netWorth;
  const initialFunding = capital.initialFunding;
  const growthPercent = initialFunding > 0
    ? (((netWorth - initialFunding) / initialFunding) * 100).toFixed(1)
    : '0.0';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="px-3 flex items-center gap-1.5 shrink-0 cursor-default">
          <Target className="h-3 w-3 text-primary shrink-0" />
          <span data-testid="appbar-days-left" className="text-[0.625rem] font-bold tabular-nums text-primary">{250 - currentDay} left</span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <div className="text-[0.625rem] space-y-0.5">
          <div className="font-bold">Day 250 Journey — {dayProgress.toFixed(1)}% Complete</div>
          <div className="text-muted-foreground">Days done: {currentDay}</div>
          <div className="text-muted-foreground">Remaining: {250 - currentDay} days</div>
          <div className="text-muted-foreground">Growth: {growthPercent}% from {formatINR(initialFunding)}</div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/** "Day N" of the 250-day journey — published by the journey column; hidden when it isn't shown. */
function JourneyDayLabel() {
  const day = useJourneyDay();
  if (day == null) return null;
  return (
    <div data-testid="appbar-journey-day" className="pr-3 flex items-center shrink-0" title="Current day of the 250-day journey">
      <span className="text-[0.75rem] font-bold tabular-nums text-foreground">Day {day}</span>
    </div>
  );
}

function AppBar({ onToggleLeftDrawer, onToggleRightDrawer }: AppBarProps) {
  // NOTE: AppBar shell intentionally does NOT read `capital` — that lives in
  // AppBarDayBadge so capital churn doesn't repaint the whole top bar.
  // The right-side indicator cluster owns all its own queries — see
  // Indicators.tsx. AppBar no longer threads broker/feed/discipline
  // state through this scope.

  return (
    <div className="sticky top-0 z-50 w-full border-b border-border bg-secondary backdrop-blur-md">
      {/* T161 — invisible watcher; raises the bottom-center strike-drift toast */}
      <StrikeDriftAlert />
      <div className="relative flex items-stretch h-10">
        {/* Drawer Toggle */}
        <button
          onClick={onToggleLeftDrawer}
          className="px-2 flex items-center justify-center hover:bg-accent transition-colors shrink-0"
          title="Toggle Instrument Cards (Ctrl+[)"
        >
          <Menu className="h-4 w-4 text-muted-foreground" />
        </button>

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Brand */}
        <div className="px-3 flex items-center gap-1.5 shrink-0">
          <span className="font-display text-sm font-bold tracking-wider text-primary uppercase">lubas</span>
          <span className="hidden xl:inline text-[0.5625rem] text-muted-foreground tracking-widest uppercase">Lucky Basker</span>
        </div>

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Days Left (reads capital in its own component to avoid repainting AppBar) */}
        <AppBarDayBadge />
        {/* current 250-day journey day, next to days left (moved from the journey column, Partha 2026-12-15) */}
        <JourneyDayLabel />

        {/* Holiday CTA — renders its own leading divider + cell only in the
            bright/light window; silent (nothing) otherwise. */}
        <HolidayIndicator />

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* PAPER / LIVE / REPLAY tabs — full-height, on the left (T87); hidden with AI off */}
        {SHOW_AI && (
          <>
            <ChannelModeToggle />
            <div className="w-px self-stretch bg-border shrink-0" />
          </>
        )}

        {/* Spacer to push right items to the end */}
        <div className="flex-1" />

        {/* Clock, centred on the BAR rather than sat in the flow. Absolute
            positioning is what makes it truly centred: as a flex child its
            position would drift with whatever the left and right clusters
            happen to weigh, and those change (holiday cell, replay running).
            `pointer-events-none` on the wrapper so it can never swallow a click
            meant for a control underneath if a narrow window overlaps them. */}
        <div className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 flex items-center">
          <div className="pointer-events-auto">
            <IstClock />
          </div>
        </div>

        {/* Replay control + its settings moved to the chart bar (multichart
            toolbar) — 2026-08-21. */}

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Day balance: day open · Dhan now · day gain % — own section before NSE / MCX
            (moved from the trade panel, Partha 2026-12-15); hidden off the trade screen */}
        <AppBarBalance />

        {/* Market status (NSE / MCX open-closed lights) — right side */}
        <div className="px-3 flex items-center shrink-0">
          <MarketStatusIndicator />
        </div>

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Right-side status cluster: 📶 FEED · 🧪 AI · 🛡 Score */}
        <Indicators />

        {/* AI / My Trades / Settings menus moved onto the desk, beside the trade
            filter they govern (T130). */}

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Open the single pop-out chart window — 2×2, one pane per instrument. */}
        <button
          onClick={openCharts}
          className="px-2.5 flex items-center justify-center hover:bg-accent transition-colors shrink-0"
          title="Chart window — 2×2: Crude · Nifty50 (top), NatGas · BankNifty (bottom); each pane follows its active side"
        >
          <span className="font-display text-[0.625rem] font-bold tracking-wider text-violet-pulse">CHARTS</span>
        </button>

        {/* T173 — per-instrument window (Nifty sample first; others follow once
            the layout is approved). Reopens on the monitor it was last placed on. */}
        <button
          onClick={() => openInstrumentWindow("NIFTY_50")}
          className="px-2.5 flex items-center justify-center hover:bg-accent transition-colors shrink-0"
          title="Nifty window — underlying with OI walls (left) · compact option chain (middle) · CE over PE (right). Remembers its screen."
        >
          <span className="font-display text-[0.625rem] font-bold tracking-wider text-info-cyan">NIFTY</span>
        </button>

        <div className="w-px self-stretch bg-border shrink-0" />

        {/* Drawer Toggle */}
        <button
          onClick={onToggleRightDrawer}
          className="px-2 flex items-center justify-center hover:bg-accent transition-colors shrink-0"
          title="Toggle Signals & Alerts (Ctrl+])"
        >
          <Menu className="h-4 w-4 text-muted-foreground" />
        </button>
      </div>
    </div>
  );
}

// Memoized so MainScreen's frequent polls (it re-renders every ~3s) don't repaint
// the whole top bar. Props are stable (useCallback in MainScreen); the live
// children (ChannelTabs, day badge, mode toggle) update themselves via their own
// subscriptions.
export default memo(AppBar);
