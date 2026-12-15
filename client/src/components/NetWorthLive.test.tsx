// @vitest-environment jsdom
/**
 * T201 — footer net worth from the real account, Partha 2026-12-15.
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { NetWorthLive, netWorthParts } from './NetWorthLive';
import type { LedgerLine } from '@shared/orderLedger';

const line = (id: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, securityId: id, exchange: 'NSE_FNO', productType: 'INTRADAY',
  contract: { label: id, underlying: 'NIFTY', strike: 25900, optionType: 'CE', expiry: '2026-12-22', lotSize: 65 },
  qty: 130, buyPrice: 100, buyTime: 1, soldQty: 0, sellPrice: null, closedAt: null, status: 'OPEN',
  buyCharges: 0, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});
// A: open 130 @100, now 110 → deployed 13,000, open +1,300. B: closed — ignored.
const LINES = [line('A'), line('B', { status: 'CLOSED', soldQty: 130, sellPrice: 90, closedAt: 5 })];
const LTP: Record<string, number> = { A: 110 };

vi.mock('@/lib/trpc', () => ({
  trpc: {
    myOrders: { ledger: { useQuery: () => ({ data: { lines: LINES } }) } },
    broker: { margin: { useQuery: () => ({ data: { available: 50_000 }, refetch: vi.fn() }) } },
  },
}));
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => 0,
  getTickFromStore: (_ex: string, id: string) => (LTP[id] ? { ltp: LTP[id] } : undefined),
}));

describe('net worth (footer)', () => {
  it('= Dhan available + deployed in open trades + open profit', () => {
    expect(netWorthParts(50_000, LINES, (l) => LTP[l.id] ?? null)).toEqual({
      available: 50_000, deployed: 13_000, openProfit: 1_300, netWorth: 64_300,
    });
    // no price yet → counted at its buy price (no profit)
    expect(netWorthParts(50_000, LINES, () => null).netWorth).toBe(63_000);
  });

  it('shows the total bottom right, with the parts on hover', () => {
    const { getByTestId, container } = render(<NetWorthLive />);
    expect(container.querySelector('[data-net-worth]')!.textContent).toBe('₹64,300+₹1,300 open');
    expect(getByTestId('net-worth').getAttribute('title')).toBe(
      'Dhan available ₹50,000\nDeployed in open trades ₹13,000\nOpen profit +₹1,300',
    );
  });
});
