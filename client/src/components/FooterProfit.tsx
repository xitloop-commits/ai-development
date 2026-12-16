/**
 * Bottom-left profit (T201, Partha 2026-12-15) — from the real (Dhan) trades,
 * counted from the journey start (15 Dec 2026), not the old engine:
 *   - every month BEFORE the current one: one box, that month's total;
 *   - the CURRENT month: one box per trading day (today live, incl. open trades).
 * Shown after charges; hover = before charges, charges, trades.
 */
import { useMemo } from 'react';
import { trpc } from '@/lib/trpc';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import { istToday } from '@shared/chainLadder';
import { istDate, type JourneyClose } from '@shared/journey';
import type { LedgerLine } from '@shared/orderLedger';
import { unitsOf } from '@shared/unitsPerQty';
import { todayFromLines } from '@/components/JourneyPanel';

export interface ProfitBox {
  key: string;
  label: string;
  net: number;
  gross: number;
  trades: number;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]}'${ym.slice(2, 4)}`;

/** Pure (tested): past months as totals, the current month day by day. */
export function profitBoxes(
  closes: JourneyClose[],
  today: string,
  live: { net: number; gross: number } = { net: 0, gross: 0 },
): { months: ProfitBox[]; days: ProfitBox[] } {
  const byDay = new Map<string, ProfitBox>();
  for (const c of closes) {
    const d = istDate(c.closedAt);
    const b = byDay.get(d) ?? { key: d, label: '', net: 0, gross: 0, trades: 0 };
    b.net += c.net;
    b.gross += c.profit;
    b.trades += 1;
    byDay.set(d, b);
  }
  // today always shows (live, incl. open trades)
  const t = byDay.get(today) ?? { key: today, label: '', net: 0, gross: 0, trades: 0 };
  t.net += live.net;
  t.gross += live.gross;
  byDay.set(today, t);

  const thisMonth = today.slice(0, 7);
  const months = new Map<string, ProfitBox>();
  const days: ProfitBox[] = [];
  for (const b of Array.from(byDay.values()).sort((a, z) => a.key.localeCompare(z.key))) {
    const ym = b.key.slice(0, 7);
    if (ym === thisMonth) {
      days.push({ ...b, label: `${b.key.slice(8, 10)} ${MONTHS[Number(b.key.slice(5, 7)) - 1]}` });
    } else {
      const m = months.get(ym) ?? { key: ym, label: monthLabel(ym), net: 0, gross: 0, trades: 0 };
      m.net += b.net;
      m.gross += b.gross;
      m.trades += b.trades;
      months.set(ym, m);
    }
  }
  return { months: Array.from(months.values()), days };
}

const rs = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;

export function FooterProfit() {
  const journey = trpc.journey.get.useQuery(undefined, { refetchOnWindowFocus: false, refetchInterval: 60_000 });
  const ledger = trpc.myOrders.ledger.useQuery(undefined, { refetchInterval: 2000, refetchOnWindowFocus: false });
  const lines = (ledger.data?.lines ?? []) as LedgerLine[];
  const openKeys = useMemo(
    () => lines.filter((l) => l.status === 'OPEN').map((l) => `${l.exchange}:${l.securityId}`),
    [lines],
  );
  useTicksVersion(openKeys, 1000);

  const data = journey.data as { closes: JourneyClose[]; today: string } | undefined;
  const today = data?.today ?? istToday();
  const t = todayFromLines(lines, (l) => getTickFromStore(l.exchange, l.securityId)?.ltp ?? null);
  const openGross = lines
    .filter((l) => l.status === 'OPEN')
    .reduce((a, l) => {
      const ltp = getTickFromStore(l.exchange, l.securityId)?.ltp;
      return a + (ltp && ltp > 0 ? (ltp - l.buyPrice) * (l.qty - l.soldQty) * unitsOf(l.contract) : 0);
    }, 0);
  const { months, days } = profitBoxes([...(data?.closes ?? []), ...t.closes], today, { net: t.open.net, gross: openGross });

  // no scrollbars (Partha 2026-12-16): no vertical overflow; sideways still scrolls (wheel / trackpad) with the bar hidden
  return (
    <div data-testid="footer-profit" className="flex items-center gap-3 min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {[...months.map((b) => ({ b, kind: 'month' as const })), ...days.map((b) => ({ b, kind: 'day' as const }))].map(({ b, kind }, i) => (
        <div key={b.key} className="flex items-center gap-3 shrink-0">
          {i > 0 && <div className="w-px self-stretch -my-2 bg-border" />}
          <div
            data-box={kind}
            data-key={b.key}
            className="flex flex-col"
            title={`${b.label}${kind === 'day' && b.key === today ? ' (today, incl. open trades)' : ''}\nBefore charges ${rs(b.gross)}\nCharges ₹${Math.round(b.gross - b.net).toLocaleString('en-IN')}\nAfter charges ${rs(b.net)}\nTrades ${b.trades}`}
          >
            <span className={`text-[0.625rem] tracking-widest uppercase ${b.key === today ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>{b.label}</span>
            <span className={`text-[0.8125rem] font-bold tabular-nums ${b.net > 0 ? 'text-bullish' : b.net < 0 ? 'text-destructive' : 'text-muted-foreground'}`}>
              {rs(b.net)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export default FooterProfit;
