/**
 * NewDesk — the centre screen (no-AI redesign).
 *
 * T201 (Partha 2026-12-15), three columns, left → right:
 *   - the 250-day plan (step 3);
 *   - the STRIKE LINE, running vertically;
 *   - the TRADE PANEL (CALL on top, PUT below) — step 2.
 * Kept but not shown: the "My orders" table (T200) and the NIFTY option chain (T199).
 */
import { useEffect, useState } from 'react';
import { trpc } from '@/lib/trpc';
import { StrikeLine } from '@/components/StrikeLine';
import { TradePanel, type Side } from '@/components/TradePanel';
import { HeavyweightsPanel } from '@/components/HeavyweightsPanel';
import { JourneyPanel } from '@/components/JourneyPanel';
import { NeedsPanel } from '@/components/NeedsPanel';
import type { LedgerLine } from '@shared/orderLedger';
import { useMarketKey } from '@/lib/deskMarket';

const SHOW_ALL_KEY = 't201.strikeLine.showAllTrades';

export function NewDesk() {
  // Today's orders (main account) — trade markers on the strike line.
  const ledger = trpc.myOrders.ledger.useQuery(undefined, { refetchInterval: 1000, refetchOnWindowFocus: false });
  const lines = (ledger.data?.lines ?? []) as LedgerLine[];
  // Strike per trade-panel half; null = follow at-the-money.
  const [strikes, setStrikes] = useState<Record<Side, number | null>>({ ce: null, pe: null });
  // Strike line "Show all trades" — switch in the trade settings strip; default off, remembered.
  const [showAll, setShowAllState] = useState<boolean>(() => {
    try { return window.localStorage.getItem(SHOW_ALL_KEY) === '1'; } catch { return false; }
  });
  const setShowAll = (v: boolean) => {
    try { window.localStorage.setItem(SHOW_ALL_KEY, v ? '1' : '0'); } catch { /* ignore */ }
    setShowAllState(v);
  };
  const pick = (side: Side, k: number | null) => setStrikes((s) => ({ ...s, [side]: k }));
  // NIFTY ⇄ NATURAL GAS tab: picked strikes belong to the old instrument → back to at-the-money.
  const marketKey = useMarketKey();
  useEffect(() => { setStrikes({ ce: null, pe: null }); }, [marketKey]);

  return (
    <div data-testid="new-desk" className="h-full w-full overflow-hidden bg-background flex">
      <section data-testid="journey-area" className="w-[30%] min-w-0 h-full overflow-hidden border-r border-border/40 flex flex-col">
        <div className="flex-1 min-h-0"><JourneyPanel lines={lines} /></div>
        {/* monthly needs + loan targets, under the planner (Partha 2026-12-16) */}
        <NeedsPanel lines={lines} />
      </section>
      <section data-testid="strike-line-area" className="w-[20%] min-w-0">
        <StrikeLine lines={lines} picked={strikes} onPick={pick} showAll={showAll} />
      </section>
      <section data-testid="trade-panel-area" className="flex-1 min-w-0 border-l border-border/40 flex flex-col">
        <div className="flex-1 min-h-0"><TradePanel lines={lines} strikes={strikes} onStrike={pick} showAll={showAll} onShowAll={setShowAll} /></div>
        {/* top-10 Nifty stocks green/red + weighted light; display only (Partha 2026-12-17) */}
        <HeavyweightsPanel />
      </section>
    </div>
  );
}

export default NewDesk;
