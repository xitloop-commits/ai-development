// @vitest-environment jsdom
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
// OI now / at the open: CE 25000 added (80k → 100k), PE 24900 left (200k → 150k); 25100 none.
const OI: Record<string, { oi: number; prevOI: number }> = { '25000': { oi: 100_000, prevOI: 80_000 }, '24900': { oi: 150_000, prevOI: 200_000 } };
const LINES = [
  mk('L1', '25000', 'CE', 100),                     // +1,300 − 25
  mk('L2', '25000', 'CE', 115),                     // −650 (loss)
  mk('L3', '24900', 'PE', 95),                      // PE, profit
  mk('L4', '25000', 'CE', 105),                     // +650, profit
  mk('L5', '25100', 'CE', 95),                      // loss
  mk('L6', '25000', 'CE', 90, { status: 'CLOSED', soldQty: 2 * LOT, sellPrice: 100, closedAt: Date.UTC(2026, 11, 9, 4, 30), sellCharges: 30 }),
];
// A past day: one line sold that day, one still open (carried over).
const PAST = [
  mk('P1', '25000', 'CE', 100, { status: 'CLOSED', soldQty: 2 * LOT, sellPrice: 120, closedAt: Date.UTC(2026, 11, 8, 5, 0), sellCharges: 30 }),
  mk('P2', '24900', 'PE', 95),
];
const ORIGINAL = [...LINES];
const sent: string[][] = [];

vi.mock('@/lib/trpc', () => ({
  trpc: {
    myOrders: {
      days: { useQuery: () => ({ data: ['2026-12-10', '2026-12-09'] }) },
      ledger: {
        useQuery: (input?: { day?: string }) => ({
          data: { lines: input?.day ? PAST : LINES, unmatchedSellQty: 0 },
          isLoading: false, isError: false, refetch: () => {},
        }),
      },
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
  getTickFromStore: (ex: string, id: string) =>
    LTP[`${ex}:${id}`] ? { ltp: LTP[`${ex}:${id}`], ...(OI[id] ?? { oi: 0, prevOI: 0 }) } : undefined,
}));
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {}, message: () => {} } }));

const ticked = (c: HTMLElement) => Array.from(c.querySelectorAll('[data-ticked]')).map((e) => e.getAttribute('data-line'));

beforeEach(() => { sent.length = 0; });

describe('My orders screen', () => {
  it('shows every order on its own line, grouped by contract (groups in first-order order), lines in the order placed; closed lines stay', () => {
    const { container } = render(<MyOrders />);
    const rows = Array.from(container.querySelectorAll('[data-line]'));
    expect(Array.from(container.querySelectorAll('[data-summary]')).map((r) => r.getAttribute('data-summary'))).toEqual(['25000', '24900', '25100']);
    expect(rows.map((r) => r.getAttribute('data-line'))).toEqual(['L1', 'L2', 'L4', 'L6', 'L3', 'L5']);
    expect(rows[0].querySelector('[data-price]')!.textContent).toBe('₹110.00'); // live price
    expect(rows[0].querySelector('[data-price]')!.getAttribute('title')).toContain('Bought ₹100.00'); // bought on hover
    expect(rows[0].textContent).toContain('+₹1,300'); // profit
    expect(rows[0].textContent).toContain('+₹1,275'); // net after ₹25 charges
    const l6 = container.querySelector('[data-line="L6"]')!;
    expect(l6.getAttribute('data-status')).toBe('CLOSED');
    expect(l6.querySelector('[data-price]')!.textContent).toBe('₹100.00'); // sold price
    expect(l6.querySelector('button')).toBeNull(); // no Exit on a closed line
  });

  it('Invested = buy price × quantity; Profit % = profit ÷ invested, before charges', () => {
    const { container } = render(<MyOrders />);
    const row = container.querySelector('[data-line="L1"]')!;
    expect(row.querySelector('[data-invested]')!.textContent).toBe('₹13,000'); // 100 × 130
    expect(row.querySelector('[data-pct]')!.textContent).toBe('+10.00%');     // 1,300 ÷ 13,000
    const bar = screen.getByTestId('my-orders').children[1].textContent!;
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
    expect(ticked(container)).toEqual(['L1', 'L4', 'L3']); // screen order: CE 25000 group, then PE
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
    const bar = screen.getByTestId('my-orders').children[1].textContent!;
    expect(bar).toContain('Open 5');
    expect(bar).toContain('Closed 1');
    expect(bar).toContain('Booked +₹1,300'); // L6: (100 − 90) × 130
  });

  it('group summary row: invested, profit % (before charges) and net across all lines of the contract', () => {
    const { container } = render(<MyOrders />);
    const sum = container.querySelector('[data-summary="25000"]')!;
    // L1 13,000 + L2 14,950 + L4 13,650 + L6 11,700 = 53,300
    expect(sum.querySelector('[data-group-invested]')!.textContent).toBe('₹53,300');
    // profit 1,300 − 650 + 650 + 1,300 = 2,600 → 4.88%; charges 25×3 + 55 = 130 → net 2,470
    expect(sum.querySelector('[data-group-pct]')!.textContent).toBe('+4.88%');
    expect(sum.querySelector('[data-group-net]')!.textContent).toBe('+₹2,470');
  });

  it('group tick box ticks / unticks every OPEN line of that contract', () => {
    const { container } = render(<MyOrders />);
    fireEvent.click(screen.getByTestId('tick-group-25000'));
    expect(ticked(container)).toEqual(['L1', 'L2', 'L4']); // not L6 (closed)
    fireEvent.click(screen.getByTestId('tick-group-25000'));
    expect(ticked(container)).toEqual([]);
  });

  it('day tabs: today first and live; a past day is read-only and shows STILL OPEN', () => {
    const { container } = render(<MyOrders />);
    const tabs = Array.from(container.querySelectorAll('[data-day]')).map((t) => t.getAttribute('data-day'));
    expect(tabs).toEqual(['2026-12-10', '2026-12-09']);
    expect(screen.getByTestId('auto-tick')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-day="2026-12-09"]')!);
    // P1's contract is fully sold → starts collapsed (summary row only, dimmed)
    expect(Array.from(container.querySelectorAll('[data-line]')).map((r) => r.getAttribute('data-line'))).toEqual(['P2']);
    expect(container.querySelector('[data-summary="25000"]')!.className).toContain(':grayscale'); // numbers greyed, not the OI bar
    fireEvent.click(screen.getByTestId('collapse-25000')); // user opens it
    expect(Array.from(container.querySelectorAll('[data-line]')).map((r) => r.getAttribute('data-line'))).toEqual(['P1', 'P2']);
    const p2 = container.querySelector('[data-line="P2"]')!;
    expect(p2.textContent).toContain('STILL OPEN');
    expect(p2.querySelector('button')).toBeNull();          // no Exit on a past day
    expect(container.querySelector('input[type="checkbox"]')).toBeNull(); // no ticks
    expect(screen.queryByTestId('exit-selected')).toBeNull();
    expect(screen.queryByTestId('auto-tick')).toBeNull();
    fireEvent.click(container.querySelector('[data-day="2026-12-10"]')!); // back to today = live again
    expect(screen.getByTestId('exit-L4')).toBeTruthy();
  });

  it('Points = price move per unit (now or sold − bought); group shows average points weighted by qty', () => {
    const { container } = render(<MyOrders />);
    const p = (id: string) => container.querySelector(`[data-line="${id}"] [data-points]`)!.textContent;
    expect(p('L1')).toBe('+10.00');  // 110 − 100
    expect(p('L2')).toBe('−5.00');   // 110 − 115
    expect(p('L6')).toBe('+10.00');  // sold 100 − 90
    // CE 25000: profit 2,600 ÷ 520 units = +5.00
    expect(container.querySelector('[data-summary="25000"] [data-group-points]')!.textContent).toBe('+5.00');
  });

  it('sold lines are dimmed and greyed; open lines are not', () => {
    const { container } = render(<MyOrders />);
    const cls = (id: string) => container.querySelector(`[data-line="${id}"]`)!.className;
    expect(cls('L6')).toContain('opacity-35');
    expect(cls('L6')).toContain('grayscale');
    expect(cls('L1')).not.toContain('opacity-35');
    // CE 25000 still has open lines → its summary row is not dimmed
    expect(container.querySelector('[data-summary="25000"]')!.className).not.toContain('grayscale');
  });

  it('columns: no Bought / Charges / Status; "Now / Sold" is called Price', () => {
    render(<MyOrders />);
    expect(screen.getByText('Price')).toBeTruthy();
    for (const gone of ['Bought', 'Status', 'Now / Sold']) expect(screen.queryByText(gone)).toBeNull();
    // "Charges" survives only as the day total in the top bar, not as a column heading
    expect(screen.getAllByText('Charges')).toHaveLength(1);
  });

  it('OI bar behind each contract summary: calls from the left, puts from the right, scaled to the biggest OI', () => {
    const { container } = render(<MyOrders />);
    const ce = container.querySelector('[data-summary="25000"] [data-oi-bar]') as HTMLElement;
    const pe = container.querySelector('[data-summary="24900"] [data-oi-bar]') as HTMLElement;
    expect(ce.getAttribute('data-oi-bar')).toBe('ce');
    expect(pe.getAttribute('data-oi-bar')).toBe('pe');
    // scale = 200k (PE opening OI). CE: held 80k = 40%, added 20k = 10% from the left.
    const ceHeld = ce.querySelector('[data-oi-held]') as HTMLElement;
    expect(ceHeld.style.left).toBe('0px');
    expect(ceHeld.style.width).toBe('40%');
    const ceChg = ce.querySelector('[data-oi-change]') as HTMLElement;
    expect(ceChg.getAttribute('data-oi-change')).toBe('added');
    expect(ceChg.style.left).toBe('40%');
    expect(ceChg.style.width).toBe('10%');
    // PE: held 150k = 75% from the RIGHT, 50k left today = 25%.
    const peHeld = pe.querySelector('[data-oi-held]') as HTMLElement;
    expect(peHeld.style.right).toBe('0px');
    expect(peHeld.style.width).toBe('75%');
    expect((pe.querySelector('[data-oi-change]') as HTMLElement).getAttribute('data-oi-change')).toBe('left');
    // no OI → no bar; hover shows the numbers
    expect(container.querySelector('[data-summary="25100"] [data-oi-bar]')).toBeNull();
    expect(container.querySelector('[data-summary="25000"]')!.getAttribute('title')).toBe('OI 1.0 L · +20.0 K today (+25%)');
  });

  it('OI bar also shows for a fully-sold contract (bar not greyed)', () => {
    const sold = LINES.map((l) => (l.securityId === '24900' ? { ...l, status: 'CLOSED', soldQty: l.qty, sellPrice: 100, closedAt: Date.UTC(2026, 11, 9, 5) } : l));
    LINES.splice(0, LINES.length, ...sold);
    try {
      const { container } = render(<MyOrders />);
      const row = container.querySelector('[data-summary="24900"]')!;
      expect(row.querySelector('[data-oi-bar="pe"]')).not.toBeNull();
      expect(row.className).not.toMatch(/(^|\s)grayscale/); // only the numbers are greyed
    } finally {
      LINES.splice(0, LINES.length, ...ORIGINAL);
    }
  });
});
