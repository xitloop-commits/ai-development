// @vitest-environment jsdom
/**
 * Monthly needs + loan targets (Partha 2026-12-16). Made-up figures only —
 * the real ones are personal and live only in the local database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { NeedsPanel } from './NeedsPanel';
import { needsModel, jewelClosing, emisLeft, moveJewel, istDate, type NeedsConfig } from '@shared/needs';
import { reserveByDate, replayJourney } from '@shared/journey';

const at = (date: string) => Date.parse(`${date}T06:00:00Z`);   // 11:30 IST that day
const inc = (date: string, amount: number) => ({ date, amount });

const CFG: NeedsConfig = {
  startDate: '2026-11-01',
  items: [
    { id: 'home', name: 'Home', kind: 'expense', amount: 6000 },
    { id: 'l1', name: 'Loan A', kind: 'emi', amount: 4000, outstanding: 100_000, ratePct: 12 },
    { id: 'l2', name: 'Loan B', kind: 'emi', amount: 1000, outstanding: 100_000, ratePct: 12, interestOnly: true },
  ],
  jewels: [
    { id: 'small', name: 'Small', principal: 5000 },
    { id: 'big', name: 'Big', principal: 20_000, ratePct: 10, takenOn: '2026-01-01' },
  ],
};

describe('needsModel', () => {
  it('this month pays the need first; only the extra goes to the jewel loans, in order', () => {
    const m = needsModel(CFG, [inc('2026-12-02', 10_000), inc('2026-12-09', 8000)], '2026-12-16');
    expect(m.need).toBe(11_000);
    expect(m.monthIn).toBe(18_000);
    expect(m.monthCovered).toBe(11_000);
    expect(m.pot).toBe(7000);
    expect(m.jewels[0]).toMatchObject({ id: 'small', covered: 5000, done: true });
    expect(m.jewels[1]).toMatchObject({ id: 'big', covered: 2000, done: false });
  });

  it('a finished short month takes its shortfall from the pot; the current month only adds', () => {
    const incomes = [
      inc('2026-10-20', 99_000),   // before the start → ignored
      inc('2026-11-05', 4000),     // Nov: 7,000 short, pot was 0 → stays 0
      inc('2026-12-03', 5000),     // Dec (current): short → adds nothing
    ];
    const m = needsModel(CFG, incomes, '2026-12-16');
    expect(m.pot).toBe(0);
    expect(m.monthIn).toBe(5000);
  });

  it('a good finished month fills the pot; a later short month takes from it', () => {
    const m = needsModel({ ...CFG, startDate: '2026-10-01' },
      [inc('2026-10-10', 20_000), inc('2026-11-10', 8000)], '2026-12-16');
    expect(m.pot).toBe(6000);   // Oct +9,000 → Nov −3,000
  });

  it('salary pays the month first; then ALL reserve goes to the jewel loans', () => {
    const m = needsModel({ ...CFG, salary: 12_000 }, [inc('2026-12-02', 3000)], '2026-12-16');
    expect(m.gap).toBe(0);
    expect(m.monthCovered).toBe(11_000);
    expect(m.pot).toBe(3000);
    expect(m.jewels[0].covered).toBe(3000);
  });

  it('salary short of the need → the reserve covers the gap first', () => {
    const m = needsModel({ ...CFG, salary: 8000 }, [inc('2026-12-02', 5000)], '2026-12-16');
    expect(m.gap).toBe(3000);
    expect(m.monthCovered).toBe(11_000);
    expect(m.pot).toBe(2000);
  });

  it('money in = the planner reserve of each completed day', () => {
    const cfg = { startDate: '2026-12-15', startCapital: 100_000, rates: [{ from: '2026-12-15', targetPct: 5, reservePct: 25 }], fundAdds: [] };
    const st = replayJourney(cfg, [{ buyTime: at('2026-12-15'), closedAt: at('2026-12-15') + 1, net: 5000, profit: 5100 }]);
    expect(reserveByDate(st)).toEqual([{ date: '2026-12-15', amount: 1250 }]);   // 25% of the 5,000 target
  });

  it('jewel closing = principal + simple interest from the date taken; no rate → principal only', () => {
    expect(jewelClosing(CFG.jewels[1], '2027-01-01')).toBe(22_000);   // 365 days at 10%
    expect(jewelClosing(CFG.jewels[0], '2027-01-01')).toBe(5000);
    // interest paid every month → never builds up
    expect(jewelClosing({ ...CFG.jewels[1], interestPaidMonthly: true }, '2027-01-01')).toBe(20_000);
  });

  it('EMIs left on a reducing loan; none for an interest-only loan', () => {
    expect(emisLeft(CFG.items[1])).toBe(29);
    expect(emisLeft(CFG.items[2])).toBeNull();
    expect(emisLeft(CFG.items[0])).toBeNull();
  });

  it('moveJewel swaps with the neighbour; ends stay put', () => {
    expect(moveJewel(CFG.jewels, 'big', -1).map((j) => j.id)).toEqual(['big', 'small']);
    expect(moveJewel(CFG.jewels, 'small', -1)).toBe(CFG.jewels);
  });

  it('months are IST calendar months', () => {
    expect(istDate(Date.parse('2026-11-30T20:00:00Z'))).toBe('2026-12-01');
  });
});

let mockData: unknown = undefined;
const JOURNEY = { config: { startDate: '2026-12-01', startCapital: 100_000, rates: [], fundAdds: [] }, closes: [], today: '2026-12-16' };
let mockReserve: Array<{ date: string; amount: number }> | null = null;   // null = real
vi.mock('@shared/journey', async (orig) => {
  const real = await orig<typeof import('@shared/journey')>();
  return { ...real, reserveByDate: (st: Parameters<typeof real.reserveByDate>[0]) => mockReserve ?? real.reserveByDate(st) };
});
const moveMutate = vi.fn();
vi.mock('@/lib/trpc', () => ({
  trpc: {
    journey: { get: { useQuery: () => ({ data: JOURNEY }) } },
    needs: {
      get: { useQuery: () => ({ data: mockData, refetch: vi.fn() }) },
      moveJewel: { useMutation: () => ({ mutate: moveMutate, isPending: false }) },
    },
  },
}));
vi.mock('@/hooks/useTickStream', () => ({ getTickFromStore: () => undefined }));

describe('NeedsPanel', () => {
  beforeEach(() => { moveMutate.mockClear(); window.localStorage.clear(); });

  it('shows nothing until the tracker is set up', () => {
    mockData = { config: null, today: '2026-12-16' };
    const { queryByTestId } = render(<NeedsPanel lines={[]} />);
    expect(queryByTestId('needs')).toBeNull();
  });

  it('month bar + a bar per jewel loan; click for details; ▲▼ reorders', () => {
    mockData = { config: CFG, today: '2026-12-16' };
    mockReserve = [inc('2026-12-02', 13_000)];
    const { getByTestId, queryByTestId } = render(<NeedsPanel lines={[]} />);
    expect(getByTestId('needs-month-bar').getAttribute('data-full')).toBe('true');
    expect(getByTestId('jewel-bar-small').getAttribute('data-pct')).toBe('40');   // 2,000 of 5,000
    expect(getByTestId('jewel-bar-big').getAttribute('data-pct')).toBe('0');
    fireEvent.click(getByTestId('needs-month-bar'));
    expect(getByTestId('needs-month-detail').textContent).toContain('interest only');
    fireEvent.click(getByTestId('jewel-bar-small'));
    expect(getByTestId('jewel-detail-small').textContent).toContain('rate / date not given');
    fireEvent.click(getByTestId('jewel-down-small'));
    expect(moveMutate).toHaveBeenCalledWith({ id: 'small', dir: 1 });
    fireEvent.click(getByTestId('needs-toggle'));
    expect(queryByTestId('needs-month')).toBeNull();
  });
});
