// @vitest-environment jsdom
/**
 * T201 — Trade panel behaviours agreed with Partha 2026-12-15.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { TradePanel, tradableBalance, sizeLots, atmStrike, isOrderClick, rowMoney, BUY_ENABLED, DEFAULT_PCT, tradeKey, activeSidesOf, pctForKey, scaleModel, twoMonthExpiries } from './TradePanel';
import type { LedgerLine } from '@shared/orderLedger';
import { setMarketKey } from '@/lib/deskMarket';
import { AppBarBalance, AppBarDayOpen } from './BalanceStrip';
import { trailedStop, securedRupees } from '@shared/trailStop';

const line = (id: string, extra: Partial<LedgerLine> = {}): LedgerLine => ({
  id, securityId: id, exchange: 'NSE_FNO', productType: 'INTRADAY',
  contract: { label: id, underlying: 'NIFTY', strike: 25900, optionType: 'CE', expiry: '2026-12-22', lotSize: 65 },
  qty: 65, buyPrice: 100, buyTime: 1, soldQty: 0, sellPrice: null, closedAt: null, status: 'OPEN',
  buyCharges: 25, sellCharges: 0, chargesBreakdown: [], buyNifty: null, sellNifty: null,
  ...extra,
});

const exitMutate = vi.fn(async () => ({ failed: [] }));
const placeMutate = vi.fn(async () => ({}));
const toastError = vi.fn();
const toastMessage = vi.fn();
const toastSuccess = vi.fn();
const toastWarning = vi.fn();
const mockTicks: Record<string, { ltp: number; dayHigh?: number; dayLow?: number }> = {};
const mockMargin: { total?: number } = {};
let mockStops: unknown[] = [];
const setAutoExit = vi.fn(async () => ({}));
const setRates = vi.fn(async () => ({}));
const journeyQ = {
  data: {
    autoExitAtTarget: false, today: '2026-12-15',
    config: { startDate: '2026-12-15', startCapital: 100_000, rates: [{ from: '2026-12-15', targetPct: 5, reservePct: 25 }], fundAdds: [] },
  },
  refetch: vi.fn(),
};
let slPlan: unknown[] = [];
const planSl = vi.fn(async (_: { slPct: number | null }) => slPlan);
const applySl = vi.fn(async (_: { slPct: number | null }) => ({ updated: slPlan }));

vi.mock('sonner', () => ({ toast: { message: (...a: unknown[]) => toastMessage(...a), success: (...a: unknown[]) => toastSuccess(...a), warning: (...a: unknown[]) => toastWarning(...a), error: (...a: unknown[]) => toastError(...a) } }));
vi.mock('@/lib/trpc', () => ({
  trpc: {
    broker: {
      expiryList: { useQuery: () => ({ data: ['2026-12-22', '2026-12-29', '2027-01-05', '2027-06-29'] }) },
      feed: { resolveInstruments: { useQuery: () => ({ data: [{ name: 'NATURALGAS', securityId: 'NG1', exchange: 'MCX_COMM', mode: 'ticker' }] }) } },
      margin: { useQuery: () => ({ data: { available: 100_000, ...mockMargin }, refetch: vi.fn() }) },
      optionChain: {
        useQuery: () => ({
          data: { lotSize: 65, rows: [{ strike: 25_900, callSecurityId: 'C1', putSecurityId: 'P1', callLTP: 100, putLTP: 80 }] },
        }),
      },
    },
    executor: {
      placeTrade: { useMutation: () => ({ mutateAsync: placeMutate }) },
      planPanelStopLoss: { useMutation: () => ({ mutateAsync: planSl }) },
      applyPanelStopLoss: { useMutation: () => ({ mutateAsync: applySl, isPending: false }) },
    },
    journey: {
      get: {
        useQuery: () => journeyQ,
      },
      setRates: { useMutation: () => ({ mutateAsync: setRates, isPending: false }) },
      setAutoExit: { useMutation: () => ({ mutateAsync: setAutoExit, isPending: false }) },
    },
    myOrders: {
      exitLines: { useMutation: () => ({ mutateAsync: exitMutate }) },
      openStops: { useQuery: () => ({ data: mockStops }) },
    },
  },
}));
vi.mock('@/hooks/useFeedControl', () => ({ useFeedSubscriptions: () => {} }));
vi.mock('@/hooks/useTickStream', () => ({
  useTicksVersion: () => 0,
  getTickFromStore: (ex: string, id: string) => (ex === 'IDX_I' && id === '13' ? { ltp: 25_910 } : mockTicks[id]),
}));

beforeEach(() => {
  exitMutate.mockClear();
  placeMutate.mockClear();
  toastMessage.mockClear();
  window.localStorage.clear();
  slPlan = [];
  planSl.mockClear();
  applySl.mockClear();
});

describe('trade panel — pure rules', () => {
  it('lots = % of balance ÷ (price × lot), leaving room for charges and a 2% cushion', () => {
    // 50% of 1,00,000 = 50,000; one lot ≈ 100 × 1.02 × 65 = 6,630 → 7 lots
    expect(sizeLots(100_000, 50, 100, 65)).toBe(7);
    // exactly-fitting budget without cushion would allow 1 lot — cushion pushes it to 0
    expect(sizeLots(6_500, 100, 100, 65)).toBe(0);
    expect(sizeLots(0, 50, 100, 65)).toBe(0);
    expect(sizeLots(100_000, 50, 0, 65)).toBe(0);
    // Natural Gas (2026-12-16): one Dhan lot = 1,250 units → 50% of 1,00,000 at ₹20 = 1 lot (₹25,500 with cushion)
    expect(sizeLots(100_000, 50, 20, 1 * 1250)).toBe(1);
  });

  it('at-the-money rounds to the nearest 50; only Ctrl / ⌘ clicks send orders', () => {
    expect(atmStrike(25_874)).toBe(25_850);
    expect(atmStrike(25_876)).toBe(25_900);
    expect(atmStrike(0)).toBe(0);
    expect(isOrderClick({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(isOrderClick({ ctrlKey: false, metaKey: false })).toBe(false);
  });

  it('row money: % on capital used and on whole capital, before and after charges', () => {
    const m = rowMoney(line('A'), 110, 50_000);
    expect(m.points).toBe(10);
    expect(m.profit).toBe(650);
    expect(m.pctUsed).toBe(10); // 650 / 6,500
    expect(m.pctWhole).toBeCloseTo(1.3);
    expect(m.net).toBeLessThan(m.profit);
    expect(rowMoney(line('A'), 110, null).pctWhole).toBeNull();
  });
});

describe('trade panel — screen', () => {
  it('CALL on top, PUT below; strike starts at-the-money; default 50%', () => {
    const { container } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const halves = Array.from(container.querySelectorAll('[data-half]')).map((h) => h.getAttribute('data-half'));
    expect(halves).toEqual(['ce', 'pe']);
    const ce = container.querySelector('[data-half="ce"]')!;
    expect(ce.querySelector('[data-strike-pick]')!.textContent).toBe('25,900');
    expect(container.querySelector(`[data-testid="pct-${DEFAULT_PCT}"]`)!.hasAttribute('data-active')).toBe(true);
    expect(ce.querySelector('[data-lots]')!.textContent).toBe('7');
  });

  it('settings on top, then CALL, then PUT (balance strip moved to the top bar); one % choice sizes both halves', async () => {
    const { container, getByTestId } = render(<><TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} /><AppBarBalance /></>);
    const panel = getByTestId('trade-panel');
    const order = Array.from(panel.querySelectorAll('[data-half], [data-testid="trade-settings"], [data-testid="balance-strip"]'))
      .map((e) => e.getAttribute('data-half') ?? (e.getAttribute('data-testid') === 'balance-strip' ? 'balance' : 'settings'));
    expect(order).toEqual(['settings', 'ce', 'pe']);
    // the top bar section: day-open amount first, current Dhan amount next
    const strip = await waitFor(() => getByTestId('balance-strip'));
    expect(panel.contains(strip)).toBe(false);
    expect(strip.firstElementChild!.hasAttribute('data-now')).toBe(true);              // day open moved left (own cell)
    expect(strip.querySelector('[data-day-open]')).toBeNull();
    expect(strip.querySelector('[data-now]')!.textContent).toBe('₹1,00,000');
    // 50%: PUT 50,000 / (80 × 1.02 × 65) → 9 lots
    expect(container.querySelector('[data-half="pe"] [data-lots]')!.textContent).toBe('9');
    fireEvent.click(getByTestId('pct-10'));
    expect(container.querySelector('[data-half="ce"] [data-lots]')!.textContent).toBe('1');
    expect(container.querySelector('[data-half="pe"] [data-lots]')!.textContent).toBe('1');
  });

  it('expiry chips: only this month + next month (no label), nearest active; picking one switches', () => {
    expect(twoMonthExpiries(['2026-12-08', '2026-12-15', '2026-12-29', '2027-01-05', '2027-01-25', '2027-02-23', '2027-06-29'], '2026-12-15'))
      .toEqual(['2026-12-15', '2026-12-29', '2027-01-05', '2027-01-25']);
    expect(twoMonthExpiries(['2027-01-25', '2027-02-23', '2027-03-30'], '2027-01-26')).toEqual(['2027-02-23']);
    const { getByTestId, queryByTestId, queryByText } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const chips = Array.from(getByTestId('expiry-chips').querySelectorAll('button')).map((b) => b.textContent);
    expect(chips).toEqual(['22/12', '29/12', '05/01']);                         // June 2027 left out
    expect(queryByTestId('expiry-2027-06-29')).toBeNull();
    expect(getByTestId('expiry-2026-12-22').getAttribute('data-active')).toBe('true');
    fireEvent.click(getByTestId('expiry-2027-01-05'));
    expect(getByTestId('expiry-2027-01-05').getAttribute('data-active')).toBe('true');
    expect(getByTestId('expiry-2026-12-22').getAttribute('data-active')).toBeNull();
    expect(queryByText('Expiry')).toBeNull();                                    // label removed
  });

  it('size % and stop-loss % are remembered after a restart; expiry is not', () => {
    const first = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(first.getByTestId('pct-10'));
    fireEvent.change(first.getByTestId('sl-pct'), { target: { value: '30' } });
    fireEvent.click(first.getByTestId('expiry-2026-12-29'));
    first.unmount();
    const again = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(again.getByTestId('pct-10').getAttribute('data-active')).toBe('true');
    expect((again.getByTestId('sl-pct') as HTMLInputElement).value).toBe('30');
    expect(again.getByTestId('expiry-2026-12-22').getAttribute('data-active')).toBe('true');   // back to nearest
  });

  it('a broken saved value falls back to the default', () => {
    window.localStorage.setItem('t201.trade.pct', '"junk"');
    window.localStorage.setItem('t201.trade.slPct', '500');
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(getByTestId('pct-50').getAttribute('data-active')).toBe('true');
    expect((getByTestId('sl-pct') as HTMLInputElement).value).toBe('20');
  });

  it('250-day daily target % / reserve % are dropdowns in the settings strip; a pick saves straight away', async () => {
    const { getByTestId, queryByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(queryByTestId('journey-gear')).toBeNull();
    const t = getByTestId('day-target-pct') as HTMLSelectElement;
    const r = getByTestId('reserve-pct') as HTMLSelectElement;
    expect(getByTestId('trade-settings').contains(t)).toBe(true);
    expect(t.value).toBe('5');
    expect(r.value).toBe('25');
    expect(Array.from(t.options).map((o) => o.value)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    expect(Array.from(r.options).map((o) => o.value)).toEqual(['0', '5', '10', '15', '20', '25', '30', '35', '40', '45', '50']);
    fireEvent.change(t, { target: { value: '4' } });
    await waitFor(() => expect(setRates).toHaveBeenCalledWith({ targetPct: 4, reservePct: 25, fromDay: 1 }));   // from the current day only
    fireEvent.change(r, { target: { value: '0' } });
    await waitFor(() => expect(setRates).toHaveBeenLastCalledWith({ targetPct: 5, reservePct: 0, fromDay: 1 }));
  });

  it('auto exit at target + show all trades live in the strip', () => {
    const onShowAll = vi.fn();
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} onShowAll={onShowAll} />);
    expect((getByTestId('auto-exit') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(getByTestId('auto-exit'));
    expect(setAutoExit).toHaveBeenCalledWith({ on: true });
    expect((getByTestId('show-all-trades') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(getByTestId('show-all-trades'));
    expect(onShowAll).toHaveBeenCalledWith(true);
  });

  it('▲ / ▼ move the strike 50 points', () => {
    const onStrike = vi.fn();
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: 25_900 }} onStrike={onStrike} />);
    fireEvent.click(getByTestId('ce-up'));
    expect(onStrike).toHaveBeenCalledWith('ce', 25_950);
    fireEvent.click(getByTestId('pe-down'));
    expect(onStrike).toHaveBeenCalledWith('pe', 25_850);
  });

  it('stop loss is always on: no on/off box, % box always usable', () => {
    const { getByTestId, queryByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(queryByTestId('sl')).toBeNull();
    expect((getByTestId('sl-pct') as HTMLInputElement).disabled).toBe(false);
  });

  it('SL and Target % are picked from a 5–50% list (steps of 5)', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    for (const id of ['sl-pct', 'tgt-pct']) {
      const el = getByTestId(id) as HTMLSelectElement;
      expect(el.tagName).toBe('SELECT');
      expect(Array.from(el.options).map((o) => o.textContent)).toEqual(['5%', '10%', '15%', '20%', '25%', '30%', '35%', '40%', '45%', '50%']);
      expect(el.value).toBe('20');
    }
  });

  it('Buy: plain click only hints; Ctrl+click sends a MARKET, manual-exit order', async () => {
    expect(BUY_ENABLED).toBe(true);
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('ce-buy'));
    expect(placeMutate).not.toHaveBeenCalled();
    expect(toastMessage).toHaveBeenCalledWith('Hold Ctrl and click to buy');
    fireEvent.click(getByTestId('ce-buy'), { ctrlKey: true });
    expect(placeMutate).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'live', type: 'CALL_BUY', strike: 25_900, qty: 7, contractSecurityId: 'C1',
      orderType: 'MARKET', manualExitOnly: true, targetPrice: expect.any(Number), stopLossPrice: expect.any(Number), // stop always sent
      superOrder: false,  // Super order is OFF by default (Partha 2026-12-16)
    }));
  });

  it('NATURAL GAS tab: rows show both, Exit-all only Natural Gas, no buy without the MCX lot size, ₹5 strikes from the future\'s price; rows show only its trades', async () => {
    setMarketKey('naturalgas');
    mockTicks.NG1 = { ltp: 25_899 };   // made-up price → nearest ₹5 strike 25,900 (the mocked chain row)
    try {
      const nifty = line('N1');
      const ng = line('G1', { exchange: 'MCX_COMM' });
      const { getByTestId, container } = render(<TradePanel lines={[nifty, ng]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
      // rows show BOTH instruments (Partha 2026-12-16, option a); Natural Gas rows tagged NG
      expect(container.querySelector('[data-row="G1"] [data-ng]')).not.toBeNull();
      expect(container.querySelector('[data-row="N1"]')).not.toBeNull();
      expect(container.querySelector('[data-row="N1"] [data-ng]')).toBeNull();
      // Exit-all only closes this tab's instrument
      fireEvent.click(getByTestId('ce-exit-all'), { ctrlKey: true });
      expect(exitMutate).toHaveBeenCalledWith({ lineIds: ['G1'] });
      fireEvent.click(getByTestId('ce-buy'), { ctrlKey: true });
      // the (mocked) chain has no MCX lot size → never sized with a guess, no order
      expect(placeMutate).not.toHaveBeenCalled();
      expect((getByTestId('ce-buy') as HTMLButtonElement).disabled).toBe(true);   // 0 lots → greyed out
    } finally {
      delete mockTicks.NG1;
      setMarketKey('nifty');
    }
  });

  it('exit switches: SL ⇄ TSL, Target %, Super order — sent with the buy, remembered', async () => {
    const { getByTestId, queryByTestId, unmount } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect((getByTestId('super') as HTMLInputElement).checked).toBe(false);   // off by default
    expect(queryByTestId('tgt')).toBeNull();                                   // target always on
    expect(getByTestId('sl-mode').textContent).toBe('SL ⇄T');
    fireEvent.click(getByTestId('sl-mode'));                                 // → TSL
    expect(getByTestId('sl-mode').textContent).toBe('TSL ⇄T');
    fireEvent.change(getByTestId('tgt-pct'), { target: { value: '50' } });
    fireEvent.click(getByTestId('pe-buy'), { ctrlKey: true });              // PUT at 80
    expect(placeMutate).toHaveBeenLastCalledWith(expect.objectContaining({
      stopLossPrice: 64, targetPrice: 120, trailPercent: 20, superOrder: false,
    }));
    // Super order on → Dhan holds them; still the same levels
    await waitFor(() => expect((getByTestId('pe-buy') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(getByTestId('super'));
    fireEvent.click(getByTestId('pe-buy'), { ctrlKey: true });
    expect(placeMutate).toHaveBeenLastCalledWith(expect.objectContaining({ superOrder: true, targetPrice: 120 }));
    unmount();
    // remembered after a restart
    const again = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect((again.getByTestId('super') as HTMLInputElement).checked).toBe(true);
    expect(again.getByTestId('sl-mode').textContent).toBe('TSL ⇄T');
    expect((again.getByTestId('tgt-pct') as HTMLInputElement).value).toBe('50');
  });

  it('fixed SL sends no trailPercent', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('pe-buy'), { ctrlKey: true });
    expect((placeMutate.mock.calls.at(-1) as any)[0].trailPercent).toBeUndefined();
  });

  it('stop loss always sent as a price that % below the buy', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('pe-buy'), { ctrlKey: true });
    expect(placeMutate).toHaveBeenCalledWith(expect.objectContaining({ type: 'PUT_BUY', stopLossPrice: 64 })); // 80 − 20%
  });

  it('Exit needs Ctrl+click; a plain click only shows the hint', () => {
    const { getByTestId } = render(<TradePanel lines={[line('A')]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('exit-A'));
    expect(exitMutate).not.toHaveBeenCalled();
    expect(toastMessage).toHaveBeenCalledWith('Hold Ctrl and click to exit');
    fireEvent.click(getByTestId('exit-A'), { ctrlKey: true });
    expect(exitMutate).toHaveBeenCalledWith({ lineIds: ['A'] });
  });

  it('Open ⇄ Closed: one toggle; open view has Exit, closed view is dimmed with booked profit', () => {
    // all strike 25,900 here → same strike orders newest first
    const lines = [
      line('C1', { status: 'CLOSED', soldQty: 65, sellPrice: 120, closedAt: 5, buyTime: 1 }),
      line('O1', { buyTime: 2 }),
      line('C2', { status: 'CLOSED', soldQty: 65, sellPrice: 90, closedAt: 6, buyTime: 3 }),
      line('P1', { contract: { ...line('P1').contract, optionType: 'PE' } }),
    ];
    const { container, queryByTestId, getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ce = () => Array.from(container.querySelectorAll('[data-half="ce"] [data-row]'));
    expect(ce().map((r) => r.getAttribute('data-row'))).toEqual(['O1']);
    expect(getByTestId('ce-show-status').textContent).toBe('Open 1 ⇄');
    expect(queryByTestId('exit-O1')).not.toBeNull();
    fireEvent.click(getByTestId('ce-show-status'));
    expect(getByTestId('ce-show-status').textContent).toBe('Closed 2 ⇄');
    expect(ce().map((r) => r.getAttribute('data-row'))).toEqual(['C2', 'C1']);
    expect(ce().map((r) => r.getAttribute('data-row-status'))).toEqual(['closed', 'closed']);
    expect(queryByTestId('exit-C1')).toBeNull();
    // closed row shows its booked profit: (120 − 100) × 65 = +₹1,300
    expect(container.querySelector('[data-row="C1"] [data-pair="profit"]')!.textContent).toContain('+₹1,300');
    fireEvent.click(getByTestId('ce-show-status'));
    expect(ce().map((r) => r.getAttribute('data-row'))).toEqual(['O1']);
  });

  it('open and closed views each ordered by order time, newest first', () => {
    const c = (k: number) => ({ ...line('x').contract, strike: k });
    const lines = [
      line('O_LOW', { contract: c(25_850), buyTime: 9 }),
      line('O_HIGH', { contract: c(26_000), buyTime: 1 }),
      line('C_LOW', { contract: c(25_800), status: 'CLOSED', soldQty: 65, sellPrice: 110, closedAt: 5, buyTime: 8 }),
      line('C_HIGH_OLD', { contract: c(25_950), status: 'CLOSED', soldQty: 65, sellPrice: 110, closedAt: 5, buyTime: 2 }),
      line('C_HIGH_NEW', { contract: c(25_950), status: 'CLOSED', soldQty: 65, sellPrice: 110, closedAt: 6, buyTime: 3 }),
    ];
    const { container, getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ids = (sel: string) => Array.from(container.querySelectorAll(`[data-half="ce"] ${sel} [data-row]`)).map((r) => r.getAttribute('data-row'));
    // by order time, newest first — strike does not matter
    expect(ids('[data-open-block]')).toEqual(['O_LOW', 'O_HIGH']);
    fireEvent.click(getByTestId('ce-show-status'));
    expect(ids('[data-closed-block]')).toEqual(['C_LOW', 'C_HIGH_NEW', 'C_HIGH_OLD']);
  });

  it('toggles: default = open trades; Open ⇄ Closed + All/Gained/Lost button; total sums the rows shown', () => {
    const lines = [
      line('O_UP'),                                                                          // open, live 100 = buy → net −25 (charges) → lost
      line('W', { status: 'CLOSED', soldQty: 65, sellPrice: 120, closedAt: 5, sellCharges: 25 }),  // +1,300 / net +1,250
      line('L', { status: 'CLOSED', soldQty: 65, sellPrice: 90, closedAt: 6, sellCharges: 25 }),   // −650 / net −700
    ];
    const { container, getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ids = () => Array.from(container.querySelectorAll('[data-half="ce"] [data-row]')).map((r) => r.getAttribute('data-row'));
    const total = () => container.querySelector('[data-half="ce"] [data-pair="total"]')!.textContent;
    expect(ids()).toEqual(['O_UP']);
    expect(getByTestId('ce-show-status').getAttribute('data-mode')).toBe('open');
    expect(getByTestId('ce-show-status').className).toContain('bg-info-cyan');
    fireEvent.click(getByTestId('ce-show-status'));
    expect(getByTestId('ce-show-status').className).toContain('bg-muted');
    expect(ids()).toEqual(['W', 'L']);
    expect(total()).toContain('+₹650');            // 1,300 − 650 before charges
    // ONE result button, right end: All → Gained → Lost (after charges)
    const res = getByTestId('ce-show-result');
    expect(res.textContent).toBe('All 2 ⇄');
    expect(res.parentElement!.lastElementChild).toBe(res);
    // total sits in the centre of that header row; no total row at the bottom
    const header = res.parentElement!.parentElement!;
    expect(header.children[1].getAttribute('data-pair')).toBe('total');
    expect(container.querySelector('[data-total]')).toBeNull();
    expect(res.className).toContain('bg-secondary');
    fireEvent.click(res);
    expect(res.textContent).toBe('Gained 1 ⇄');
    expect(res.className).toContain('bg-bullish');
    expect(ids()).toEqual(['W']);
    expect(total()).toContain('+₹1,300');
    expect(container.querySelector('[data-half="ce"] [data-pair="total"]')!.getAttribute('data-total-count')).toBe('1');
    // remembered after a restart
    expect(JSON.parse(window.localStorage.getItem('t201.trade.rowFilter')!)).toEqual({ open: false, closed: true, gained: true, lost: false });
    fireEvent.click(res);
    expect(res.textContent).toBe('Lost 1 ⇄');
    expect(res.className).toContain('bg-bearish');
    expect(ids()).toEqual(['L']);
    fireEvent.click(res);
    expect(res.textContent).toBe('All 2 ⇄');
    expect(ids()).toEqual(['W', 'L']);
  });

  it('Time column right after #, on open AND closed rows (IST); no "closed" tag', () => {
    const buy = Date.UTC(2026, 11, 15, 9, 9, 8);   // 14:39:08 IST
    const lines = [line('W', { status: 'CLOSED', soldQty: 65, sellPrice: 120, buyTime: buy, closedAt: buy + 5_000 })];
    const { container, getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('ce-show-status'));
    const t = container.querySelector('[data-row="W"] [data-time]')!;
    expect(t.textContent).toBe('14:39');
    expect(t.getAttribute('title')).toBe('Bought 14:39:08 · sold 14:39:13');
    expect(container.querySelector('[data-row="W"]')!.textContent).not.toContain('closed');
    // second cell of the row = time; headings follow the same order
    expect(container.querySelector('[data-row="W"]')!.children[1]).toBe(t);
    expect(Array.from(container.querySelector('[data-half="ce"] [data-col-head]')!.children).slice(0, 3).map((e) => e.textContent)).toEqual(['#', 'Time', 'Strike']);
    // open trade shows its time too
    fireEvent.click(getByTestId('ce-show-status'));
  });

  it('open rows show their order time too', () => {
    const buy = Date.UTC(2026, 11, 15, 4, 0, 0);   // 09:30 IST
    const { container } = render(<TradePanel lines={[line('O', { buyTime: buy })]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(container.querySelector('[data-row="O"] [data-time]')!.textContent).toBe('09:30');
    expect(container.querySelector('[data-row="O"] [data-time]')!.getAttribute('title')).toBe('Bought 09:30:00');
  });

  it('switching Closed → Open resets the result button to All', () => {
    const lines = [line('O1'), line('W', { status: 'CLOSED', soldQty: 65, sellPrice: 120, closedAt: 5 })];
    const { getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('ce-show-status'));          // → Closed
    fireEvent.click(getByTestId('ce-show-result'));          // → Gained
    expect(getByTestId('ce-show-result').getAttribute('data-mode')).toBe('gained');
    fireEvent.click(getByTestId('ce-show-status'));          // → Open
    expect(getByTestId('ce-show-status').getAttribute('data-mode')).toBe('open');
    expect(getByTestId('ce-show-result').getAttribute('data-mode')).toBe('all');
  });

  it('an old saved filter with both Open and Closed on falls back to the default (open)', () => {
    window.localStorage.setItem('t201.trade.rowFilter', JSON.stringify({ open: true, closed: true, gained: true, lost: true }));
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(getByTestId('ce-show-status').getAttribute('data-mode')).toBe('open');
  });

  it('header line: strike left, lots · cost centre, price + Buy right; no expiry date there', () => {
    const { container } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const price = container.querySelector('[data-half="ce"] [data-price]')!;
    expect(price.textContent).toBe('₹100.00');
    const right = price.parentElement!;
    const header = right.parentElement!;
    expect(header.textContent).not.toContain('exp');
    expect(header.querySelector('[data-strike-pick]')).not.toBeNull();
    // price then Buy, together at the right end
    expect(header.lastElementChild).toBe(right);
    expect(right.firstElementChild).toBe(price);
    expect(right.lastElementChild!.getAttribute('data-testid')).toBe('ce-buy');
    // lots · ₹cost in the centre of the same line (strike left, price right)
    const kids = Array.from(header.children);
    expect(kids).toHaveLength(3);
    expect(kids[1].hasAttribute('data-lots-box')).toBe(true);
    expect(kids[1].textContent).toContain('7 lots');
  });

  it('balance strip: values only (words in tooltips), green on a profit day with the day gain % at the end', async () => {
    // closed +1,300 before charges − 50 charges = +1,250 after charges; day open = 1,00,000 → +1.25%
    const lines = [line('W', { status: 'CLOSED', soldQty: 65, sellPrice: 120, closedAt: 5, sellCharges: 25 })];
    const { getByTestId } = render(<><TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} /><AppBarDayOpen /><AppBarBalance /></>);
    const strip = await waitFor(() => getByTestId('balance-strip'));
    await waitFor(() => expect(strip.getAttribute('data-day')).toBe('profit'));
    expect(strip.className).toContain('text-bullish');
    expect(strip.className).not.toContain('bg-');                            // no background
    expect(strip.textContent).not.toMatch(/available|day open/i);
    expect(getByTestId('appbar-day-open').querySelector('[data-day-open]')!.getAttribute('title')).toMatch(/At day open/);
    expect(strip.querySelector('[data-now]')!.getAttribute('title')).toMatch(/Dhan available now/);
    const gain = strip.querySelector('[data-day-gain]')!;
    expect(gain.textContent).toBe('+1.25%');
    expect(strip.lastElementChild).toBe(gain);                               // gain % at the end
  });

  it('day open = Dhan start-of-day balance, even over a stale saved morning reading', async () => {
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    window.localStorage.setItem(`t201.dayOpenBalance.${today}`, '50000');   // wrong early reading
    mockMargin.total = 87_758.22;                                             // Dhan sodLimit
    try {
      const { getByTestId } = render(<><TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} /><AppBarDayOpen /></>);
      const cell = await waitFor(() => getByTestId('appbar-day-open'));
      await waitFor(() => expect(cell.querySelector('[data-day-open]')!.textContent).toMatch(/87,758/));
      expect(window.localStorage.getItem(`t201.dayOpenBalance.${today}`)).toBe('87758.22');
    } finally { delete mockMargin.total; }
  });

  it('balance strip turns red on a loss day; gone when the trade panel closes', async () => {
    const lines = [line('L', { status: 'CLOSED', soldQty: 65, sellPrice: 90, closedAt: 5 })];
    const { getByTestId, queryByTestId, rerender } = render(<><TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} /><AppBarBalance /></>);
    await waitFor(() => expect(getByTestId('balance-strip').getAttribute('data-day')).toBe('loss'));
    rerender(<AppBarBalance />);
    await waitFor(() => expect(queryByTestId('balance-strip')).toBeNull());
  });

  it('Exit all CALLs takes every open call, Ctrl only', () => {
    const lines = [line('A'), line('B'), line('P', { contract: { ...line('P').contract, optionType: 'PE' } })];
    const { getByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.click(getByTestId('ce-exit-all'));
    expect(exitMutate).not.toHaveBeenCalled();
    fireEvent.click(getByTestId('ce-exit-all'), { ctrlKey: true });
    expect(exitMutate).toHaveBeenCalledWith({ lineIds: ['A', 'B'] });
  });
});

describe('trade panel — stop loss on trades already open', () => {
  const row = (id: string, exitsNow = false) => ({
    tradeId: id, label: `NIFTY 25900 ${id}`, entryPrice: 100, ltp: exitsNow ? 75 : 110, oldSL: null, newSL: 80, exitsNow,
  });
  const panel = () => render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);

  const setPct = (g: (id: string) => HTMLElement, v: string) => fireEvent.change(g('sl-pct'), { target: { value: v } });

  it('no open panel trades → setting just changes, no popup', async () => {
    const { getByTestId, queryByTestId } = panel();
    setPct(getByTestId, '25');
    await waitFor(() => expect(planSl).toHaveBeenCalledWith({ slPct: 25 }), { timeout: 2000 });
    expect(queryByTestId('sl-confirm')).toBeNull();
    expect(applySl).not.toHaveBeenCalled();
  });

  it('changing the % with open trades asks first; Confirm applies it; a trade already below is flagged', async () => {
    slPlan = [row('T1'), row('T2', true)];
    const { getByTestId } = panel();
    setPct(getByTestId, '25');
    await waitFor(() => getByTestId('sl-confirm'), { timeout: 2000 });
    expect(getByTestId('sl-confirm').textContent).toContain('Set 25% stop loss on 2 open trades?');
    expect(getByTestId('sl-exits-now').textContent).toContain('1 trade is already below');
    fireEvent.click(getByTestId('sl-ok'));
    await waitFor(() => expect(applySl).toHaveBeenCalledWith({ slPct: 25 }));
  });

  it('Cancel keeps the old stop loss and puts the % back', async () => {
    slPlan = [row('T1')];
    const { getByTestId, queryByTestId } = panel();
    setPct(getByTestId, '25');
    await waitFor(() => getByTestId('sl-confirm'), { timeout: 2000 });
    fireEvent.click(getByTestId('sl-cancel'));
    expect(queryByTestId('sl-confirm')).toBeNull();
    expect((getByTestId('sl-pct') as HTMLInputElement).value).toBe('20');
    expect(applySl).not.toHaveBeenCalled();
  });
});

describe('trade panel — keyboard (Shift + arrow)', () => {
  const key = (k: string, o: Partial<KeyboardEventInit> = {}) =>
    fireEvent.keyDown(window, { key: k, shiftKey: true, ...o });
  const pe = (id: string) => line(id, { contract: { label: id, underlying: 'NIFTY', strike: 25900, optionType: 'PE', expiry: '2026-12-22', lotSize: 65 } });

  it('tradeKey: Shift + arrow only — not plain, not with Ctrl/Alt, not while typing', () => {
    const ev = (o: any) => ({ key: 'ArrowUp', shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, target: null, ...o });
    expect(tradeKey(ev({}))).toEqual({ side: 'ce', act: 'buy' });                            // Shift+↑ = CALL buy
    expect(tradeKey(ev({ key: 'ArrowDown' }))).toEqual({ side: 'pe', act: 'buy' });          // Shift+↓ = PUT buy
    expect(tradeKey(ev({ key: 'ArrowLeft' }))).toEqual({ side: 'ce', act: 'exit' });
    expect(tradeKey(ev({ key: 'ArrowRight' }))).toEqual({ side: 'pe', act: 'exit' });
    expect(tradeKey(ev({ shiftKey: false }))).toEqual({ side: 'ce', act: 'select' });            // plain ↑ = CALL side
    expect(tradeKey(ev({ shiftKey: false, key: 'ArrowDown' }))).toEqual({ side: 'pe', act: 'select' });
    expect(tradeKey(ev({ shiftKey: false, key: 'ArrowLeft' }))).toBeNull();
    expect(tradeKey(ev({ ctrlKey: true }))).toBeNull();
    expect(tradeKey(ev({ key: 'b' }))).toBeNull();
    expect(tradeKey(ev({ target: document.createElement('input') }))).toBeNull();
    expect(tradeKey(ev({ target: document.createElement('select') }))).toBeNull();
  });

  it('Shift+↑ = switch to CALL + buy CALL; Shift+↓ = switch to PUT + buy PUT', async () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const activeOf = () => (['ce', 'pe'] as const).find((s) => getByTestId(`${s}-buy`).closest('[data-half]')?.getAttribute('data-active') === 'true');
    expect(getByTestId('ce-buy').textContent).toContain('⇧↑');                // each button shows its own key
    expect(getByTestId('pe-buy').textContent).toContain('⇧↓');
    await waitFor(() => expect((getByTestId('pe-buy') as HTMLButtonElement).disabled).toBe(false));
    key('ArrowDown');
    expect(placeMutate).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'PUT_BUY', manualExitOnly: true, orderType: 'MARKET' }));
    expect(activeOf()).toBe('pe');
    key('ArrowUp');
    expect(placeMutate).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'CALL_BUY', manualExitOnly: true, orderType: 'MARKET' }));
    expect(activeOf()).toBe('ce');
    expect(placeMutate).toHaveBeenCalledTimes(2);
  });

  it('no repeat: a held key or a second press while sending places ONE order', () => {
    render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    key('ArrowUp');
    key('ArrowUp', { repeat: true });
    key('ArrowUp');                              // still sending
    expect(placeMutate).toHaveBeenCalledTimes(1);
  });

  it('plain arrows / typing in a box do nothing', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    key('ArrowUp', { shiftKey: false });
    fireEvent.keyDown(getByTestId('sl-pct'), { key: 'ArrowUp', shiftKey: true });
    expect(placeMutate).not.toHaveBeenCalled();
  });

  it('Shift+← exits all open CALLs, Shift+→ all open PUTs; none open → just a note', () => {
    render(<TradePanel lines={[line('C1'), line('C2'), pe('P1')]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    key('ArrowLeft');
    expect(exitMutate).toHaveBeenLastCalledWith({ lineIds: ['C1', 'C2'] });
    key('ArrowRight');
    expect(exitMutate).toHaveBeenLastCalledWith({ lineIds: ['P1'] });
  });

  it('X flips auto exit at target (not while typing)', async () => {
    setAutoExit.mockClear();
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    fireEvent.keyDown(getByTestId('sl-pct'), { key: 'x' });                    // typing: nothing
    expect(setAutoExit).not.toHaveBeenCalled();
    key('x', { shiftKey: false });
    await waitFor(() => expect(setAutoExit).toHaveBeenCalledWith({ on: true }));   // it was off
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Auto exit activated'));
    expect(getByTestId('auto-exit').parentElement!.textContent).toContain('X');
  });

  it('T toggles SL ⇄ TSL; S toggles Super order — the buy follows both', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const mode = () => getByTestId('sl-mode').getAttribute('data-mode');
    const sup = getByTestId('super') as HTMLInputElement;
    expect(mode()).toBe('SL');
    key('t', { shiftKey: false });
    expect(mode()).toBe('TSL');
    expect(toastMessage).toHaveBeenLastCalledWith('Trailing stop loss activated');
    expect(sup.checked).toBe(false);   // off by default (Partha 2026-12-16)
    key('s', { shiftKey: false });
    expect(sup.checked).toBe(true);
    expect(toastMessage).toHaveBeenLastCalledWith('Super order activated');
    fireEvent.keyDown(getByTestId('sl-pct'), { key: 's' });                    // typing: nothing
    expect(sup.checked).toBe(true);
    key('ArrowUp');
    expect(placeMutate).toHaveBeenLastCalledWith(expect.objectContaining({ trailPercent: 20, superOrder: true }));
    key('t', { shiftKey: false });
    expect(mode()).toBe('SL');
    expect(toastMessage).toHaveBeenLastCalledWith('Stop loss activated');
    key('s', { shiftKey: false });
    expect(sup.checked).toBe(false);
    expect(toastMessage).toHaveBeenLastCalledWith('Super order deactivated');
  });

  it('Use Capital keys: first digit; 1 toggles 100 ⇄ 10, 5 toggles 50 ⇄ 5', () => {
    expect(pctForKey('1', 50)).toBe(100);
    expect(pctForKey('1', 100)).toBe(10);
    expect(pctForKey('1', 10)).toBe(100);
    expect(pctForKey('5', 25)).toBe(50);
    expect(pctForKey('5', 50)).toBe(5);
    expect(pctForKey('5', 5)).toBe(50);
    expect(pctForKey('7', 5)).toBe(75);
    expect(pctForKey('2', 75)).toBe(25);
    expect(pctForKey('9', 50)).toBeNull();
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const on = (p: number) => getByTestId(`pct-${p}`).hasAttribute('data-active');
    key('1', { shiftKey: false });
    expect(on(100)).toBe(true);
    key('1', { shiftKey: false });
    expect(on(10)).toBe(true);
    key('5', { shiftKey: false });
    expect(on(50)).toBe(true);
    key('5', { shiftKey: false });
    expect(on(5)).toBe(true);
    expect(toastMessage).toHaveBeenLastCalledWith('Use Capital 5%');
    fireEvent.keyDown(getByTestId('sl-pct'), { key: '7' });                    // typing: nothing
    expect(on(5)).toBe(true);
  });

  it('dropdown / tickbox with the cursor: trade key shows "keys paused"; picking hands the cursor back', () => {
    toastWarning.mockClear();
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const sl = getByTestId('sl-pct') as HTMLSelectElement;
    sl.focus();
    fireEvent.keyDown(sl, { key: 'ArrowUp', shiftKey: true });
    expect(placeMutate).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalledWith('Keys paused — click outside the box first', expect.anything());
    fireEvent.keyDown(sl, { key: 'Tab' });                                       // not a trade key: no message
    expect(toastWarning).toHaveBeenCalledTimes(1);
    fireEvent.change(sl, { target: { value: '30' } });
    expect(document.activeElement).not.toBe(sl);                                 // cursor released
    const sup = getByTestId('super') as HTMLInputElement;
    sup.focus();
    fireEvent.click(sup);
    expect(document.activeElement).not.toBe(sup);
  });

  it('hold Space → preview of the next order (current settings); release → closes; never places an order', () => {
    const { queryByTestId, getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(queryByTestId('order-preview')).toBeNull();
    key(' ', { shiftKey: false });
    const box = getByTestId('order-preview');
    const v = (k: string) => box.querySelector(`[data-peek="${k}"]`)!.textContent;
    expect(v('Side')).toBe('CALL (CE)');
    expect(v('Strike')).toBe('NIFTY 25,900');
    expect(v('Use Capital')).toBe(`${DEFAULT_PCT}%`);
    expect(v('Lots')).toMatch(/^7 × 65/);
    expect(v('Stop loss')).toMatch(/^20%/);
    expect(v('Target')).toMatch(/^20%/);
    expect(v('Super order')).toMatch(/^Off/);   // off by default (Partha 2026-12-16)
    key(' ', { shiftKey: false, repeat: true });                              // still held
    expect(queryByTestId('order-preview')).not.toBeNull();
    fireEvent.keyUp(window, { key: ' ' });
    expect(queryByTestId('order-preview')).toBeNull();
    // follows the settings: PUT side + TSL
    key('ArrowDown', { shiftKey: false });
    key('t', { shiftKey: false });
    key(' ', { shiftKey: false });
    expect(getByTestId('order-preview').querySelector('[data-peek="Side"]')!.textContent).toBe('PUT (PE)');
    expect(getByTestId('order-preview').querySelector('[data-peek="Trailing stop"]')).not.toBeNull();
    fireEvent.keyUp(window, { key: ' ' });
    expect(placeMutate).not.toHaveBeenCalled();
  });

  it('hold ? → key help; let go → closes', () => {
    const { queryByTestId, getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(queryByTestId('key-help')).toBeNull();
    key('?');
    const keys = Array.from(getByTestId('key-help').querySelectorAll('[data-help-key]')).map((k) => k.textContent);
    expect(keys).toEqual(['↑ / ↓', 'Shift + ↑', 'Shift + ↓', 'Shift + ←', 'Shift + →', '1 / 7 / 5 / 2', 'S', 'T', 'X', 'Space (hold)', '? (hold)']);
    key('?', { repeat: true });
    expect(queryByTestId('key-help')).not.toBeNull();
    fireEvent.keyUp(window, { key: '?' });
    expect(queryByTestId('key-help')).toBeNull();
    key('?');
    fireEvent.keyUp(window, { key: '/' });                                    // Shift let go first
    expect(queryByTestId('key-help')).toBeNull();
    expect(placeMutate).not.toHaveBeenCalled();
  });

  it('plain ↑ / ↓ switch the active side (tint) — never an order', () => {
    const { container } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const half = (s: string) => container.querySelector(`[data-half="${s}"]`)!;
    expect(half('ce').getAttribute('data-active')).toBe('true');
    key('ArrowDown', { shiftKey: false });
    expect(half('pe').getAttribute('data-active')).toBe('true');
    expect(half('ce').getAttribute('data-active')).toBeNull();
    key('ArrowUp', { shiftKey: false });
    expect(half('ce').getAttribute('data-active')).toBe('true');
    expect(placeMutate).not.toHaveBeenCalled();
  });

  it('active side: open trades → that side tinted; none open → CALL', () => {
    expect(activeSidesOf([])).toEqual({ ce: true, pe: false });
    expect(activeSidesOf([pe('P1')])).toEqual({ ce: false, pe: true });
    expect(activeSidesOf([line('C1'), pe('P1')])).toEqual({ ce: true, pe: true });
    const { container } = render(<TradePanel lines={[pe('P1')]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    expect(container.querySelector('[data-half="pe"]')!.className).toContain('bg-bearish/[0.05]');
    expect(container.querySelector('[data-half="ce"]')!.getAttribute('data-active')).toBeNull();
  });
});

describe('trade panel — points scale', () => {
  afterEach(() => { for (const k of Object.keys(mockTicks)) delete mockTicks[k]; });

  it('scaleModel: points from 0, ±100 to start, grows in steps of 5 keeping 0 in the middle', () => {
    expect(scaleModel(0, { ltp: 10 })).toBeNull();
    expect(scaleModel(100, { ltp: 120, high: 140, low: 90 })).toEqual({ range: 100, high: 40, low: -10, now: 20, nowPct: 20, others: [] });
    expect(scaleModel(100, { ltp: 230, high: 262, low: 95 })!.range).toBe(165);   // +162 → ±165
    expect(scaleModel(200, { ltp: 50, high: 210, low: 40 })!.range).toBe(160);    // −160 → ±160
    expect(scaleModel(100, { ltp: 100, others: [80] })!.others).toEqual([-20]);
  });

  it('no open trade: 0 = current price of the picked strike; H / L from its premium', () => {
    mockTicks.C1 = { ltp: 100, dayHigh: 130, dayLow: 70 };
    const { getAllByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ce = getAllByTestId('point-scale')[0];
    expect(ce.getAttribute('data-range')).toBe('100');
    expect(ce.querySelector('[data-mark="high"]')!.textContent).toBe('H +30');
    expect(ce.querySelector('[data-mark="low"]')!.textContent).toBe('L −30');
    expect(ce.querySelector('[data-mark="now"]')!.getAttribute('data-pts')).toBe('0');
  });

  it('open trades: newest buy price = 0, its strike premium; older trades as ticks', () => {
    mockTicks.A = { ltp: 150, dayHigh: 260, dayLow: 60 };
    const lines = [line('A', { buyPrice: 120, buyTime: 2 }), line('B', { buyPrice: 100, buyTime: 1 })];
    const { getAllByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ce = getAllByTestId('point-scale')[0];
    expect(ce.querySelector('[data-mark="now"]')!.textContent).toBe('+30 · +25%');  // 150 − 120 = +30 = +25%
    expect(ce.getAttribute('data-from')).toBe('open');
    expect(ce.querySelector('[data-mark="high"]')!.textContent).toBe('H +140');
    expect(ce.getAttribute('data-range')).toBe('140');                           // grew past 100, step 5
    expect(ce.querySelector('[data-mark="other"]')!.getAttribute('data-pts')).toBe('-20');
  });

  it('no open trade: 0 = buy price of the LAST closed trade — the pullback since then, points + %', () => {
    mockTicks.Z = { ltp: 80, dayHigh: 130, dayLow: 70 };
    const lines = [line('Z', { buyPrice: 100, buyTime: 5, status: 'CLOSED' as any, soldQty: 65, sellPrice: 110, closedAt: 6 }),
                   line('Y', { buyPrice: 90, buyTime: 1, status: 'CLOSED' as any, soldQty: 65, sellPrice: 95, closedAt: 2 })];
    const { getAllByTestId } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const ce = getAllByTestId('point-scale')[0];
    expect(ce.getAttribute('data-from')).toBe('closed');
    expect(ce.querySelector('[data-mark="now"]')!.textContent).toBe('−20 · −20%');   // 80 vs last buy 100
  });
});

describe('trade panel — Buy column', () => {
  it('each row shows its buy price after Lots; closed rows show the sell price on hover', () => {
    const lines = [line('A', { buyPrice: 13.05 }),
                   line('B', { buyPrice: 18.7, buyTime: 0, status: 'CLOSED' as any, soldQty: 65, sellPrice: 24.1, closedAt: 2 })];
    const { container } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const head = Array.from(container.querySelector('[data-half="ce"] [data-col-head]')!.children).map((e) => e.textContent);
    expect(head.slice(3, 6)).toEqual(['Lots', 'Buy', 'Points']);
    expect(container.querySelector('[data-row="A"] [data-buy]')!.textContent).toBe('13.05');
    expect(container.querySelector('[data-row="A"] [data-buy]')!.getAttribute('title')).toBe('Bought ₹13.05');
    fireEvent.click(container.querySelector('[data-testid="ce-show-status"]')!);   // Open → Closed view
    expect(container.querySelector('[data-row="B"] [data-buy]')!.getAttribute('title')).toBe('Bought ₹18.70 · sold ₹24.10');
  });
});

describe('trailing stop — secured profit (Partha 2026-12-16)', () => {
  it('Dhan super order: stop moves one step for every step the price rises above the buy', () => {
    const t = { entry: 100, stop: 90, peak: 103.5, kind: 'super' as const, jump: 1 };
    expect(trailedStop(t, null)).toBe(93);              // 3 full steps
    expect(trailedStop(t, 112)).toBe(102);              // new high from the live price
    expect(securedRupees(t, 112, 65)).toBe(130);        // (102 − 100) × 65
    expect(trailedStop({ ...t, peak: 95 }, 95)).toBe(90); // never below the start
  });
  it('app trailing stop: % below the high, never below the starting stop', () => {
    const t = { entry: 100, stop: 90, peak: 120, kind: 'app' as const, trailPct: 10 };
    expect(trailedStop(t, null)).toBe(108);
    expect(trailedStop({ ...t, peak: 101 }, null)).toBe(90.9);
    expect(trailedStop({ ...t, peak: null }, 50)).toBe(90);
  });
  it('fixed stop never moves → shows the risk', () => {
    expect(securedRupees({ entry: 100, stop: 90, peak: 150, kind: 'fixed' }, 150, 65)).toBe(-650);
  });
});

describe('trade panel — Locked column', () => {
  afterEach(() => { mockStops = []; delete mockTicks.A; delete mockTicks.B; });
  it('open rows show profit locked (green) or at risk (red); no stop → dash', () => {
    mockStops = [
      { lineIds: ['A'], entry: 100, stop: 90, peak: 115, kind: 'super', jump: 1 },
      { lineIds: ['B'], entry: 100, stop: 90, peak: 100, kind: 'fixed' },
    ];
    mockTicks.A = { ltp: 110 };
    const lines = [line('A'), line('B', { buyTime: 0 }), line('C', { buyTime: 2 })];
    const { container } = render(<TradePanel lines={lines} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    const head = Array.from(container.querySelector('[data-half="ce"] [data-col-head]')!.children).map((e) => e.textContent);
    expect(head.slice(-2)).toEqual(['Locked', '']);
    const a = container.querySelector('[data-row="A"] [data-locked]')!;
    expect(a.textContent).toBe('+₹325');                // 15 steps: stop 90 → 105 → (105 − 100) × 65
    expect(a.className).toContain('text-bullish');
    const b = container.querySelector('[data-row="B"] [data-locked]')!;
    expect(b.textContent).toBe('−₹650');
    expect(b.className).toContain('text-bearish');
    expect(container.querySelector('[data-row="C"] [data-locked]')!.textContent).toBe('—');
  });
});

describe('reserve guard (Partha 2026-12-16)', () => {
  it('buys never use more than planner capital minus open trades; reserve in Dhan stays out', () => {
    expect(tradableBalance(70_000, 68_000, 0)).toBe(68_000);       // ₹2,000 reserve still in Dhan → kept out
    expect(tradableBalance(40_000, 68_000, 20_000)).toBe(40_000);  // Dhan has less → Dhan wins
    expect(tradableBalance(60_000, 68_000, 20_000)).toBe(48_000);
    expect(tradableBalance(10_000, 5_000, 9_000)).toBe(0);         // never below 0
    expect(tradableBalance(50_000, null, 0)).toBe(50_000);         // no planner → Dhan as before
  });
  it('the strip shows the tradable amount and the reserve kept out', () => {
    const { getByTestId } = render(<TradePanel lines={[]} strikes={{ ce: null, pe: null }} onStrike={() => {}} />);
    // test planner: ₹1,00,000 start, nothing banked → tradable = min(Dhan ₹1,00,000, ₹1,00,000)
    expect(getByTestId('tradable').textContent).toContain('₹1,00,000');
  });
});
