// Nifty heavyweights — 10 biggest Nifty stocks green/red + one weighted light,
// under the Trade panel. Display only; orders stay manual (Partha 2026-12-17).
import { useEffect, useState } from 'react';
import { useFeedSubscriptions } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import {
  HEAVYWEIGHTS, FLAT_BAND_PCT, WINDOW_MS, emptyMemory, isWarm, moodOf, movePct, record, weightedMove,
  type Mood, type MoodMode, type StockMemory,
} from '@/lib/heavyweights';

const MODE_KEY = 'desk.heavyMode';
const KEYS = HEAVYWEIGHTS.map((h) => `NSE_EQ:${h.securityId}`);
const SUBS = HEAVYWEIGHTS.map((h) => ({ securityId: h.securityId, exchange: 'NSE_EQ', mode: 'full' as const }));

// Module-level memory so the 5-min history survives the panel re-mounting.
const memory = new Map<string, StockMemory>();
const mem = (id: string) => { let m = memory.get(id); if (!m) { m = emptyMemory(); memory.set(id, m); } return m; };

function readMode(): MoodMode {
  try { return window.localStorage.getItem(MODE_KEY) === 'live' ? 'live' : '5min'; } catch { return '5min'; }
}

const moodText: Record<Mood, string> = { green: 'text-bullish', red: 'text-bearish', flat: 'text-muted-foreground' };
const moodBg: Record<Mood, string> = { green: 'bg-bullish', red: 'bg-bearish', flat: 'bg-muted-foreground/40' };

export function HeavyweightsPanel() {
  useFeedSubscriptions(SUBS);
  const version = useTicksVersion(KEYS, 250);
  const [mode, setModeState] = useState<MoodMode>(readMode);
  const [now, setNow] = useState(() => Date.now());
  const setMode = (m: MoodMode) => {
    try { window.localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
    setModeState(m);
  };

  // Record every stock's price BEFORE drawing (re-renders on each tick burst via
  // `version`, and once a second so the 5-min window keeps sliding when quiet).
  // Recording in an effect would draw one update late. Re-recording the same
  // price is harmless.
  void version;
  {
    const t = Date.now();
    for (const h of HEAVYWEIGHTS) {
      const ltp = getTickFromStore('NSE_EQ', h.securityId)?.ltp;
      if (ltp) record(mem(h.securityId), t, ltp);
    }
  }
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const rows = HEAVYWEIGHTS.map((h) => {
    const m = mem(h.securityId);
    const pct = movePct(m, mode, now);
    return { ...h, price: m.last, pct, mood: moodOf(pct) };
  });
  const avg = weightedMove(rows);
  const big = moodOf(avg, FLAT_BAND_PCT);
  const warmMin = mode === '5min'
    ? Math.min(5, Math.floor((now - Math.min(...HEAVYWEIGHTS.map((h) => mem(h.securityId).samples[0]?.ts ?? now))) / 60_000))
    : 5;
  const warming = mode === '5min' && !HEAVYWEIGHTS.every((h) => isWarm(mem(h.securityId), now, WINDOW_MS));

  return (
    <div data-testid="heavyweights" className="border-t border-border/40 px-3 py-2 text-xs">
      <div className="flex items-center gap-2 mb-1.5">
        <span className="font-semibold">Nifty heavyweights</span>
        <div data-testid="heavy-mode" className="flex rounded border border-border/60 overflow-hidden">
          {(['5min', 'live'] as const).map((m) => (
            <button
              key={m}
              type="button"
              data-mode={m}
              data-active={mode === m ? '1' : '0'}
              onClick={() => setMode(m)}
              className={`px-1.5 py-0.5 ${mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}
            >{m === '5min' ? '5 MIN' : 'LIVE'}</button>
          ))}
        </div>
        {warming && <span data-testid="heavy-warming" className="text-muted-foreground">warming up {warmMin}/5 min</span>}
        <span
          data-testid="heavy-light"
          data-mood={big}
          className={`ml-auto px-2 py-0.5 rounded font-bold text-white ${moodBg[big]}`}
        >{big === 'green' ? 'GREEN' : big === 'red' ? 'RED' : 'FLAT'}{avg != null ? ` ${avg >= 0 ? '+' : ''}${avg.toFixed(3)}%` : ''}</span>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
        {rows.map((r) => (
          <div key={r.securityId} data-testid="heavy-row" data-symbol={r.symbol} data-mood={r.mood} className="flex items-center gap-1.5">
            <span className={`inline-block w-2 h-2 rounded-full ${moodBg[r.mood]}`} />
            <span className="flex-1 truncate">{r.symbol}</span>
            <span className="tabular-nums">{r.price != null ? r.price.toFixed(2) : '—'}</span>
            <span className={`tabular-nums w-14 text-right ${moodText[r.mood]}`}>
              {r.pct != null ? `${r.pct >= 0 ? '+' : ''}${r.pct.toFixed(2)}%` : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default HeavyweightsPanel;
