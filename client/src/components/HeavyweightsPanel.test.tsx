import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const TICKS: Record<string, { ltp: number }> = {};
const mockVersion = { v: 0 };
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => mockVersion.v,
  getTickFromStore: (ex: string, id: string) => TICKS[`${ex}:${id}`],
}));

import { HeavyweightsPanel } from './HeavyweightsPanel';

describe('HeavyweightsPanel', () => {
  it('shows 10 stocks, a weighted light and a 5 MIN | LIVE toggle', () => {
    vi.useFakeTimers();
    window.localStorage.removeItem('desk.heavyMode');
    TICKS['NSE_EQ:2885'] = { ltp: 1500 }; // Reliance
    TICKS['NSE_EQ:1394'] = { ltp: 2400 }; // HUL
    render(<HeavyweightsPanel />);
    expect(screen.getAllByTestId('heavy-row')).toHaveLength(10);
    expect(screen.getByText('1500.00')).toBeTruthy();
    expect(screen.getByTestId('heavy-warming')).toBeTruthy();

    // Reliance up, HUL down by more → still GREEN because Reliance weighs more.
    TICKS['NSE_EQ:2885'] = { ltp: 1503 }; // +0.2%
    TICKS['NSE_EQ:1394'] = { ltp: 2393.04 }; // -0.29%
    act(() => { vi.advanceTimersByTime(1000); });
    const rel = screen.getAllByTestId('heavy-row').find((r) => r.dataset.symbol === 'RELIANCE')!;
    expect(rel.dataset.mood).toBe('green');
    const hul = screen.getAllByTestId('heavy-row').find((r) => r.dataset.symbol === 'HINDUNILVR')!;
    expect(hul.dataset.mood).toBe('red');
    expect(screen.getByTestId('heavy-light').dataset.mood).toBe('green');

    // Strip: 7 boxes, 5m picked by default and coloured green.
    const boxes = screen.getByTestId('heavy-mode').querySelectorAll('button');
    expect(Array.from(boxes).map((b) => b.dataset.mode)).toEqual(['live', '1m', '2m', '3m', '5m', '10m', '15m']);
    const five = screen.getByTestId('heavy-mode').querySelector('[data-mode="5m"]') as HTMLElement;
    expect(five.dataset.active).toBe('1');
    expect(five.dataset.mood).toBe('green');
    expect(five.textContent).toBe('5m▲ UP'); // trend only, no % number

    // Pick LIVE → remembered.
    const live = screen.getByTestId('heavy-mode').querySelector('[data-mode="live"]') as HTMLElement;
    fireEvent.click(live);
    expect(live.dataset.active).toBe('1');
    expect(window.localStorage.getItem('desk.heavyMode')).toBe('live');
    expect(screen.queryByTestId('heavy-warming')).toBeNull();
    vi.useRealTimers();
  });
});
