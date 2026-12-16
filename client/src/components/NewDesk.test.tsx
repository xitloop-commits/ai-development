// @vitest-environment jsdom
/**
 * No-AI redesign (2026-12-05) — locked behaviours.
 *
 *   1. SHOW_AI is off.
 *   2. NewDesk is a non-scrolling centre hosting the live NIFTY chain:
 *      summary line, 6 expiry tabs (current week first + selected),
 *      ATM ± 20 strike blocks drawn HIGH → LOW, CE line over PE line,
 *      ATM taken from option prices when there is no index tick,
 *      live tick values beat the 5 s chain values, plain-English labels.
 *   3. The right drawer shows only the Alerts tab (Signals hidden).
 */
import { describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { SHOW_AI } from '@/lib/features';
import { NewDesk } from './NewDesk';
import { OptionChainLadder } from './OptionChainLadder';
import { PULSE_MS } from './OptionChainLadder';

const EXPIRIES = [
  '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29', '2027-01-05',
  '2027-01-25', '2027-02-23',
];
// Strikes 18,550–31,400; prices put Nifty at ~25,753 (Dhan "spot" says 27,644).
const CHAIN = {
  spotPrice: 27643.95,
  rows: Array.from({ length: 258 }, (_, i) => {
    const strike = 18550 + i * 50;
    const callLTP = Math.max(0.5, 25753 - strike + 137);
    const putLTP = Math.max(0.5, strike - 25753 + 137);
    return {
      strike,
      callOI: 1_000_000, callOIChange: 100_000, callLTP, callVolume: 5_000_000, callIV: 14, callSecurityId: `C${strike}`,
      putOI: 2_000_000, putOIChange: -50_000, putLTP, putVolume: 4_000_000, putIV: 15, putSecurityId: `P${strike}`,
    };
  }),
};
// One live tick: the ATM call has moved on from the 5 s chain snapshot.
const mockVersion = { v: 0 };
// Server memory: the ATM call's last-5-min label is "buyers adding", held for 7 minutes.
const MEMORY: Record<string, any> = {
  C25750: { oi5: 1_400_000, oi15: null, ivOpen: null, acting: 'buyers_adding', actingSince: Date.now() - 7.5 * 60_000 },
};
const TICKS: Record<string, any> = {
  'NSE_FNO:C25750': { oi: 1_500_000, prevOI: 1_000_000, ltp: 150, prevClose: 100, volume: 6_000_000, bidPrice: 149.9, askPrice: 150.1 },
};

vi.mock('@/lib/trpc', () => ({
  trpc: {
    broker: {
      expiryList: { useQuery: () => ({ data: EXPIRIES, isError: false }) },
      feed: { resolveInstruments: { useQuery: () => ({ data: [{ name: 'NATURALGAS', securityId: 'NG1', exchange: 'MCX_COMM', mode: 'ticker' }] }) } },
      optionChain: { useQuery: () => ({ data: CHAIN, isError: false }) },
      chainMemory: { useQuery: () => ({ data: MEMORY }) },
      margin: { useQuery: () => ({ data: { available: 50_000 }, refetch: () => {} }) },
    },
    needs: {
      get: { useQuery: () => ({ data: undefined, refetch: () => {} }) },
      moveLoan: { useMutation: () => ({ mutate: () => {}, isPending: false }) },
      setReceiving: { useMutation: () => ({ mutate: () => {}, isPending: false }) },
    },
    journey: {
      get: { useQuery: () => ({ data: undefined, isError: false, refetch: () => {} }) },
      setRates: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
      setAutoExit: { useMutation: () => ({ mutateAsync: async () => ({}), isPending: false }) },
    },
    executor: {
      placeTrade: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
      planPanelStopLoss: { useMutation: () => ({ mutateAsync: async () => [] }) },
      applyPanelStopLoss: { useMutation: () => ({ mutateAsync: async () => ({ updated: [] }), isPending: false }) },
    },
    myOrders: {
      openStops: { useQuery: () => ({ data: [] }) },
      days: { useQuery: () => ({ data: [] }) },
      ledger: { useQuery: () => ({ data: { lines: [], unmatchedSellQty: 0 }, isLoading: false, isError: false, refetch: () => {} }) },
      exitLines: { useMutation: () => ({ mutateAsync: async () => ({}) }) },
    },
  },
}));
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('sonner', () => ({ toast: { success: () => {}, error: () => {}, message: () => {} } }));
vi.mock('@/hooks/useTickStream', () => ({
  useInstrumentTick: () => undefined, // no index tick → ATM from option prices
  useTicksVersion: () => mockVersion.v,
  getTickFromStore: (ex: string, id: string) => TICKS[`${ex}:${id}`],
}));
vi.mock('@/lib/chainLadder', async (orig) => ({
  ...(await orig<typeof import('@/lib/chainLadder')>()),
  istToday: () => '2026-12-05',
  isNseSessionIST: () => false,
}));
vi.mock('@/contexts/AlertContext', () => ({
  useAlerts: () => ({ alerts: [], dispatchAlert: () => {} }),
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

  it('NewDesk (T201): 250-day plan · strike line · trade panel, left to right — no scroll', () => {
    const { container } = render(<NewDesk />);
    expect(screen.getByTestId('new-desk').className).toContain('overflow-hidden');
    const order = Array.from(screen.getByTestId('new-desk').children).map((c) => c.getAttribute('data-testid'));
    expect(order).toEqual(['journey-area', 'strike-line-area', 'trade-panel-area']);
    expect(screen.getByTestId('strike-line')).toBeInTheDocument();
    // kept but not shown
    expect(container.querySelector('[data-testid="my-orders"]')).toBeNull();
    expect(container.querySelector('[data-testid="chain-ladder"]')).toBeNull();
  });

  it('the option chain ladder (kept, not shown) still renders on its own', () => {
    const { container } = render(<OptionChainLadder />);

    // 6 expiry tabs, current week marked and selected by default; ATM jump button.
    expect(screen.getByText('this week')).toBeInTheDocument();
    const tabs = container.querySelectorAll('button[data-expiry]');
    expect(tabs).toHaveLength(6);
    expect(tabs[0].className).toContain('font-bold');
    expect(screen.getByRole('button', { name: 'ATM' })).toBeInTheDocument();

    // ATM from option prices (≈ 25,753 → 25,750), NOT Dhan's 27,644 spot.
    const atm = container.querySelector('[data-atm]')!;
    expect(atm.getAttribute('data-strike')).toBe('25750');
    expect(screen.getByText('NIFTY IS HERE')).toBeInTheDocument();

    // 41 strike blocks, HIGH → LOW, ATM in the middle.
    const blocks = container.querySelectorAll('[data-strike]');
    expect(blocks).toHaveLength(41);
    expect(blocks[0].getAttribute('data-strike')).toBe('26750');
    expect(blocks[20].getAttribute('data-strike')).toBe('25750');
    expect(blocks[40].getAttribute('data-strike')).toBe('24750');

    // Each block = CE line over PE line; the ladder scrolls.
    expect(blocks[0].querySelectorAll('[data-side]')[0].getAttribute('data-side')).toBe('ce');
    expect(blocks[0].querySelectorAll('[data-side]')[1].getAttribute('data-side')).toBe('pe');
    expect(screen.getByTestId('chain-ladder').className).toContain('overflow-y-scroll');
  });

  it('live tick beats the chain snapshot; "who is acting" uses the last 5 min', () => {
    const { container } = render(<OptionChainLadder />);
    const atmCe = container.querySelector('[data-atm] [data-side="ce"]')!;
    // Positions 15.0L (tick) not 10.0L (chain); +5.0L added; price 150.00, +50%.
    expect(atmCe.textContent).toContain('15.0L');
    expect(atmCe.textContent).toContain('+5.0L');
    expect(atmCe.textContent).toContain('150.00');
    expect(atmCe.textContent).toContain('+50.0%');
    expect(atmCe.textContent).toContain('149.90 / 150.10');
    // Label + how long it has held, from the server's minute check.
    expect(atmCe.querySelector('[data-buildup]')?.textContent).toBe('Buyers adding· Up· 7m');
    // Legs without 5-min history → no guessed label (the whole-day view is NOT used).
    expect(container.querySelectorAll('[data-buildup]')).toHaveLength(1);
  });

  it('pulses the who-is-acting label when it changes — not the bar', () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(<OptionChainLadder />);
      const label = () => container.querySelector('[data-atm] [data-side="ce"] [data-buildup]');
      expect(label()?.hasAttribute('data-pulse')).toBe(false); // first reading never pulses

      // Positions change, label does not → nothing pulses, bar has no flash.
      TICKS['NSE_FNO:C25750'].oi = 1_520_000;
      mockVersion.v++;
      rerender(<OptionChainLadder />);
      expect(label()?.hasAttribute('data-pulse')).toBe(false);
      expect(container.querySelector('[data-flash]')).toBeNull();

      // Label flips to sellers leaving (just now) → it pulses and is outlined.
      MEMORY.C25750 = { ...MEMORY.C25750, acting: 'sellers_leaving', actingSince: Date.now() };
      mockVersion.v++;
      rerender(<OptionChainLadder />);
      expect(label()?.textContent).toBe('Sellers leaving· Up· <1m');
      expect(label()?.hasAttribute('data-pulse')).toBe(true);

      act(() => { vi.advanceTimersByTime(PULSE_MS + 50); });
      expect(label()?.hasAttribute('data-pulse')).toBe(false);
      expect(label()?.hasAttribute('data-fresh')).toBe(true); // still < 1 min old
    } finally {
      TICKS['NSE_FNO:C25750'].oi = 1_500_000;
      MEMORY.C25750 = { ...MEMORY.C25750, acting: 'buyers_adding', actingSince: Date.now() - 7.5 * 60_000 };
      vi.useRealTimers();
    }
  });

  it('shows SELLERS LEAVING when positions fall and price rises in 5 min, even if the day is up', () => {
    // Put 25800: positions up on the day, but the last 5 min say sellers leaving (just started).
    MEMORY.P25800 = { oi5: 2_100_000, oi15: null, ivOpen: null, acting: 'sellers_leaving', actingSince: Date.now() - 20_000 };
    try {
      const { container } = render(<OptionChainLadder />);
      const pe = container.querySelector('[data-strike="25800"] [data-side="pe"]')!;
      expect(pe.querySelector('[data-buildup]')?.textContent).toBe('Sellers leaving· Down· <1m');
    } finally {
      delete MEMORY.P25800;
    }
  });

  it("price move falls back to the chain's yesterday close when the live feed lacks it", () => {
    const row = CHAIN.rows.find((r) => r.strike === 25800)! as any;
    row.putPrevClose = 200; // put LTP 184 → −8.0%
    try {
      const { container } = render(<OptionChainLadder />);
      const pe = container.querySelector('[data-strike="25800"] [data-side="pe"]')!;
      expect(pe.textContent).toContain('-8.0%');
    } finally {
      delete row.putPrevClose;
    }
  });

  it('uses plain English labels', () => {
    render(<OptionChainLadder />);
    for (const label of ['Nifty now', 'Floor · most put sellers', 'Ceiling · most call sellers', 'Puts for every call', 'Expiry magnet', 'Fear level', 'Busy-ness']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
  });

  it('right drawer shows Alerts only, opened on Alerts', () => {
    render(<RightSidebar visible signals={[]} />);
    expect(screen.queryByText('Signals')).toBeNull();
    expect(screen.getByText('Alerts')).toBeInTheDocument();
    expect(screen.getByTestId('alert-history')).toBeInTheDocument();
    expect(screen.queryByTestId('signals-feed')).toBeNull();
  });
});
