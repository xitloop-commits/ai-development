// The 10 biggest Nifty 50 stocks - used by the on-screen box and the silent lead test.
export interface Heavyweight { symbol: string; securityId: string; weight: number }

// NSE_EQ security ids verified via stocks.search 2026-12-17.
// Weights: smart-investing.in, 16 Dec 2026 (unofficial, close to NSE's).
export const HEAVYWEIGHTS: Heavyweight[] = [
  { symbol: 'RELIANCE', securityId: '2885', weight: 8.34 },
  { symbol: 'HDFCBANK', securityId: '1333', weight: 6.74 },
  { symbol: 'BHARTIARTL', securityId: '10604', weight: 6.27 },
  { symbol: 'ICICIBANK', securityId: '4963', weight: 5.84 },
  { symbol: 'SBIN', securityId: '3045', weight: 4.93 },
  { symbol: 'TCS', securityId: '11536', weight: 4.61 },
  { symbol: 'BAJFINANCE', securityId: '317', weight: 3.4 },
  { symbol: 'LT', securityId: '11483', weight: 2.92 },
  { symbol: 'KOTAKBANK', securityId: '1922', weight: 2.55 },
  { symbol: 'HINDUNILVR', securityId: '1394', weight: 2.54 },
];
