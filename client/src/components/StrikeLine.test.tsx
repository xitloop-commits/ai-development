// @vitest-environment jsdom
/**
 * T201 — Strike line behaviours agreed with Partha 2026-12-15.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { getMarketKey, setMarketKey } from '@/lib/deskMarket';
import { StrikeLine, lastExitNifty, sideOI, strikeRange, tradeMarkers, fmtOI, distance, visibleMarkers } from './StrikeLine';
import type { LedgerLine } from '@shared/orderLedger';

const line = (id: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, securityId: id, exchange: 'NSE_FNO', productType: 'INTRADAY',
  contract: { label: id, underlying: 'NIFTY', strike: 25900, optionType: 'CE', expiry: '2026-12-15', lotSize: 65 },
  qty: 65, buyPrice: 100, buyTime: 1, soldQty: 0, sellPrice: null, closedAt: null, status: 'OPEN',
  buyCharges: 25, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});

// Yesterday's close 25,940 → centre 25,950; Nifty now 25,853.8 (down).
const IDX = { ltp: 25_853.8, prevClose: 25_940, dayOpen: 25_900, dayHigh: 25_960, dayLow: 25_820 };
const ROWS = [25_900, 25_950].map((strike) => ({
  strike,
  callOI: 1_000_000, callOIChange: 200_000, callSecurityId: `C${strike}`,
  putOI: 500_000, putOIChange: -100_000, putSecurityId: `P${strike}`,
}));
const TICKS: Record<string, any> = {
  'IDX_I:13': IDX,
  // made-up Natural Gas future: yesterday 340, now 342.6
  'MCX_COMM:NG1': { ltp: 342.6, prevClose: 340, dayOpen: 0, dayHigh: 0, dayLow: 0 },
  'NSE_FNO:C25900': { oi: 1_200_000, prevOI: 1_000_000 },
};
const MEMORY = { C25900: { oi5: 1_100_000 }, P25900: { oi5: 600_000 } };

vi.mock('@/lib/trpc', () => ({
  trpc: {
    broker: {
      expiryList: { useQuery: () => ({ data: ['2026-12-15', '2026-12-22'] }) },
      feed: { resolveInstruments: { useQuery: () => ({ data: [{ name: 'NATURALGAS', securityId: 'NG1', exchange: 'MCX_COMM', mode: 'ticker' }] }) } },
      optionChain: { useQuery: () => ({ data: { rows: ROWS } }) },
      chainMemory: { useQuery: () => ({ data: MEMORY }) },
    },
  },
}));
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => 0,
  getTickFromStore: (ex: string, id: string) => TICKS[`${ex}:${id}`],
}));

describe('strike line — pure rules', () => {
  it('±300 around the centre; widens in 50s to include Nifty and markers', () => {
    expect(strikeRange(25_950, [25_853.8])).toEqual({ lo: 25_650, hi: 26_250 });
    expect(strikeRange(25_950, [25_600, 26_281])).toEqual({ lo: 25_600, hi: 26_300 });
  });

  it('OI change % is today vs yesterday; the note follows the last 5 minutes', () => {
    expect(sideOI(1_200_000, 1_000_000, 1_100_000)).toEqual({ oi: 1_200_000, chgPct: 20, trend: 'stronger' });
    expect(sideOI(400_000, 500_000, 600_000).trend).toBe('weaker');
    expect(sideOI(400_000, 0, null)).toEqual({ oi: 400_000, chgPct: null, trend: null });
    expect(fmtOI(12_400_000)).toBe('1.24 Cr');
    expect(fmtOI(1_240_000)).toBe('12.4 L');
  });

  it('markers: calls left / puts right; entry blue; exit green / red with points; open + last closed in colour, older grey', () => {
    const PE = { ...line('x').contract, optionType: 'PE' as const };
    const lines = [
      line('A', { buyNifty: 25_900, sellNifty: 25_950, soldQty: 65, sellPrice: 120, status: 'CLOSED', closedAt: 10 }),
      line('B', { contract: PE, buyNifty: 25_960, sellNifty: 25_930, soldQty: 65, sellPrice: 90, status: 'CLOSED', closedAt: 20 }),
      line('C', { contract: PE, buyNifty: 25_870 }),
    ];
    expect(tradeMarkers(lines)).toEqual([
      { n: 1, kind: 'entry', side: 'ce', price: 25_900, tone: 'blue', points: null, faded: true },
      { n: 1, kind: 'exit', side: 'ce', price: 25_950, tone: 'green', points: 20, faded: true },
      { n: 2, kind: 'entry', side: 'pe', price: 25_960, tone: 'blue', points: null, faded: false },
      { n: 2, kind: 'exit', side: 'pe', price: 25_930, tone: 'red', points: -10, faded: false },
      { n: 3, kind: 'entry', side: 'pe', price: 25_870, tone: 'blue', points: null, faded: false },
    ]);
    expect(distance(25_853.8, 25_900)!.pts).toBeCloseTo(-46.2);
    expect(distance(0, 25_900)).toBeNull();
    expect(lastExitNifty(lines)).toBe(25_930);
    expect(lastExitNifty([line('X')])).toBeNull();
  });
});

describe('strike line — screen', () => {
  it('13 strikes centred on yesterday\'s close; 100s are major ticks', () => {
    const { container } = render(<StrikeLine lines={[]} />);
    const strikes = Array.from(container.querySelectorAll('[data-strike]'));
    expect(strikes.map((s) => Number(s.getAttribute('data-strike')))).toEqual(
      Array.from({ length: 13 }, (_, i) => 25_650 + i * 50),
    );
    expect(container.querySelector('[data-strike="25900"]')!.hasAttribute('data-major')).toBe(true);
    expect(container.querySelector('[data-strike="25950"]')!.hasAttribute('data-major')).toBe(false);
  });

  it('call OI above, put OI below, with today\'s % and the 5-minute note', () => {
    const { container } = render(<StrikeLine lines={[]} />);
    const s = container.querySelector('[data-strike="25900"]')!;
    const ce = s.querySelector('[data-side="ce"]')!;
    const pe = s.querySelector('[data-side="pe"]')!;
    expect(ce.querySelector('[data-oi]')!.textContent).toBe('12.0 L'); // live tick
    expect(ce.querySelector('[data-oi-chg]')!.textContent).toBe('+20.0%');
    expect(ce.querySelector('[data-trend]')!.textContent).toBe('stronger ▲');
    expect(pe.querySelector('[data-oi]')!.textContent).toBe('5.0 L'); // chain fallback
    expect(pe.querySelector('[data-oi-chg]')!.textContent).toBe('−16.7%'); // 5.0 L vs 6.0 L open
    expect(pe.querySelector('[data-trend]')!.textContent).toBe('weaker ▼');
    // call block left of the tick, put block right
    const kids = Array.from(s.children);
    expect(kids[0].contains(ce)).toBe(true);
    expect(kids[2].contains(pe)).toBe(true);
  });

  it('red when Nifty is below yesterday\'s close; shows the level, then the move since the last exit', () => {
    const { container, rerender } = render(<StrikeLine lines={[]} />);
    expect(container.querySelector('[data-move]')!.getAttribute('data-move')).toBe('down');
    expect(screen.getByTestId('nifty-now').textContent).toBe('25,854'); // no exit yet → level only, rounded
    rerender(
      <StrikeLine lines={[line('A', { buyNifty: 25_900, sellNifty: 25_880, soldQty: 65, sellPrice: 90, status: 'CLOSED', closedAt: 5 })]} />,
    );
    expect(container.querySelector('[data-since="pts"]')!.textContent).toBe('−26');
    expect(container.querySelector('[data-since="pct"]')!.textContent).toBe('−0.10%');
    const exit = container.querySelector('[data-marker="exit-1"]')!;
    expect(exit.getAttribute('data-tone')).toBe('red');
    expect(exit.getAttribute('data-side')).toBe('ce');
    expect(exit.querySelector('[data-points]')!.textContent).toBe('−10.0');
    expect(exit.hasAttribute('data-faded')).toBe(false); // the last closed trade stays in colour
  });

  it("tiny markers: yesterday's close yellow, today's open green / red vs Nifty now, day high / low", () => {
    const { container } = render(<StrikeLine lines={[]} />);
    const pc = container.querySelector('[data-mark="prev-close"]')!;
    expect(pc.className).toContain('text-yellow-400');
    expect(pc.textContent).toBe('⏾');   // night moon (Partha picked option 3)
    // Nifty 25,853.8 is below the 25,900 open → red
    expect(container.querySelector('[data-mark="day-open"]')!.getAttribute('data-tone')).toBe('red');
    expect(container.querySelector('[data-mark="day-open"]')!.textContent).toBe('🌞');   // sun (Partha picked option 5)
    expect(container.querySelector('[data-mark="day-high"]')!.getAttribute('title')).toBe("Today's high 25,960");
    expect(container.querySelector('[data-mark="day-low"]')!.getAttribute('title')).toBe("Today's low 25,820");
    // how far Nifty now (25,853.8) is from each level
    const part = (mark: string, p: string) => container.querySelector(`[data-level-label="${mark}"][data-part="${p}"]`)!.textContent;
    expect([part('day-open', 'pts'), part('day-open', 'pct')]).toEqual(['−46', '−0.18%']);
    expect([part('prev-close', 'pts'), part('prev-close', 'pct')]).toEqual(['−86', '−0.33%']);
  });

  it('clicking the call / put OI picks that strike for the trade panel', () => {
    const onPick = vi.fn();
    const { container } = render(<StrikeLine lines={[]} picked={{ ce: 25_900, pe: null }} onPick={onPick} />);
    const s = container.querySelector('[data-strike="25950"]')!;
    (s.querySelector('[data-pick="ce"]') as HTMLElement).click();
    (s.querySelector('[data-pick="pe"]') as HTMLElement).click();
    expect(onPick).toHaveBeenNthCalledWith(1, 'ce', 25_950);
    expect(onPick).toHaveBeenNthCalledWith(2, 'pe', 25_950);
    expect(container.querySelector('[data-strike="25900"] [data-pick="ce"]')!.hasAttribute('data-picked')).toBe(true);
    expect(container.querySelector('[data-strike="25900"] [data-pick="pe"]')!.hasAttribute('data-picked')).toBe(false);
  });

  it("yesterday's close falls back to the quote's close when the prev-close packet never came", () => {
    const saved = { ...TICKS['IDX_I:13'] };
    TICKS['IDX_I:13'] = { ...saved, prevClose: 0, dayClose: 25_931.5 };
    try {
      const { container } = render(<StrikeLine lines={[]} />);
      expect(container.querySelector('[data-mark="prev-close"]')!.getAttribute('title')).toBe("Yesterday's close 25,931.5");
      expect(container.querySelectorAll('[data-strike]')[6].getAttribute('data-strike')).toBe('25950'); // centre
    } finally {
      TICKS['IDX_I:13'] = saved;
    }
  });

  it('"Show all trades": off (default) = open + last trade only; on = every trade', () => {
    const lines = [
      line('A', { buyNifty: 25_900, sellNifty: 25_950, soldQty: 65, sellPrice: 120, status: 'CLOSED', closedAt: 10 }),
      line('B', { buyNifty: 25_960, sellNifty: 25_930, soldQty: 65, sellPrice: 90, status: 'CLOSED', closedAt: 20 }),
      line('C', { buyNifty: 25_870 }),
    ];
    expect(visibleMarkers(tradeMarkers(lines), false).map((m) => m.n)).toEqual([2, 2, 3]);
    const { container, rerender } = render(<StrikeLine lines={lines} />);
    const shown = () => Array.from(container.querySelectorAll('[data-marker]')).map((m) => m.getAttribute('data-marker'));
    expect(shown()).toEqual(['entry-2', 'exit-2', 'entry-3']); // default off
    rerender(<StrikeLine lines={lines} showAll />);
    expect(shown()).toEqual(['entry-1', 'exit-1', 'entry-2', 'exit-2', 'entry-3']);
  });
});

describe('strike line — NIFTY / NATURAL GAS tabs (Partha 2026-12-16)', () => {
  it('NIFTY by default; Natural Gas tab: ₹5 strikes round its future, remembered, dot when it has an open trade', () => {
    const ng = line('G1', { exchange: 'MCX_COMM' });
    const { container } = render(<StrikeLine lines={[line('N1'), ng]} />);
    expect(container.querySelector('[data-tab="nifty"]')!.hasAttribute('data-active')).toBe(true);
    // both have an open trade → both dots
    expect(container.querySelectorAll('[data-open-dot]').length).toBe(2);
    act(() => { fireEvent.click(container.querySelector('[data-tab="naturalgas"]')!); });
    try {
      expect(getMarketKey()).toBe('naturalgas');
      expect(window.localStorage.getItem('desk.market')).toBe('naturalgas');
      const strikes = Array.from(container.querySelectorAll('[data-strike]')).map((s) => Number(s.getAttribute('data-strike')));
      expect(strikes).toEqual(Array.from({ length: 13 }, (_, i) => 310 + i * 5));
      expect(container.querySelector('[data-strike="340"]')!.hasAttribute('data-major')).toBe(true);
      expect(container.querySelector('[data-strike="345"]')!.hasAttribute('data-major')).toBe(false);
      expect(screen.getByTestId('nifty-now').textContent).toBe('342.6');
    } finally {
      act(() => { setMarketKey('nifty'); });
    }
  });
});
