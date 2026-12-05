/**
 * No-AI redesign (2026-12-05) — locked behaviours.
 *
 *   1. SHOW_AI is off.
 *   2. NewDesk is a non-scrolling centre hosting the NIFTY option chain:
 *      6 expiry tabs (current week first + selected), ATM ± 20 strike rows.
 *   3. The right drawer shows only the Alerts tab (Signals hidden).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SHOW_AI } from '@/lib/features';
import { NewDesk } from './NewDesk';

const EXPIRIES = [
  '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29', '2027-01-05',
  '2027-01-25', '2027-02-23',
];
const CHAIN = {
  spotPrice: 27643.95,
  rows: Array.from({ length: 258 }, (_, i) => ({ strike: 18550 + i * 50 })),
};
vi.mock('@/lib/trpc', () => ({
  trpc: {
    broker: {
      expiryList: { useQuery: () => ({ data: EXPIRIES, isError: false }) },
      optionChain: { useQuery: () => ({ data: CHAIN, isError: false }) },
    },
  },
}));
vi.mock('@/lib/chainLadder', async (orig) => ({
  ...(await orig<typeof import('@/lib/chainLadder')>()),
  istToday: () => '2026-12-05',
}));

vi.mock('@/contexts/AlertContext', () => ({
  useAlerts: () => ({ alerts: [] }),
}));
vi.mock('@/components/AlertHistory', () => ({
  default: () => <div data-testid="alert-history" />,
}));
vi.mock('@/components/SignalsFeed', () => ({
  default: () => <div data-testid="signals-feed" />,
}));
vi.mock('@/hooks/useDrawerPin', () => ({
  useDrawerPin: () => ({ pinned: false, togglePin: () => {} }),
}));

import RightSidebar from './RightDrawer';

describe('no-AI redesign', () => {
  it('has AI switched off', () => {
    expect(SHOW_AI).toBe(false);
  });

  it('NewDesk does not scroll and shows the NIFTY chain ladder', () => {
    const { container } = render(<NewDesk />);
    expect(screen.getByTestId('new-desk').className).toContain('overflow-hidden');

    // 6 expiry tabs, current week marked and selected by default.
    expect(screen.getByText('this week')).toBeInTheDocument();
    const tabs = container.querySelectorAll('button');
    expect(tabs).toHaveLength(6);
    expect(tabs[0].className).toContain('font-bold');

    // ATM ± 20 = 41 rows, ATM = 27,650 in the middle.
    const rows = container.querySelectorAll('[data-strike]');
    expect(rows).toHaveLength(41);
    expect(rows[20].getAttribute('data-strike')).toBe('27650');
    expect(container.querySelectorAll('[data-atm]')).toHaveLength(1);
  });

  it('right drawer shows Alerts only, opened on Alerts', () => {
    render(<RightSidebar visible signals={[]} />);
    expect(screen.queryByText('Signals')).toBeNull();
    expect(screen.getByText('Alerts')).toBeInTheDocument();
    expect(screen.getByTestId('alert-history')).toBeInTheDocument();
    expect(screen.queryByTestId('signals-feed')).toBeNull();
  });
});
