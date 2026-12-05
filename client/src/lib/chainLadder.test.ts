import { describe, it, expect } from 'vitest';
import { atmIndex, istToday, ladderWindow, pickExpiries } from './chainLadder';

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
