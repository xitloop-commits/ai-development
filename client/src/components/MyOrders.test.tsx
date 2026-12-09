/**
 * T200 — "My orders" screen behaviours agreed with Partha 2026-12-09.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MyOrders } from './MyOrders';

const LOT = 65;
const mk = (id: string, sec: string, opt: 'CE' | 'PE', buy: number, extra: any = {}) => ({
  id, securityId: sec, exchange: 'NSE_FNO', productType: 'INTRADAY',
  contract: { label: `NIFTY ${sec} ${opt}`, underlying: 'NIFTY', strike: 25000, optionType: opt, expiry: '2026-12-15', lotSize: LOT },
  qty: 2 * LOT, buyPrice: buy, buyTime: Date.UTC(2026, 11, 9, 4, 0, Number(id.slice(1))), soldQty: 0, sellPrice: null,
  closedAt: null, status: 'OPEN', buyCharges: 25, sellCharges: 0, chargesBreakdown: [{ name: 'Brokerage', amount: 20 }],
  ...extra,
});
// Live price: CE 25000 = 110, CE 25100 = 90, PE = 100.
const LTP: Record<string, number> = { 'NSE_FNO:25000': 110, 'NSE_FNO:25100': 90, 'NSE_FNO:24900': 100 };
const LINES = [
  mk('L1', '25000', 'CE', 100),                     // +1,300 − 25
  mk('L2', '25000', 'CE', 115),                     // −650 (loss)
  mk('L3', '24900', 'PE', 95),                      // PE, profit
  mk('L4', '25000', 'CE', 105),                     // +650, profit
  mk('L5', '25100', 'CE', 95),                      // loss
  mk('L6', '25000', 'CE', 90, { status: 'CLOSED', soldQty: 2 * LOT, sellPrice: 100, closedAt: Date.UTC(2026, 11, 9, 4, 30), sellCharges: 30 }),
];
const sent: string[][] = [];

vi.mock('@/lib/trpc', () => ({
  trpc: {
    myOrders: {
      ledger: { useQuery: () => ({ data: { lines: LINES, unmatchedSellQty: 0 }, isLoading: false, isError: false, refetch: () => {} }) },
      exitLines: {
        useMutation: () => ({
          mutateAsync: async ({ lineIds }: { lineIds: string[] }) => {
            sent.push(lineIds);
            return { sent: [{ contract: 'x', qty: 1, lines: lineIds.length, orderId: 'S1' }], engineExits: [], failed: [], skipped: [] };
          },
        }),
      },
    },
  },
}));
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => 0,
  getTickFromStore: (ex: string, id: string) => (LTP[`${ex}:${id}`] ? { ltp: LTP[`${ex}:${id}`] } : undefined),
}));
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {}, message: () => {} } }));

const ticked = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-ticked]')).map((e) => e.getAttribute('data-line'));

beforeEach(() => { sent.length = 0; });

describe('My orders screen', () => {
  it('shows every order on its own line, in order, with its own numbers; closed lines stay', () => {
    const { container } = render(<MyOrders />);
    const rows = Array.from(container.querySelectorAll('[data-line]'));
    expect(rows.map((r) => r.getAttribute('data-line'))).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
    expect(rows[0].textContent).toContain('₹100.00'); // bought
    expect(rows[0].textContent).toContain('₹110.00'); // now
    expect(rows[0].textContent).toContain('+₹1,300'); // profit
    expect(rows[0].textContent).toContain('+₹1,275'); // net after ₹25 charges
    expect(rows[5].getAttribute('data-status')).toBe('CLOSED');
    expect(rows[5].textContent).toContain('CLOSED');
    expect(rows[5].querySelector('button')).toBeNull(); // no Exit on a closed line
  });

  it('Invested = buy price × quantity; Profit % = profit ÷ invested, before charges', () => {
    const { container } = render(<MyOrders />);
    const row = container.querySelector('[data-line="L1"]')!;
    expect(row.querySelector('[data-invested]')!.textContent).toBe('₹13,000'); // 100 × 130
    expect(row.querySelector('[data-pct]')!.textContent).toBe('+10.00%');     // 1,300 ÷ 13,000
    const bar = screen.getByTestId('my-orders').firstElementChild!.textContent!;
    // Open: L1 13,000 + L2 14,950 + L3 12,350 + L4 13,650 + L5 12,350 = 66,300
    expect(bar).toContain('Invested (open) ₹66,300');
  });

  it('Avg (strike) = average buy of the OPEN lines of that strike; closed lines show —', () => {
    const { container } = render(<MyOrders />);
    const avg = (id: string) => container.querySelector(`[data-line="${id}"] [data-avg]`)!.textContent;
    // CE 25000 open: L1 100, L2 115, L4 105 (2 lots each) → 106.67; L6 is closed.
    expect(avg('L1')).toBe('₹106.67');
    expect(avg('L4')).toBe('₹106.67');
    expect(avg('L3')).toBe('₹95.00'); // only open PE line
    expect(avg('L6')).toBe('—');
  });

  it('clicking a line ticks it + later same-side lines not in loss', () => {
    const { container } = render(<MyOrders />);
    fireEvent.click(container.querySelector('[data-line="L2"]')!);
    expect(ticked(container)).toEqual(['L2', 'L4']); // not L3 (PE), not L5 (loss), not L6 (closed)
    fireEvent.click(container.querySelector('[data-line="L4"]')!); // click again = untick that one
    expect(ticked(container)).toEqual(['L2']);
  });

  it('auto-tick winners: off by default; on = lines with net > 0; hand untick sticks', () => {
    const { container } = render(<MyOrders />);
    expect(ticked(container)).toEqual([]);
    fireEvent.click(screen.getByTestId('auto-tick'));
    expect(ticked(container)).toEqual(['L1', 'L3', 'L4']);
    fireEvent.click(container.querySelector('[data-line="L3"]')!);
    expect(ticked(container)).toEqual(['L1', 'L4']);
  });

  it('Exit on a line sells that line at once (no confirm)', async () => {
    render(<MyOrders />);
    fireEvent.click(screen.getByTestId('exit-L4'));
    await waitFor(() => expect(sent).toEqual([['L4']]));
  });

  it('Exit selected sends every ticked line in one click', async () => {
    const { container } = render(<MyOrders />);
    fireEvent.click(container.querySelector('[data-line="L2"]')!);
    expect(screen.getByTestId('exit-selected').textContent).toContain('Exit selected (2)');
    fireEvent.click(screen.getByTestId('exit-selected'));
    await waitFor(() => expect(sent).toEqual([['L2', 'L4']]));
  });

  it("top line shows today's totals", () => {
    render(<MyOrders />);
    const bar = screen.getByTestId('my-orders').firstElementChild!.textContent!;
    expect(bar).toContain('Open 5');
    expect(bar).toContain('Closed 1');
    expect(bar).toContain('Booked +₹1,300'); // L6: (100 − 90) × 130
  });
});
