// @vitest-environment jsdom
/**
 * Loans to close (Partha 2026-12-16). Made-up figures only —
 * the real ones are personal and live only in the local database.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { NeedsPanel } from './NeedsPanel';
import { needsModel, receivingOn, withReceiving, loanClosing, emiBalance, emisLeft, moveLoan, monthsBetween, istDate, type NeedsConfig, type Loan } from '@shared/needs';
import { reserveByDate, replayJourney } from '@shared/journey';

const at = (date: string) => Date.parse(`${date}T06:00:00Z`);   // 11:30 IST that day
const inc = (date: string, amount: number) => ({ date, amount });

const SMALL: Loan = { id: 'small', name: 'Small gold', kind: 'gold', principal: 5000 };
const BIG: Loan = { id: 'big', name: 'Big gold', kind: 'gold', principal: 20_000, ratePct: 10, takenOn: '2026-01-01' };
const MONTHLY: Loan = { id: 'mg', name: 'Monthly gold', kind: 'gold', principal: 8000, ratePct: 9.5, interestPaidMonthly: true };
const IO: Loan = { id: 'io', name: 'Finance', kind: 'personal', principal: 50_000, ratePct: 14, interestOnly: true };
const EMI: Loan = { id: 'emi', name: 'Bank', kind: 'personal', principal: 100_000, ratePct: 12, emi: 4000, asOf: '2026-12-16' };
const CFG: NeedsConfig = { startDate: '2026-11-01', loans: [SMALL, BIG] };

describe('loan closing amounts', () => {
  it('gold, interest yearly: principal + simple interest since taken; no rate → principal', () => {
    expect(loanClosing(BIG, '2027-01-01')).toBe(22_000);   // 365 days at 10%
    expect(loanClosing(SMALL, '2027-01-01')).toBe(5000);
  });
  it('gold, interest paid monthly: principal only', () => {
    expect(loanClosing(MONTHLY, '2027-06-01')).toBe(8000);
  });
  it('interest-only loan never falls', () => {
    expect(loanClosing(IO, '2028-01-01')).toBe(50_000);
    expect(emisLeft(IO, '2026-12-16')).toBeNull();
  });
  it('EMI loan shrinks by each EMI paid since the balance date', () => {
    expect(emiBalance(EMI, '2026-12-16')).toBe(100_000);
    expect(emiBalance(EMI, '2027-01-15')).toBe(100_000);   // next EMI not yet
    expect(emiBalance(EMI, '2027-01-16')).toBe(97_000);    // 1,00,000 + 1,000 interest − 4,000
    expect(emiBalance(EMI, '2027-02-16')).toBe(93_970);
    expect(emisLeft(EMI, '2026-12-16')).toBe(29);
  });
  it('months count once the day is reached', () => {
    expect(monthsBetween('2026-12-16', '2027-02-15')).toBe(1);
    expect(monthsBetween('2026-12-16', '2027-02-16')).toBe(2);
  });
});

describe('needsModel', () => {
  it('all reserve since the start fills the loans in order', () => {
    const m = needsModel(CFG, [inc('2026-10-20', 99_000), inc('2026-12-02', 4000), inc('2026-12-09', 3000)], '2026-12-16');
    expect(m.pot).toBe(7000);   // October is before the start → ignored
    expect(m.loans[0]).toMatchObject({ id: 'small', covered: 5000, done: true });
    expect(m.loans[1]).toMatchObject({ id: 'big', covered: 2000, done: false });
    expect(m.totalClosing).toBe(5000 + loanClosing(BIG, '2026-12-16'));
  });
  it('money in = the planner reserve of each completed day', () => {
    const cfg = { startDate: '2026-12-15', startCapital: 100_000, rates: [{ from: '2026-12-15', targetPct: 5, reservePct: 25 }], fundAdds: [] };
    const st = replayJourney(cfg, [{ buyTime: at('2026-12-15'), closedAt: at('2026-12-15') + 1, net: 5000, profit: 5100 }]);
    expect(reserveByDate(st)).toEqual([{ date: '2026-12-15', amount: 1250 }]);   // 25% of the 5,000 target
  });
  it('reserve goes to the loan picked on that date; switching keeps what earlier loans got', () => {
    const cfg: NeedsConfig = { startDate: '2026-12-01', loans: [SMALL, IO, EMI],
      receiving: [{ id: 'io', from: '2026-12-01' }, { id: 'small', from: '2026-12-10' }] };
    const m = needsModel(cfg, [inc('2026-12-02', 3000), inc('2026-12-11', 1000)], '2026-12-16');
    expect(m.receivingId).toBe('small');
    expect(m.loans.find((l) => l.id === 'io')!.covered).toBe(3000);
    expect(m.loans.find((l) => l.id === 'small')!.covered).toBe(1000);
  });
  it('a fully paid loan spills the extra to the next unpaid loan in the list', () => {
    const cfg: NeedsConfig = { startDate: '2026-12-01', loans: [SMALL, IO], receiving: [{ id: 'small', from: '2026-12-01' }] };
    const m = needsModel(cfg, [inc('2026-12-02', 7000)], '2026-12-16');
    expect(m.loans.map((l) => l.covered)).toEqual([5000, 2000]);
  });
  it('no pick → the first loan; a same-day pick replaces the earlier one', () => {
    expect(receivingOn({ startDate: '2026-12-01', loans: [SMALL, IO] }, '2026-12-16')).toBe('small');
    const r = withReceiving({ startDate: '2026-12-01', loans: [SMALL, IO], receiving: [{ id: 'small', from: '2026-12-16' }] }, 'io', '2026-12-16');
    expect(r).toEqual([{ id: 'io', from: '2026-12-16' }]);
  });
  it('moveLoan swaps with the neighbour; ends stay put', () => {
    expect(moveLoan(CFG.loans, 'big', -1).map((l) => l.id)).toEqual(['big', 'small']);
    expect(moveLoan(CFG.loans, 'small', -1)).toBe(CFG.loans);
  });
  it('days are IST calendar days', () => {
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
const pickMutate = vi.fn();
vi.mock('@/lib/trpc', () => ({
  trpc: {
    journey: { get: { useQuery: () => ({ data: JOURNEY }) } },
    needs: {
      get: { useQuery: () => ({ data: mockData, refetch: vi.fn() }) },
      moveLoan: { useMutation: () => ({ mutate: moveMutate, isPending: false }) },
      setReceiving: { useMutation: () => ({ mutate: pickMutate, isPending: false }) },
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

  it('a bar per loan (no monthly needs); click for details; no reorder arrows; header folds', () => {
    mockData = { config: { startDate: '2026-12-01', loans: [SMALL, IO, EMI] }, today: '2026-12-16' };
    mockReserve = [inc('2026-12-02', 2000)];
    const { getByTestId, queryByTestId, container } = render(<NeedsPanel lines={[]} />);
    expect(container.textContent).not.toContain('Month');
    expect(container.textContent).not.toContain('Loans to close');   // heading removed
    expect(getByTestId('needs-toggle').textContent).toContain('All loans');
    expect(getByTestId('loans-master').textContent).toContain('₹2,000');
    expect(getByTestId('loan-bar-small').getAttribute('data-pct')).toBe('40');   // 2,000 of 5,000
    expect(getByTestId('loan-bar-io').getAttribute('data-pct')).toBe('0');
    // paid comes BEFORE the bar, the amount to close after it
    const row = getByTestId('loan-small').firstElementChild!;
    expect(row.querySelector('[data-paid]')!.textContent).toBe('₹2,000');
    expect(row.querySelector('[data-total]')!.textContent).toBe('₹5,000');
    const kids = Array.from(row.children);
    expect(kids.indexOf(row.querySelector('[data-paid]')!)).toBeLessThan(kids.indexOf(row.querySelector('[data-total]')!));
    // grouped: gold first, then personal, each with a subtotal line
    expect(getByTestId('group-gold').textContent).toContain('Gold');
    expect(getByTestId('group-personal').textContent).toContain('Personal');
    expect(getByTestId('group-gold').querySelector('[data-testid="loan-small"]')).not.toBeNull();
    expect(getByTestId('group-personal').querySelector('[data-testid="loan-io"]')).not.toBeNull();
    fireEvent.click(getByTestId('loan-bar-io'));
    expect(getByTestId('loan-detail-io').textContent).toContain('never falls');
    fireEvent.click(getByTestId('loan-bar-emi'));
    expect(getByTestId('loan-detail-emi').textContent).toContain('about 29');
    expect(queryByTestId('loan-down-small')).toBeNull();   // no reorder arrows (removed)
    // no pick saved → the first loan receives (●); click ○ on another to switch
    expect(getByTestId('loan-small').getAttribute('data-receiving')).toBe('true');
    expect(getByTestId('receive-small').textContent).toBe('●');
    fireEvent.click(getByTestId('receive-io'));
    expect(pickMutate).toHaveBeenCalledWith({ id: 'io' });
    fireEvent.click(getByTestId('needs-toggle'));
    expect(queryByTestId('loan-small')).toBeNull();
    // master bar stays when folded: 2,000 of 5,000 + 50,000 + 1,00,000
    expect(getByTestId('loans-master').textContent).not.toMatch(/\d\/\d/);   // no closed/total count
    expect(getByTestId('loans-master-bar').getAttribute('data-pct')).toBe('1');
    mockReserve = null;
  });
});
