// @vitest-environment jsdom
/**
 * T201 step 3 — 250-day journey column, Partha 2026-12-15.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { JourneyPanel, todayFromLines, dateSummaries, rs } from './JourneyPanel';
import { useJourneyDay, useJourneyDone } from '@/lib/journeyDay';
import { renderHook, waitFor } from '@testing-library/react';
import type { JourneyRow } from '@shared/journey';
import type { LedgerLine } from '@shared/orderLedger';

const T0 = Date.UTC(2026, 11, 15, 4, 30); // 10:00 IST 15 Dec
const line = (id: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, securityId: id, exchange: 'NSE_FNO', productType: 'INTRADAY',
  contract: { label: id, underlying: 'NIFTY', strike: 25900, optionType: 'CE', expiry: '2026-12-22', lotSize: 65 },
  qty: 65, buyPrice: 100, buyTime: T0, soldQty: 0, sellPrice: null, closedAt: null, status: 'OPEN',
  buyCharges: 0, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});

const setRates = vi.fn(async () => ({}));
const setAutoExit = vi.fn(async () => ({}));
const DATA = {
  config: { startDate: '2026-12-15', startCapital: 54_000, rates: [{ from: '2026-12-15', targetPct: 5, reservePct: 0 }], fundAdds: [] },
  closes: [],
  holidays: ['2026-12-25'],
  today: '2026-12-15',
};
vi.mock('sonner', () => ({ toast: { message: vi.fn(), success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/trpc', () => ({
  trpc: {
    journey: {
      get: { useQuery: () => ({ data: DATA, refetch: vi.fn() }) },
      setRates: { useMutation: () => ({ mutateAsync: setRates }) },
      setAutoExit: { useMutation: () => ({ mutateAsync: setAutoExit, isPending: false }) },
    },
  },
}));
const LTP: Record<string, number> = { B: 110 };
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => 0,
  getTickFromStore: (_ex: string, id: string) => (LTP[id] ? { ltp: LTP[id] } : undefined),
}));

beforeEach(() => setRates.mockClear());

// A closed +₹1,300 (100 → 120 × 65); B open at 110 → +₹650
const LINES = [
  line('A', { status: 'CLOSED', soldQty: 65, sellPrice: 120, closedAt: T0 + 60_000 }),
  line('B', { buyTime: T0 + 120_000 }),
];

describe('journey column', () => {
  it('today = closed trades + live open trades', () => {
    const t = todayFromLines(LINES, (l) => LTP[l.id] ?? null);
    expect(t.closes).toEqual([{ buyTime: T0, closedAt: T0 + 60_000, net: 1_300, profit: 1_300 }]);
    expect(t.open).toEqual({ net: 650, count: 1 });
  });

  it('one simple bar: just Day 1 (no of 250 / date / days left), profit after charges / target on the bar; rest on hover', () => {
    const { container } = render(<JourneyPanel lines={LINES} />);
    expect(container.querySelector('[data-day]')).toBeNull();          // "Day N" lives in the top bar now
    expect(container.querySelector('[data-remaining]')).toBeNull();
    const bar = container.querySelector('[data-progress]')!;
    expect(container.querySelector('[data-mark-zero]')).toBeNull();
    expect(container.querySelector('[data-mark-target]')!.textContent).toBe('₹2,700');
    // profit below the bar at the fill edge; amount still needed above the bar, right end (no "to go" word)
    const profit = container.querySelector('[data-mark-profit]') as HTMLElement;
    expect(profit.textContent).toBe('+₹1,950');
    expect(profit.className).toContain('bottom-0');
    expect(profit.getAttribute('data-at')).toBe('72.22');
    const needed = container.querySelector('[data-mark-needed]') as HTMLElement;
    expect(needed.textContent).toBe('₹750');
    expect(needed.className).toContain('top-0');
    expect(needed.className).toContain('right-0');
    expect(bar.getAttribute('data-progress')).toBe('72');
    expect(bar.getAttribute('data-status')).toBe('in_progress');
    expect(bar.getAttribute('title')).toContain('Capital ₹54,000');
    expect(bar.getAttribute('title')).toContain('Still needed ₹750');
    expect(container.querySelector('[data-capital]')).toBeNull(); // no more rows
  });

  it('the 250-day table is always shown under the bar, today highlighted', () => {
    const { container } = render(<JourneyPanel lines={[]} />);
    expect(container.querySelector('[data-testid="journey-expand"]')).toBeNull();
    const rows = container.querySelectorAll('[data-grid-row]');
    expect(rows).toHaveLength(250);
    expect(rows[0].getAttribute('data-row-status')).toBe('current');
    expect(rows[0].className).toContain('bg-yellow-400');
    expect(rows[0].className).toContain('text-foreground/60');           // today softer too
    expect(rows[0].className).toContain('[&>span]:border-white/[0.06]');   // very light cell borders everywhere
    expect(container.querySelector('[data-grid-head]')!.className).toContain('[&>span]:border-r');
  });

  it('"Day N" is handed to the top bar (and cleared when the column closes); no ⚙ here', async () => {
    const hook = renderHook(() => useJourneyDay());
    const done = renderHook(() => useJourneyDone());
    const { queryByTestId, unmount } = render(<JourneyPanel lines={[]} />);
    await waitFor(() => expect(hook.result.current).toBe(1));
    expect(done.result.current).toBe(0);                               // top bar: 250 − 0 = 250 left
    expect(queryByTestId('journey-gear')).toBeNull();
    unmount();
    await waitFor(() => expect(hook.result.current).toBeNull());
  });

  it('done days show the old trade-plan icons; Day 250 shows 🏁', () => {
    const lines = [line('A', { status: 'CLOSED', soldQty: 65, sellPrice: 186, closedAt: T0 + 60_000 })];
    const { container } = render(<JourneyPanel lines={lines} />);
    const first = container.querySelector('[data-grid-row="1"] [data-rating]')!;
    expect(['👍', '💰', '🏆', '👑']).toContain(first.textContent);
    expect(first.getAttribute('title')).toBeTruthy();
    expect(container.querySelector('[data-grid-row="2"] [data-rating]')!.textContent).toBe('🎁');
    expect(container.querySelector('[data-grid-row="250"] [data-rating]')!.textContent).toBe('🏁');
    expect(container.querySelector('[data-grid-row="1"]')!.className).toContain('text-foreground/60');   // completed days dimmed
  });

  it('table has a target % column and a profit % (of capital) column', () => {
    const lines = [line('A', { status: 'CLOSED', soldQty: 65, sellPrice: 186, closedAt: T0 + 60_000 })];
    const { container } = render(<JourneyPanel lines={lines} />);
    const heads = Array.from(container.querySelectorAll('[data-col]')).map((h) => h.textContent);
    expect(heads).toEqual(['Day', 'Date', 'Capital', '%', 'Target', 'Profit', '%', 'Needed', 'Reserve', 'Status']);
    const day1 = container.querySelector('[data-grid-row="1"]')!;
    expect(day1.querySelector('[data-target-pct]')!.textContent).toBe('5%');
    // the 1 trade (+5,590 after charges) completed Day 1 and filled gift Day 2 → its whole % sits on Day 1
    const pct1 = Number(day1.querySelector('[data-profit-pct]')!.textContent!.replace('%', ''));
    expect(pct1).toBeGreaterThan(10);
    expect(container.querySelector('[data-grid-row="2"] [data-profit-pct]')!.textContent).toBe('');   // gift: no %
    expect(container.querySelector('[data-grid-row="250"] [data-profit-pct]')!.textContent).toBe('');  // future: blank
  });

  it('a summary row closes each completed date and today: profit, % of start capital, reserve', () => {
    const lines = [line('A', { status: 'CLOSED', soldQty: 65, sellPrice: 186, closedAt: T0 + 60_000 })];
    const { container } = render(<JourneyPanel lines={lines} />);
    const sums = container.querySelectorAll('[data-date-summary]');
    expect(sums).toHaveLength(1);                                   // Days 1–3 all on 15/12 → one total, after today's row
    const sum = sums[0];
    expect(sum.previousElementSibling!.getAttribute('data-grid-row')).toBe('3');
    expect(sum.textContent).not.toContain('total');                // no left label (Partha 2026-12-15); date on hover
    expect(sum.getAttribute('title')).toBe('15/12/26 total');
    expect(sum.className).toContain(sum.getAttribute('data-tone') === 'loss' ? 'bg-red-950' : 'bg-green-950');   // dark green / red
    expect(sum.className).toContain('text-white/60');                  // softer text
    expect(sum.className).toContain('border-y');                       // row border
    expect(sum.querySelectorAll('[data-sum-cell]')).toHaveLength(10);  // one bordered cell per column
    const bordered = Array.from(sum.querySelectorAll('[data-sum-cell]')).map((c) => c.className.includes('border-r'));
    expect(bordered).toEqual([false, false, false, false, false, true, true, false, true, false]);   // only Profit, %, Reserve
    expect(sum.querySelector('[data-sum-profit]')!.textContent).toMatch(/^₹[\d,]+$/);
    expect(container.querySelectorAll('[data-grid-row]')).toHaveLength(250);   // summary rows don't count as days
  });

  it('dateSummaries: real profit per date ÷ that date\'s start capital; reserve at the date\'s end', () => {
    const row = (day: number, date: string, status: JourneyRow['status'], capital: number, reserve: number): JourneyRow =>
      ({ day, date, capital, targetPct: 5, target: capital * 0.05, profit: 0, stillNeeded: 0, reserve, status });
    const rows = [row(1, '2026-12-15', 'done', 54_000, 100), row(2, '2026-12-15', 'gift', 56_000, 200),
      row(3, '2026-12-16', 'current', 58_000, 200), row(4, '2026-12-17', 'future', 60_000, 300)];
    const at = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), 5);
    const closes = [{ buyTime: at('2026-12-15'), closedAt: at('2026-12-15'), net: 5_400, profit: 0 },
      { buyTime: at('2026-12-16'), closedAt: at('2026-12-16'), net: -580, profit: 0 }];
    const m = dateSummaries(rows, closes, '2026-12-16', 1_160);
    expect(Array.from(m.keys())).toEqual([1, 2]);                          // after Day 2 (15/12) and Day 3 (today); none for future
    expect(m.get(1)).toMatchObject({ date: '2026-12-15', profit: 5_400, pct: 10, reserve: 200 });
    expect(m.get(2)).toMatchObject({ date: '2026-12-16', profit: 580, pct: 1, reserve: 200 });   // −580 closed + 1,160 open
  });

  it('amounts of ₹1 crore and above use the short form ₹1.23Cr', () => {
    expect(rs(99_99_999)).toBe('₹99,99,999');
    expect(rs(1_23_45_678)).toBe('₹1.23Cr');
    expect(rs(-2_50_00_000)).toBe('−₹2.50Cr');
    expect(rs(2_00_00_000)).toBe('₹2Cr');                        // .00 dropped
    expect(rs(3_00_40_000)).toBe('₹3Cr');
  });

  it('the table shows each date only once', () => {
    // 2 × target booked today → Day 1 + Day 2 done on 15/12, Day 3 current on 15/12
    const lines = [line('A', { status: 'CLOSED', soldQty: 65, sellPrice: 186, closedAt: T0 + 60_000 })];
    const { container } = render(<JourneyPanel lines={lines} />);
    const dates = Array.from(container.querySelectorAll('[data-grid-row] [data-date]')).slice(0, 4).map((d) => d.textContent);
    expect(dates).toEqual(['15/12/26', '', '', '16/12/26']);
  });

});
