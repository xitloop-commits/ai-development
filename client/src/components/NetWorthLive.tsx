/**
 * Net worth — bottom right of the footer (T201, Partha 2026-12-15).
 *
 * Worked out from the REAL account, not the old engine pools:
 *   net worth = Dhan available balance + capital deployed in open trades
 *               (buy price × open qty) + open profit (at live prices).
 * The balance is re-read from Dhan whenever a trade opens or closes (else a
 * fresh buy would be counted twice: still in "available" and in "deployed").
 */
import { useEffect, useMemo, useRef } from 'react';
import { trpc } from '@/lib/trpc';
import { useFeedSubscriptions, type SubscribeInstrument } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import type { LedgerLine } from '@shared/orderLedger';
import { unitsOf } from '@shared/unitsPerQty';

export interface NetWorthParts {
  available: number;
  deployed: number;
  openProfit: number;
  netWorth: number;
}

/** Pure (tested). Open profit is before charges; an open line with no price yet counts at its buy price. */
export function netWorthParts(available: number, lines: LedgerLine[], ltpOf: (l: LedgerLine) => number | null): NetWorthParts {
  let deployed = 0;
  let openProfit = 0;
  for (const l of lines) {
    if (l.status !== 'OPEN') continue;
    const q = (l.qty - l.soldQty) * unitsOf(l.contract); // MCX lots → units
    if (!(q > 0)) continue;
    deployed += l.buyPrice * q;
    const ltp = ltpOf(l);
    if (ltp != null && ltp > 0) openProfit += (ltp - l.buyPrice) * q;
  }
  return { available, deployed, openProfit, netWorth: available + deployed + openProfit };
}

const rs = (n: number) => `${n < 0 ? '−' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;

export function NetWorthLive() {
  const ledger = trpc.myOrders.ledger.useQuery(undefined, { refetchInterval: 2000, refetchOnWindowFocus: false });
  const lines = (ledger.data?.lines ?? []) as LedgerLine[];
  const margin = trpc.broker.margin.useQuery({ channel: 'live' }, { refetchOnWindowFocus: false, staleTime: Infinity });

  // Re-read the balance when a trade opens or closes.
  const sig = `${lines.filter((l) => l.status === 'OPEN').length}/${lines.filter((l) => l.status === 'CLOSED').length}`;
  const lastSig = useRef(sig);
  useEffect(() => {
    if (sig !== lastSig.current) void margin.refetch();
    lastSig.current = sig;
  }, [sig, margin]);

  // Live prices of open trades (the footer shows on every page).
  const openKeys = useMemo(
    () => lines.filter((l) => l.status === 'OPEN').map((l) => `${l.exchange}:${l.securityId}`).sort(),
    [lines],
  );
  const keySig = openKeys.join(',');
  const subs = useMemo<SubscribeInstrument[]>(
    () => (keySig ? keySig.split(',') : []).map((k) => {
      const [exchange, securityId] = k.split(':');
      return { exchange, securityId, mode: 'full' as const };
    }),
    [keySig],
  );
  useFeedSubscriptions(subs);
  useTicksVersion(openKeys, 1000);

  const available = margin.data?.available;
  const p = netWorthParts(available ?? 0, lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  return (
    <div
      data-testid="net-worth"
      className="flex flex-col items-end shrink-0"
      title={[
        `Dhan available ${rs(p.available)}`,
        `Deployed in open trades ${rs(p.deployed)}`,
        `Open profit ${p.openProfit >= 0 ? '+' : ''}${rs(p.openProfit)}`,
      ].join('\n')}
    >
      <span className="text-[0.625rem] text-muted-foreground tracking-widest uppercase flex items-center gap-1">
        Net Worth
        <span className="px-1 rounded text-[0.5rem] font-bold leading-tight bg-bullish/20 text-bullish">LIVE</span>
      </span>
      <span data-net-worth className="text-sm font-bold tabular-nums text-foreground">
        {available == null ? '—' : rs(p.netWorth)}
        {p.openProfit !== 0 && (
          <span className={`ml-1 text-xs ${p.openProfit > 0 ? 'text-bullish' : 'text-loss-red'}`}>
            {p.openProfit > 0 ? '+' : ''}{rs(p.openProfit)} open
          </span>
        )}
      </span>
    </div>
  );
}

export default NetWorthLive;
