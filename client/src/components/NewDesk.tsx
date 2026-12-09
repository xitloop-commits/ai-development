/**
 * NewDesk — the brand-new centre screen (2026-12-05, no-AI redesign).
 *
 * Fills exactly the space between the watchlist and the alerts panel, with
 * no scrolling. Shows ONLY the "My orders" screen (T200, Partha 2026-12-09);
 * the NIFTY option chain (OptionChainLadder, T199) is kept but not shown.
 */
import { MyOrders } from '@/components/MyOrders';

export function NewDesk() {
  return (
    <div
      data-testid="new-desk"
      className="h-full w-full overflow-hidden bg-background"
    >
      <MyOrders />
    </div>
  );
}

export default NewDesk;
