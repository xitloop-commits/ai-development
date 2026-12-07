/**
 * Live 2026-12-07: buy/sell on the chain stayed frozen at the first snapshot
 * because the browser never read the 5 depth levels of Dhan's FULL packet.
 */
import { describe, it, expect } from 'vitest';
import { _parseBinaryPacketForTest } from './useTickStream';

function fullPacket(bid: number, ask: number): DataView {
  const v = new DataView(new ArrayBuffer(162));
  v.setUint8(0, 8); // FULL
  v.setUint8(3, 2); // NSE_FNO
  v.setInt32(4, 42528, true);
  v.setFloat32(8, 146.85, true); // ltp
  v.setInt32(34, 1_500_000, true); // oi
  for (let i = 0; i < 5; i++) {
    const b = 62 + i * 20;
    v.setInt32(b, 75 * (i + 1), true);
    v.setInt32(b + 4, 150 * (i + 1), true);
    v.setInt16(b + 8, i + 1, true);
    v.setInt16(b + 10, i + 2, true);
    v.setFloat32(b + 12, bid - i * 0.05, true);
    v.setFloat32(b + 16, ask + i * 0.05, true);
  }
  return v;
}

describe('FULL packet depth', () => {
  it('reads best buy / sell and all 5 levels', () => {
    const r = _parseBinaryPacketForTest(fullPacket(146.45, 146.8), 162)!;
    expect(r.key).toBe('NSE_FNO:42528');
    expect(r.partial.ltp).toBeCloseTo(146.85, 2);
    expect(r.partial.bidPrice).toBeCloseTo(146.45, 2);
    expect(r.partial.askPrice).toBeCloseTo(146.8, 2);
    expect(r.partial.depth).toHaveLength(5);
    expect(r.partial.depth![4]).toMatchObject({ bidQty: 375, askQty: 750, bidOrders: 5, askOrders: 6 });
    expect(r.partial.depth![4].bidPrice).toBeCloseTo(146.25, 2);
  });

  it('a short FULL packet still gives the price, without inventing buy / sell', () => {
    const r = _parseBinaryPacketForTest(fullPacket(1, 2), 62)!;
    expect(r.partial.ltp).toBeCloseTo(146.85, 2);
    expect(r.partial.bidPrice).toBeUndefined();
    expect(r.partial.depth).toBeUndefined();
  });
});
