/**
 * MainScreen — Single-screen command center shell.
 * Spec v1.2: Fixed layout with push sidebars (visible by default):
 *   AppBar (top) → SummaryBar → [LeftSidebar | TradingDesk | RightSidebar] → Footer (bottom)
 *
 * Sidebars push the center content (3-column layout).
 * When hidden, they fully disappear and center expands to full width.
 * Toggled via hamburger buttons in AppBar or keyboard shortcuts.
 *
 * Implementation Constraints (Spec v1.2 Section 5):
 *   - No standalone MarketHolidays panel in center content
 *   - No MARKET OPEN/CLOSED or LIVE DATA/DEMO MODE pills
 *   - No CooldownCard, TradeLimitBars, instrument summary cards, shortcut hints
 *   - CircuitBreakerOverlay is system-triggered (kept)
 *
 * Keyboard Shortcuts:
 *   F2 → Settings overlay
 *   Ctrl+D → Discipline overlay
 *   Ctrl+[ → Toggle Left sidebar (Instruments)
 *   Ctrl+] → Toggle Right sidebar (Signals)
 *   Esc    → Close any open overlay
 *
 * Data: All components fetch their own data via tRPC with mock fallbacks.
 */
import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import { trpc } from '@/lib/trpc';
import { useAlertMonitor } from '@/hooks/useAlertMonitor';
import { useSeaSignals } from '@/hooks/useSeaSignals';
import { usePushInvalidations } from '@/hooks/usePushInvalidations';
import { useTickFeed, useWsGeneration } from '@/hooks/useTickStream';
import { useFeedControl } from '@/hooks/useFeedControl';
import { useInstrumentFilter } from '@/contexts/InstrumentFilterContext';

// Shell components
import AppBar from '@/components/AppBar';
import { FeedStatusBanner } from '@/components/FeedStatusBanner';
import { SecondaryBrokerBanner } from '@/components/SecondaryBrokerBanner';
// SummaryBar removed — integrated into TradingDesk component per spec v1.2
import MainFooter from '@/components/MainFooter';

// Sidebars (push layout)
import LeftSidebar from '@/components/LeftDrawer';
import RightSidebar from '@/components/RightDrawer';
import { readPinned } from '@/hooks/useDrawerPin';

// Overlays — lazy-loaded since they're only mounted when the user opens
// Settings (F2) or Discipline (Ctrl+D). Saves them from the main bundle.
const SettingsOverlay = lazy(() => import('@/components/SettingsOverlay'));
const DisciplineOverlay = lazy(() => import('@/components/DisciplineOverlay'));

// Center content
import { CenterDesk } from '@/components/StocksDesk';
import { NewDesk } from '@/components/NewDesk';
import { SHOW_AI } from '@/lib/features';
import ErrorBoundary from '@/components/ErrorBoundary';

// Discipline — system-triggered overlay only
import CircuitBreakerOverlay from '@/components/CircuitBreakerOverlay';


// Mock data fallbacks — loaded via dynamic import() so the (large) mock
// objects live in their own chunk and don't bloat the main bundle. While
// the chunk is in flight, fallbacks render as empty arrays.

const POLL_INTERVAL = 3000;

export default function MainScreen() {
  // ─── Sidebar State ─────────────────────────────────────────────
  // Left = Watchlist (indices + stocks), right = Signals / Alerts. Both start
  // CLOSED so the chart + desk get the full width — UNLESS the drawer is pinned,
  // in which case it reopens where you left it. Read synchronously in the state
  // initialiser: doing it in an effect would flash the drawer open then shut.
  //
  // Pin = persisted preference; visible = session state. Closing a pinned drawer
  // from the AppBar doesn't unpin it, so it still comes back next load.
  const [leftSidebarVisible, setLeftSidebarVisible] = useState(() => readPinned('left'));
  const [rightSidebarVisible, setRightSidebarVisible] = useState(() => readPinned('right'));
  // Stable toggles so the memoized AppBar doesn't re-render on every MainScreen
  // poll (its callback props would otherwise be new functions each render).
  const toggleLeftDrawer = useCallback(() => setLeftSidebarVisible((p) => !p), []);
  const toggleRightDrawer = useCallback(() => setRightSidebarVisible((p) => !p), []);

  // ─── Overlay State ─────────────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [disciplineOpen, setDisciplineOpen] = useState(false);

  // ─── Instrument Filter ─────────────────────────────────────────
  const { isEnabled } = useInstrumentFilter();

  // ─── Live Feed ─────────────────────────────────────────────────
  // Keep the live feed connected without re-rendering the whole app on every
  // tick — rows read prices via per-contract useInstrumentTick instead.
  useTickFeed();
  const wsGen = useWsGeneration(); // bumps on WS reconnect → re-subscribe underlyings
  const { subscribe: feedSubscribe } = useFeedControl();
  const feedSubscribedRef = useRef(false);

  // Refetch the status queries (broker / discipline) on server WS signals
  // instead of polling — mounted once here.
  usePushInvalidations();

  // Watch broker status to trigger auto-subscribe when broker connects.
  // Refetched via the broker_changed WS signal (no timer).
  const brokerStatusQuery = trpc.broker.status.useQuery(undefined);
  const activeBrokerId = brokerStatusQuery.data?.activeBrokerId;

  // Resolve real security IDs from the server (IDX_I for NSE, MCX nearest future)
  const resolvedInstrumentsQuery = trpc.broker.feed.resolveInstruments.useQuery(
    undefined,
    {
      enabled: !!activeBrokerId,
      retry: 3,
      retryDelay: 2000,
      refetchInterval: (query) => {
        const data = query.state.data;
        return data && data.length >= 4 ? false : 5000;
      },
    }
  );
  const resolvedInstruments = resolvedInstrumentsQuery.data;

  // Auto-subscribe underlyings when broker connects and instruments are resolved
  const subscribedCountRef = useRef(0);
  const lastWsGenRef = useRef(wsGen);
  useEffect(() => {
    if (!activeBrokerId || !resolvedInstruments?.length) {
      feedSubscribedRef.current = false;
      subscribedCountRef.current = 0;
      return;
    }
    // WS reconnected (server restart) → the feed dropped our underlying subs;
    // force a re-subscribe so the index streams again without a page refresh.
    if (lastWsGenRef.current !== wsGen) {
      lastWsGenRef.current = wsGen;
      feedSubscribedRef.current = false;
      subscribedCountRef.current = 0;
    }
    if (feedSubscribedRef.current && resolvedInstruments.length === subscribedCountRef.current) return;
    feedSubscribedRef.current = true;
    subscribedCountRef.current = resolvedInstruments.length;
    if (import.meta.env.DEV) console.log('[Feed] Auto-subscribing resolved instruments:', resolvedInstruments.map(i => `${i.exchange}:${i.securityId}`));
    feedSubscribe(
      resolvedInstruments.map((i) => ({
        securityId: i.securityId,
        exchange: i.exchange,
        mode: i.mode as "ticker" | "quote" | "full",
      }))
    ).then(() => {
      if (import.meta.env.DEV) console.log('[Feed] Auto-subscribe success');
    }).catch((err) => {
      if (import.meta.env.DEV) console.warn('[Feed] Auto-subscribe failed:', err);
      feedSubscribedRef.current = false;
    });
  }, [activeBrokerId, resolvedInstruments, feedSubscribe, wsGen]);

  // Configured instruments (drives the left-sidebar tabs + hotkey map). Near-
  // static config — changes only on add/remove/colour mutations, which
  // invalidate this. No polling. (The old trading.instruments analyzer feed was
  // removed — the cards' live data comes from instrumentLiveState / SEA.)
  const configuredInstrumentsQuery = trpc.instruments.list.useQuery(undefined, {
    staleTime: Infinity,
  });
  // SEA signals — Mongo-backed store fed by initial query + live /ws/ticks push
  // (no polling). loadOlder pages older signals on scroll (lazy-load).
  const { signals: allSignalsRaw, loadOlder, loadingOlder, hasMore } = useSeaSignals();
  // TODO: migrate to channel-aware portfolio.positions query (requires
  // selecting a workspace channel). Until then, fall through to the
  // mockPositions fallback below — the legacy /api/trading/position REST
  // surface and tradingStore.positions array were removed in B10.
  const positionsQuery: { data?: any[] } = { data: undefined };

  // H6 — mockData lazy-load removed. Earlier (F3) this loaded the mock
  // module via dynamic import as a tree-shaken chunk; H6 drops the
  // last consumer (`allInstruments` fallback below) so even the
  // dynamic-import code-path is gone in production builds.

  // Discipline state — refetched via the discipline_changed WS signal (no poll).
  const disciplineQuery = trpc.discipline.getDashboard.useQuery(undefined, {
    retry: 1,
  });

  // ─── Data (real-or-empty; no fake fallbacks) ───────────────────
  // H6 — replaced mock-data fallbacks with `[]`. Pre-fix the UI showed
  // 4 fabricated instruments / fake module statuses / fake open
  // positions whenever a backend query was loading or failed; users
  // couldn't tell those apart from real data. Now the empty state
  // stays empty until real data arrives.
  // Configured instruments with hotkeys — the hardcoded fallback is
  // kept here on purpose: this is the bootstrap default for first-run
  // before the user's preferences land. Not mock data; it's the
  // shipped default config.
  const configuredInstruments = configuredInstrumentsQuery.data ?? [
    { key: 'NIFTY_50', displayName: 'NIFTY 50', exchange: 'NSE', hotkey: '1' },
    { key: 'BANKNIFTY', displayName: 'BANK NIFTY', exchange: 'NSE', hotkey: '2' },
    { key: 'CRUDEOIL', displayName: 'CRUDE OIL', exchange: 'MCX', hotkey: '3' },
    { key: 'NATURALGAS', displayName: 'NATURAL GAS', exchange: 'MCX', hotkey: '4' },
  ];
  const allSignals = allSignalsRaw;

  // Discipline data with fallbacks
  const disciplineData = disciplineQuery.data as any;
  const circuitBreakerTriggered = disciplineData?.state?.circuitBreakerTriggered ?? false;
  const dailyLoss = disciplineData?.state?.dailyRealizedPnl ?? 0;
  const dailyLossPercent = disciplineData?.state?.dailyLossPercent ?? 0;
  const lossThreshold = disciplineData?.settings?.dailyLossLimit?.thresholdPercent ?? 3;

  // ─── Sidebar instrument tabs (from config; cards pull live data themselves) ──
  const instruments = useMemo(() => {
    return configuredInstruments
      .filter((c: any) => isEnabled(c.key))
      .map((c: any) => ({ name: c.key, displayName: c.displayName, exchange: c.exchange }));
  }, [configuredInstruments, isEnabled]);

  const signals = useMemo(() => {
    return allSignals.filter((sig: any) => {
      // SEA emits uppercased instrument keys (NIFTY50, BANKNIFTY, CRUDEOIL,
      // NATURALGAS). Map every form — incl. the SEA "NIFTY50" key — to the
      // canonical instrument key isEnabled() checks. isEnabled fails CLOSED,
      // so a missing mapping silently hides the signal.
      const keyMap: Record<string, string> = {
        'NIFTY': 'NIFTY_50', 'NIFTY50': 'NIFTY_50', 'NIFTY_50': 'NIFTY_50', 'NIFTY 50': 'NIFTY_50',
        'BANKNIFTY': 'BANKNIFTY', 'BANK NIFTY': 'BANKNIFTY',
        'CRUDEOIL': 'CRUDEOIL', 'CRUDE OIL': 'CRUDEOIL',
        'NATURALGAS': 'NATURALGAS', 'NATURAL GAS': 'NATURALGAS',
      };
      const key = keyMap[sig.instrument] || sig.instrument;
      return isEnabled(key as any);
    });
  }, [allSignals, isEnabled]);

  // ─── Alert Monitoring ──────────────────────────────────────────
  useAlertMonitor({
    signals: allSignalsRaw as any,   // SEASignal[] shape differs from legacy Signal[]
    positions: positionsQuery.data,
  });

  // ─── Keyboard Shortcuts ────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'F2') {
      e.preventDefault();
      setSettingsOpen((prev) => !prev);
    }

    if (e.ctrlKey || e.metaKey) {
      switch (e.key) {
        case 'd':
        case 'D':
          e.preventDefault();
          setDisciplineOpen((prev) => !prev);
          break;
        case '[':
          e.preventDefault();
          setLeftSidebarVisible((prev) => !prev);
          break;
        case ']':
          e.preventDefault();
          setRightSidebarVisible((prev) => !prev);
          break;
      }
    }

    if (e.key === 'Escape') {
      setSettingsOpen(false);
      setDisciplineOpen(false);
    }
  }, []);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);


  // ─── Render ────────────────────────────────────────────────────
  return (
    <div className="h-screen bg-background flex flex-col overflow-hidden">
      {/* Sticky App Bar */}
      <AppBar
        onToggleLeftDrawer={toggleLeftDrawer}
        onToggleRightDrawer={toggleRightDrawer}
      />

      {/* Live-feed health: warns when ticks stall during market hours */}
      <FeedStatusBanner />

      {/* Soft alert for spouse Dhan account degradation (non-blocking;
          primary path stays usable). Renders nothing when secondary is
          healthy or has no credentials configured. */}
      <SecondaryBrokerBanner />

      {/* Summary Bar — now integrated inside TradingDesk component */}

      {/* 3-Column Layout: Left Sidebar | Trading Desk | Right Sidebar */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left Sidebar — push layout, visible by default */}
        <ErrorBoundary section="Instruments Sidebar" compact>
          <LeftSidebar
            visible={leftSidebarVisible}
            instruments={instruments}
            resolvedInstruments={resolvedInstruments}
          />
        </ErrorBoundary>

        {/* Center: the new blank desk (no-AI redesign); the old Trading Desk
            comes back only when SHOW_AI is switched on. */}
        <main className={`flex-1 min-w-0 ${SHOW_AI ? 'overflow-y-auto' : 'overflow-hidden'}`}>
          <ErrorBoundary section="Trading Desk">
            {SHOW_AI
              ? <CenterDesk resolvedInstruments={resolvedInstruments} />
              : <NewDesk />}
          </ErrorBoundary>
        </main>

        {/* Right Sidebar — push layout, visible by default */}
        <ErrorBoundary section="Signals Sidebar" compact>
          <RightSidebar
            visible={rightSidebarVisible}
            signals={signals}
            onLoadOlder={loadOlder}
            loadingOlder={loadingOlder}
            hasMore={hasMore}
          />
        </ErrorBoundary>
      </div>

      {/* Sticky Footer */}
      <MainFooter />

      {/* ─── Overlays (keyboard-triggered, lazy-loaded chunks) ───── */}
      <ErrorBoundary section="Settings" compact>
        <Suspense fallback={null}>
          <SettingsOverlay
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
          />
        </Suspense>
      </ErrorBoundary>
      <ErrorBoundary section="Discipline" compact>
        <Suspense fallback={null}>
          <DisciplineOverlay
            open={disciplineOpen}
            onOpenChange={setDisciplineOpen}
          />
        </Suspense>
      </ErrorBoundary>
      {/* ─── Circuit Breaker Full-Screen Block (system-triggered) ── */}
      <CircuitBreakerOverlay
        visible={circuitBreakerTriggered}
        dailyLoss={dailyLoss}
        dailyLossPercent={dailyLossPercent}
        threshold={lossThreshold}
      />

    </div>
  );
}
