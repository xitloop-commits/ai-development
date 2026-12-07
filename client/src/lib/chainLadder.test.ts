import { describe, it, expect } from 'vitest';
import {
  marketLean,
  whoIsActingNow,
  atmIndex,
  isNseSessionIST,
  isSuddenMove,
  istToday,
  ladderWindow,
  maxPain,
  parityForward,
  pickExpiries,
  whoIsActing,
} from './chainLadder';

describe('parityForward — where Nifty is, from option prices', () => {
  it('uses the strike where call ≈ put (real 05 Dec chain: ≈ 25,753, not Dhan spot 27,644)', () => {
    const rows = [
      { strike: 25700, callLTP: 167, putLTP: 113.75 },
      { strike: 25750, callLTP: 139.35, putLTP: 136.1 },
      { strike: 25800, callLTP: 115, putLTP: 160.2 },
    ];
    expect(parityForward(rows)).toBeCloseTo(25753.25, 2);
  });

  it('ignores strikes missing a price; 0 when none usable', () => {
    expect(parityForward([{ strike: 25000, callLTP: 0, putLTP: 5 }])).toBe(0);
  });
});

describe('maxPain — expiry magnet', () => {
  it('is the strike where buyers lose the most', () => {
    const rows = [
      { strike: 100, callOI: 0, putOI: 50 },
      { strike: 110, callOI: 10, putOI: 10 },
      { strike: 120, callOI: 50, putOI: 0 },
    ];
    expect(maxPain(rows)).toBe(110);
  });

  it('is null for an empty chain', () => {
    expect(maxPain([])).toBeNull();
  });
});

describe('whoIsActing', () => {
  it('maps positions + price change to plain words', () => {
    expect(whoIsActing(+1, +1)).toBe('buyers_adding');
    expect(whoIsActing(+1, -1)).toBe('sellers_adding');
    expect(whoIsActing(-1, +1)).toBe('sellers_leaving');
    expect(whoIsActing(-1, -1)).toBe('buyers_leaving');
  });

  it('gives no label when either side has not moved', () => {
    expect(whoIsActing(0, 5)).toBeNull();
    expect(whoIsActing(5, 0)).toBeNull();
  });
});

describe('whoIsActingNow — last 5 minutes', () => {
  it('shows sellers leaving when positions drop and price rises in 5 min', () => {
    expect(whoIsActingNow(980_000, 1_000_000, 105, 100)).toBe('sellers_leaving');
    expect(whoIsActingNow(980_000, 1_000_000, 95, 100)).toBe('buyers_leaving');
    expect(whoIsActingNow(1_020_000, 1_000_000, 95, 100)).toBe('sellers_adding');
    expect(whoIsActingNow(1_020_000, 1_000_000, 105, 100)).toBe('buyers_adding');
  });
  it('stays quiet on tiny changes (< 0.5%) and without 5-min history', () => {
    expect(whoIsActingNow(1_004_000, 1_000_000, 105, 100)).toBeNull();
    expect(whoIsActingNow(980_000, null, 105, 100)).toBeNull();
    expect(whoIsActingNow(980_000, 1_000_000, 105, null)).toBeNull();
    expect(whoIsActingNow(980_000, 1_000_000, 100, 100)).toBeNull();
  });
});

describe('marketLean — up or down for Nifty', () => {
  it('calls: buyers adding / sellers leaving = up; puts mirror it', () => {
    expect(marketLean('ce', 'buyers_adding')).toBe('up');
    expect(marketLean('ce', 'sellers_leaving')).toBe('up');
    expect(marketLean('ce', 'sellers_adding')).toBe('down');
    expect(marketLean('ce', 'buyers_leaving')).toBe('down');
    expect(marketLean('pe', 'buyers_adding')).toBe('down');
    expect(marketLean('pe', 'sellers_leaving')).toBe('down');
    expect(marketLean('pe', 'sellers_adding')).toBe('up');
    expect(marketLean('pe', 'buyers_leaving')).toBe('up');
  });
});

describe('isSuddenMove — ≥ 5% AND ≥ 2 lakh added in 5 minutes', () => {
  it('fires only when both thresholds are met', () => {
    expect(isSuddenMove(3_300_000, 3_000_000)).toBe(true); // +3L, +10%
    expect(isSuddenMove(40_200_000, 40_000_000)).toBe(false); // +2L but 0.5%
    expect(isSuddenMove(1_150_000, 1_000_000)).toBe(false); // +15% but 1.5L
    expect(isSuddenMove(2_000_000, 3_000_000)).toBe(false); // positions fell
  });

  it('never fires without 5-minute history', () => {
    expect(isSuddenMove(9_000_000, null)).toBe(false);
  });
});

describe('isNseSessionIST', () => {
  it('is true 09:15–15:30 IST on weekdays only', () => {
    expect(isNseSessionIST(new Date('2026-12-07T03:45:00Z'))).toBe(true); // Mon 09:15
    expect(isNseSessionIST(new Date('2026-12-07T10:00:00Z'))).toBe(true); // Mon 15:30
    expect(isNseSessionIST(new Date('2026-12-07T03:44:00Z'))).toBe(false); // Mon 09:14
    expect(isNseSessionIST(new Date('2026-12-07T10:01:00Z'))).toBe(false); // Mon 15:31
    expect(isNseSessionIST(new Date('2026-12-05T06:00:00Z'))).toBe(false); // Sat
  });
});

const strikes = (from: number, to: number, step = 50) =>
  Array.from({ length: (to - from) / step + 1 }, (_, i) => ({ strike: from + i * step }));

describe('pickExpiries', () => {
  const list = [
    '2027-01-25', '2026-12-08', '2026-12-29', '2026-12-15', '2027-02-23',
    '2026-12-22', '2027-01-05', '2026-12-01',
  ];

  it('returns current week + next 5, nearest first', () => {
    expect(pickExpiries(list, '2026-12-05')).toEqual([
      '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29', '2027-01-05', '2027-01-25',
    ]);
  });

  it('keeps an expiry that falls today (expiry day still trades)', () => {
    expect(pickExpiries(list, '2026-12-08')[0]).toBe('2026-12-08');
  });

  it('drops past expiries', () => {
    expect(pickExpiries(list, '2026-12-05')).not.toContain('2026-12-01');
  });
});

describe('istToday', () => {
  it('rolls to the IST date after 18:30 UTC', () => {
    expect(istToday(new Date('2026-12-05T18:45:00Z'))).toBe('2026-12-06');
    expect(istToday(new Date('2026-12-05T10:00:00Z'))).toBe('2026-12-05');
  });
});

describe('atmIndex / ladderWindow', () => {
  it('picks the strike nearest spot', () => {
    expect(atmIndex([27600, 27650, 27700], 27643.95)).toBe(1);
  });

  it('shows ATM ± 20 = 41 rows, ATM in the middle', () => {
    const { rows, atmStrike } = ladderWindow(strikes(18550, 31400), 27643.95);
    expect(rows).toHaveLength(41);
    expect(atmStrike).toBe(27650);
    expect(rows[20].strike).toBe(27650);
    expect(rows[0].strike).toBe(26650);
    expect(rows[40].strike).toBe(28650);
  });

  it('sorts unsorted chain rows', () => {
    const shuffled = strikes(27000, 28000).reverse();
    const { rows } = ladderWindow(shuffled, 27500, 2);
    expect(rows.map((r) => r.strike)).toEqual([27400, 27450, 27500, 27550, 27600]);
  });

  it('returns what exists near the edge of the chain', () => {
    const { rows } = ladderWindow(strikes(27000, 27500), 27010);
    expect(rows[0].strike).toBe(27000);
    expect(rows).toHaveLength(11);
  });

  it('handles an empty chain', () => {
    expect(ladderWindow([], 27000)).toEqual({ rows: [], atmStrike: null });
  });
});
