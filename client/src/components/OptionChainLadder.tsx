/**
 * OptionChainLadder — NIFTY 50 option chain for the NewDesk (T199).
 *
 * Expiry tabs (current week + next 5, current week default) over a strike
 * ladder of ATM ± 20 rows: calls on the left, strike in the middle, puts on
 * the right. Rows share the height equally so the ladder always fits the
 * window with no scroll. Call / put columns are intentionally empty until
 * their contents are decided.
 */
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '@/lib/trpc';
import { ladderWindow, expiryLabel, istToday, pickExpiries } from '@/lib/chainLadder';

// NIFTY 50 index on Dhan.
const NIFTY_UNDERLYING = '13';
const NIFTY_SEGMENT = 'IDX_I';

const fmtStrike = (n: number) => n.toLocaleString('en-IN');
const fmtSpot = (n: number) =>
  n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function OptionChainLadder() {
  const expiryQuery = trpc.broker.expiryList.useQuery(
    { underlying: NIFTY_UNDERLYING, exchangeSegment: NIFTY_SEGMENT },
    { staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const expiries = useMemo(
    () => pickExpiries(expiryQuery.data ?? [], istToday()),
    [expiryQuery.data],
  );

  // Default = current week (the nearest expiry); keep the user's pick while it
  // is still in the list, fall back to the nearest when it rolls off.
  const [picked, setPicked] = useState<string>('');
  useEffect(() => {
    if (expiries.length && !expiries.includes(picked)) setPicked(expiries[0]);
  }, [expiries, picked]);

  const chainQuery = trpc.broker.optionChain.useQuery(
    { underlying: NIFTY_UNDERLYING, expiry: picked, exchangeSegment: NIFTY_SEGMENT },
    { enabled: !!picked, refetchInterval: 5000, refetchOnWindowFocus: false },
  );
  const spot = chainQuery.data?.spotPrice ?? 0;
  const { rows, atmStrike } = useMemo(
    () => ladderWindow(chainQuery.data?.rows ?? [], spot),
    [chainQuery.data, spot],
  );

  return (
    <div className="h-full w-full flex flex-col overflow-hidden bg-background">
      {/* Expiry tabs */}
      <div className="flex items-stretch h-8 shrink-0 border-b border-border">
        <span className="px-3 flex items-center text-[0.625rem] font-bold tracking-wider text-info-cyan uppercase">
          Nifty 50
        </span>
        <div className="w-px self-stretch bg-border" />
        {expiries.map((e, i) => {
          const active = e === picked;
          return (
            <button
              key={e}
              onClick={() => setPicked(e)}
              className={`px-3 flex items-center gap-1 text-[0.625rem] tracking-wider tabular-nums border-r border-border transition-colors ${
                active ? 'bg-secondary/60 text-foreground font-bold' : 'text-muted-foreground hover:text-foreground hover:bg-secondary/30'
              }`}
            >
              {expiryLabel(e)}
              {i === 0 && <span className="text-[0.5rem] text-warning-amber uppercase">this week</span>}
            </button>
          );
        })}
      </div>

      {/* Column header: CALLS | strike (spot) | PUTS */}
      <div className="grid grid-cols-[1fr_7rem_1fr] h-7 shrink-0 border-b border-border text-[0.5625rem] tracking-wider uppercase text-muted-foreground">
        <div className="flex items-center justify-center">Calls</div>
        <div className="flex flex-col items-center justify-center border-x border-border leading-tight">
          <span>Strike</span>
          {spot > 0 && <span className="text-foreground tabular-nums normal-case">{fmtSpot(spot)}</span>}
        </div>
        <div className="flex items-center justify-center">Puts</div>
      </div>

      {/* Strike ladder — rows share the height, so it never scrolls */}
      {rows.length > 0 ? (
        <div
          data-testid="chain-ladder"
          className="flex-1 min-h-0 grid"
          style={{ gridTemplateRows: `repeat(${rows.length}, minmax(0, 1fr))` }}
        >
          {rows.map((r) => {
            const atm = r.strike === atmStrike;
            return (
              <div
                key={r.strike}
                data-strike={r.strike}
                data-atm={atm || undefined}
                className={`grid grid-cols-[1fr_7rem_1fr] min-h-0 border-b border-border/30 ${atm ? 'bg-info-cyan/10' : ''}`}
              >
                <div />
                <div
                  className={`flex items-center justify-center border-x border-border/50 text-[0.6875rem] tabular-nums ${
                    atm ? 'font-bold text-info-cyan' : 'text-foreground/80'
                  }`}
                >
                  {fmtStrike(r.strike)}
                </div>
                <div />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-[0.6875rem] text-muted-foreground">
          {expiryQuery.isError || chainQuery.isError
            ? 'Option chain unavailable — is the broker connected?'
            : 'Loading option chain…'}
        </div>
      )}
    </div>
  );
}

export default OptionChainLadder;
