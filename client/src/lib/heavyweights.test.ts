import { describe, it, expect } from 'vitest';
import { HEAVYWEIGHTS, emptyMemory, isWarm, moodOf, movePct, record, weightedMove } from './heavyweights';

const MIN = 60_000;

describe('heavyweights', () => {
  it('lists the 10 stocks with unique ids', () => {
    expect(HEAVYWEIGHTS).toHaveLength(10);
    expect(new Set(HEAVYWEIGHTS.map((h) => h.securityId)).size).toBe(10);
  });

  it('5min mode compares with the price 5 minutes ago', () => {
    const m = emptyMemory();
    record(m, 0, 100);
    record(m, 2 * MIN, 101);
    record(m, 5 * MIN, 102);
    record(m, 7 * MIN, 103);
    // at 7 min, 5 min ago = 2 min → 101
    expect(movePct(m, '5min', 7 * MIN)).toBeCloseTo((103 - 101) / 101 * 100, 6);
    expect(isWarm(m, 7 * MIN)).toBe(true);
  });

  it('5min mode while warming uses the oldest price', () => {
    const m = emptyMemory();
    record(m, 0, 200);
    record(m, MIN, 198);
    expect(movePct(m, '5min', MIN)).toBeCloseTo(-1, 6);
    expect(isWarm(m, MIN)).toBe(false);
  });

  it('live mode compares with the previous different price', () => {
    const m = emptyMemory();
    record(m, 0, 100);
    expect(movePct(m, 'live', 0)).toBeNull();
    record(m, 1000, 100.5);
    record(m, 2000, 100.5); // same price again keeps the last move
    expect(movePct(m, 'live', 2000)).toBeCloseTo(0.5, 6);
    record(m, 3000, 100.4);
    expect(moodOf(movePct(m, 'live', 3000))).toBe('red');
  });

  it('drops samples older than the window plus a minute', () => {
    const m = emptyMemory();
    for (let t = 0; t <= 20 * MIN; t += MIN) record(m, t, 100);
    expect(m.samples[0].ts).toBeGreaterThanOrEqual(20 * MIN - 6 * MIN - MIN);
  });

  it('weighted average favours the bigger stock', () => {
    const avg = weightedMove([{ weight: 8, pct: 0.2 }, { weight: 2, pct: -0.4 }, { weight: 5, pct: null }]);
    expect(avg).toBeCloseTo((8 * 0.2 - 2 * 0.4) / 10, 6);
    expect(moodOf(avg)).toBe('green');
    expect(weightedMove([{ weight: 1, pct: null }])).toBeNull();
    expect(moodOf(0.004, 0.005)).toBe('flat');
  });
});
