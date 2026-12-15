/**
 * NewDesk — the centre screen (no-AI redesign).
 *
 * T201 (Partha 2026-12-15), three columns, left → right:
 *   - the 250-day plan (step 3);
 *   - the STRIKE LINE, running vertically;
 *   - the TRADE PANEL (CALL on top, PUT below) — step 2.
 * Kept but not shown: the "My orders" table (T200) and the NIFTY option chain (T199).
 */
import { trpc } from '@/lib/trpc';
import { StrikeLine } from '@/components/StrikeLine';
import type { LedgerLine } from '@shared/orderLedger';

export function NewDesk() {
  // Today's orders (main account) — trade markers on the strike line.
  const ledger = trpc.myOrders.ledger.useQuery(undefined, { refetchInterval: 1000, refetchOnWindowFocus: false });
  const lines = (ledger.data?.lines ?? []) as LedgerLine[];

  return (
    <div data-testid="new-desk" className="h-full w-full overflow-hidden bg-background flex">
      <section data-testid="journey-area" className="w-[30%] min-w-0 border-r border-border/40" />
      <section data-testid="strike-line-area" className="w-[35%] min-w-0">
        <StrikeLine lines={lines} />
      </section>
      <section data-testid="trade-panel-area" className="flex-1 min-w-0 border-l border-border/40 flex items-center justify-center text-[0.75rem] text-muted-foreground">
        Trade panel — coming next
      </section>
    </div>
  );
}

export default NewDesk;
