/**
 * NewDesk — the brand-new centre screen (2026-12-05, no-AI redesign).
 *
 * Fills exactly the space between the watchlist and the alerts panel, with
 * no scrolling. Content is added one piece at a time as the design is
 * agreed — first piece: the NIFTY 50 option chain ladder.
 */
import { OptionChainLadder } from '@/components/OptionChainLadder';

export function NewDesk() {
  return (
    <div
      data-testid="new-desk"
      className="h-full w-full overflow-hidden bg-background"
    >
      <OptionChainLadder />
    </div>
  );
}

export default NewDesk;
