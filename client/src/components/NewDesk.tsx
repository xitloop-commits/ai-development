/**
 * NewDesk — the brand-new centre screen (2026-12-05, no-AI redesign).
 *
 * Deliberately blank for now: it fills exactly the space between the
 * watchlist and the alerts panel, with no scrolling. Content is added one
 * piece at a time as the design is agreed.
 */
export function NewDesk() {
  return (
    <div
      data-testid="new-desk"
      className="h-full w-full overflow-hidden bg-background"
    />
  );
}

export default NewDesk;
