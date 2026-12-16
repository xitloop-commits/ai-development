// @vitest-environment jsdom
/**
 * Monthly needs + loan targets (Partha 2026-12-16). Made-up figures only —
 * the real ones are personal and live only in the local database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { NeedsPanel } from './NeedsPanel';
import { needsModel, jewelClosing, emisLeft, moveJewel, istDate, type NeedsConfig } from '@shared/needs';

const at = (date: string) => Date.parse(`${date}T06:00:00Z`);   // 11:30 IST that day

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
    const m = needsModel(CFG, [{ closedAt: at('2026-12-02'), net: 18_000 }], '2026-12-16');
    expect(m.need).toBe(11_000);
    expect(m.monthProfit).toBe(18_000);
    expect(m.monthCovered).toBe(11_000);
    expect(m.pot).toBe(7000);
    expect(m.jewels[0]).toMatchObject({ id: 'small', covered: 5000, done: true });
    expect(m.jewels[1]).toMatchObject({ id: 'big', covered: 2000, done: false });
  });

  it('a finished short month takes its shortfall from the pot; the current month only adds', () => {
    const closes = [
      { closedAt: at('2026-10-20'), net: 99_000 },   // before the start → ignored
      { closedAt: at('2026-11-05'), net: 4000 },     // Nov: 7,000 short, pot was 0 → stays 0
      { closedAt: at('2026-12-03'), net: 5000 },     // Dec (current): short → adds nothing
    ];
    const m = needsModel(CFG, closes, '2026-12-16');
    expect(m.pot).toBe(0);
    expect(m.monthProfit).toBe(5000);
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
const moveMutate = vi.fn();
vi.mock('@/lib/trpc', () => ({
  trpc: {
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
    mockData = { config: null, closes: [], today: '2026-12-16' };
    const { queryByTestId } = render(<NeedsPanel lines={[]} />);
    expect(queryByTestId('needs')).toBeNull();
  });

  it('month bar + a bar per jewel loan; click for details; ▲▼ reorders', () => {
    mockData = { config: CFG, closes: [{ closedAt: at('2026-12-02'), net: 13_000 }], today: '2026-12-16' };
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
