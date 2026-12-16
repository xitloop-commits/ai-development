/**
 * Which instrument the main screen shows — NIFTY or NATURAL GAS (Partha 2026-12-16).
 *
 * The tabs sit on the strike line (middle column); the trade panel follows the
 * same choice. Remembered across reloads (localStorage).
 */
import { useMemo, useSyncExternalStore } from 'react';
import { trpc } from '@/lib/trpc';
import type { LedgerLine } from '@shared/orderLedger';

export type MarketKey = 'nifty' | 'naturalgas';

export interface DeskMarket {
  key: MarketKey;
  /** Tab text. */
  label: string;
  /** Short name in toasts / waiting text. */
  short: string;
  /** Underlying for expiry list / option chain / live price (Nifty index or the NG future). */
  underlyingId: string;
  underlyingSeg: string;
  /** Where the option legs trade. */
  optionSeg: string;
  /** Instrument name sent with an order (the executor routes NATURAL… to MCX). */
  instrument: string;
  /** Strike step and the bigger "major" tick. */
  step: number;
  major: number;
  /** Strikes shown each side of the centre (before widening). */
  halfSteps: number;
}

export const NIFTY_MARKET: DeskMarket = {
  key: 'nifty', label: 'NIFTY', short: 'NIFTY',
  underlyingId: '13', underlyingSeg: 'IDX_I', optionSeg: 'NSE_FNO', instrument: 'NIFTY50',
  step: 50, major: 100, halfSteps: 6,
};

/** underlyingId is filled in at run time (the nearest Natural Gas future). */
export const NATURALGAS_MARKET: DeskMarket = {
  key: 'naturalgas', label: 'NATURAL GAS', short: 'NATURAL GAS',
  underlyingId: '', underlyingSeg: 'MCX_COMM', optionSeg: 'MCX_COMM', instrument: 'NATURALGAS',
  step: 5, major: 10, halfSteps: 6,
};

const KEY = 'desk.market';
const listeners = new Set<() => void>();
let current: MarketKey = (() => {
  try { return window.localStorage.getItem(KEY) === 'naturalgas' ? 'naturalgas' : 'nifty'; } catch { return 'nifty'; }
})();

export function getMarketKey(): MarketKey { return current; }
export function setMarketKey(k: MarketKey): void {
  if (k === current) return;
  current = k;
  try { window.localStorage.setItem(KEY, k); } catch { /* ignore */ }
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }

export function useMarketKey(): MarketKey {
  return useSyncExternalStore(subscribe, getMarketKey, getMarketKey);
}

/** Lines of one instrument: Natural Gas = MCX orders; Nifty = everything else (as before). */
export function linesOf(lines: LedgerLine[], key: MarketKey): LedgerLine[] {
  return key === 'naturalgas'
    ? lines.filter((l) => l.exchange === 'MCX_COMM')
    : lines.filter((l) => l.exchange !== 'MCX_COMM');
}

/** True when the instrument has an open trade (the dot on its tab). */
export function hasOpen(lines: LedgerLine[], key: MarketKey): boolean {
  return linesOf(lines, key).some((l) => l.status === 'OPEN');
}

/** The chosen market, with the Natural Gas future's id resolved. */
export function useDeskMarket(): DeskMarket {
  const key = useMarketKey();
  const futs = trpc.broker.feed.resolveInstruments.useQuery(
    undefined,
    { enabled: key === 'naturalgas', staleTime: 10 * 60_000, refetchOnWindowFocus: false },
  );
  const ngId = String(((futs.data as any[] | undefined) ?? []).find((r) => /NATURAL/i.test(r?.name ?? ''))?.securityId ?? '');
  return useMemo(
    () => (key === 'naturalgas' ? { ...NATURALGAS_MARKET, underlyingId: ngId } : NIFTY_MARKET),
    [key, ngId],
  );
}
