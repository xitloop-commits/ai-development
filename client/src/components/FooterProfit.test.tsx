// @vitest-environment jsdom
/**
 * T201 — bottom-left profit: past months as totals, current month day by day
 * (Partha 2026-12-15).
 */
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { FooterProfit, profitBoxes } from './FooterProfit';

const at = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), 5, 0);
const close = (date: string, net: number) => ({ buyTime: at(date), closedAt: at(date), net, profit: net + 40 });

vi.mock('@/lib/trpc', () => ({
  trpc: {
    journey: { get: { useQuery: () => ({ data: { closes: [close('2026-12-15', 1_000)], today: '2026-12-16' } }) } },
    myOrders: { ledger: { useQuery: () => ({ data: { lines: [] } }) } },
  },
}));
vi.mock('@/hooks/useTickStream', () => ({ useTicksVersion: () => 0, getTickFromStore: () => undefined }));
vi.mock('@/components/JourneyPanel', () => ({ todayFromLines: () => ({ closes: [], open: { net: 0, count: 0 }, charges: 0 }) }));

describe('footer profit', () => {
  it('past months = one total each; current month = one box per day; today live', () => {
    const r = profitBoxes(
      [close('2026-12-15', 1_000), close('2027-01-04', 500), close('2027-01-05', -200), close('2027-02-01', 300), close('2027-02-01', 100)],
      '2027-02-02',
      { net: 50, gross: 60 },
    );
    expect(r.months.map((m) => [m.label, m.net, m.trades])).toEqual([["DEC'26", 1_000, 1], ["JAN'27", 300, 2]]);
    expect(r.days.map((d) => [d.label, d.net, d.trades])).toEqual([['01 FEB', 400, 2], ['02 FEB', 50, 0]]);
  });

  it('starts from the journey start: today only when nothing earlier', () => {
    const r = profitBoxes([], '2026-12-15');
    expect(r.months).toEqual([]);
    expect(r.days.map((d) => d.label)).toEqual(['15 DEC']);
  });

  it('renders day boxes for this month', () => {
    const { container } = render(<FooterProfit />);
    const boxes = Array.from(container.querySelectorAll('[data-box]')).map((b) => `${b.getAttribute('data-box')} ${b.textContent}`);
    expect(boxes).toEqual(['day 15 DEC+₹1,000', 'day 16 DEC₹0']);
  });
});
