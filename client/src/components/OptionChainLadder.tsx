/**
 * OptionChainLadder — NIFTY 50 option chain for the NewDesk (T199).
 *
 * Expiry tabs (current week + next 5, current week default) over a strike
 * ladder of ATM ± 20 strikes. Strike on the left; each strike is a block of
 * two lines — CE on top, PE below — read left to right. The ladder scrolls
 * (82 lines don't fit a window); it opens centred on ATM, re-centres on an
 * expiry switch, and never jumps while you scroll — the ATM button jumps back.
 * The data area is intentionally empty until its contents are decided.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

  // Centre the ATM block in the scroll area.
  const scrollRef = useRef<HTMLDivElement>(null);
  const centreOnAtm = useCallback(() => {
    const box = scrollRef.current;
    const atm = box?.querySelector<HTMLElement>('[data-atm]');
    if (!box || !atm) return;
    box.scrollTop = atm.offsetTop - box.clientHeight / 2 + atm.offsetHeight / 2;
  }, []);
  // Once per expiry (first load + every switch) — not on refreshes, so the
  // ladder never jumps while you are scrolling.
  const centredFor = useRef('');
  const hasRows = rows.length > 0;
  useEffect(() => {
    if (!hasRows || centredFor.current === picked) return;
    centredFor.current = picked;
    centreOnAtm();
  }, [hasRows, picked, centreOnAtm]);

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
              data-expiry={e}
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
        <div className="flex-1" />
        <button
          onClick={centreOnAtm}
          title="Scroll back to the at-the-money strike"
          className="px-3 flex items-center text-[0.625rem] font-bold tracking-wider text-info-cyan border-l border-border hover:bg-secondary/30 transition-colors"
        >
          ATM
        </button>
      </div>

      {/* Column header: strike (spot) | side | data */}
      <div className="grid grid-cols-[6.5rem_2.5rem_1fr] h-7 shrink-0 border-b border-border text-[0.5625rem] tracking-wider uppercase text-muted-foreground">
        <div className="flex flex-col items-center justify-center border-r border-border leading-tight">
          <span>Strike</span>
          {spot > 0 && <span className="text-foreground tabular-nums normal-case">{fmtSpot(spot)}</span>}
        </div>
        <div className="border-r border-border" />
        <div />
      </div>

      {/* Strike ladder — one block per strike (CE line over PE line); scrolls */}
      {rows.length > 0 ? (
        <div
          ref={scrollRef}
          data-testid="chain-ladder"
          className="relative flex-1 min-h-0 overflow-y-auto"
        >
          {rows.map((r) => {
            const atm = r.strike === atmStrike;
            return (
              <div
                key={r.strike}
                data-strike={r.strike}
                data-atm={atm || undefined}
                className={`grid grid-cols-[6.5rem_2.5rem_1fr] grid-rows-[1.375rem_1.375rem] border-b border-border/70 ${atm ? 'bg-info-cyan/10' : ''}`}
              >
                <div
                  className={`row-span-2 flex items-center justify-center border-r border-border/50 text-[0.6875rem] tabular-nums ${
                    atm ? 'font-bold text-info-cyan' : 'text-foreground/80'
                  }`}
                >
                  {fmtStrike(r.strike)}
                </div>
                {/* CE line — thin soft line separates it from PE */}
                <div className="flex items-center justify-center border-r border-border/50 border-b border-b-border/25 text-[0.5625rem] font-bold tracking-wider text-bullish/80">
                  CE
                </div>
                <div className="border-b border-border/25" />
                {/* PE line */}
                <div className="flex items-center justify-center border-r border-border/50 text-[0.5625rem] font-bold tracking-wider text-bearish/80">
                  PE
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
