// Nifty heavyweights — 10 biggest Nifty stocks green/red, under the Trade panel.
// Strip LIVE | 1m | 2m | 3m | 5m | 10m | 15m: each box shows only the trend
// (▲ UP green / ▼ DOWN red) of the 10's weight-averaged move over that window;
// the picked box colours the stock rows.
// Display only; orders stay manual (Partha 2026-12-17).
import { useEffect, useState } from 'react';
import { useFeedSubscriptions } from '@/hooks/useFeedControl';
import { getTickFromStore, useTicksVersion } from '@/hooks/useTickStream';
import {
  HEAVYWEIGHTS, FLAT_BAND_PCT, MODES, emptyMemory, isWarm, moodOf, movePct, record, weightedMove,
  type Mood, type MoodMode, type StockMemory,
} from '@/lib/heavyweights';

const MODE_KEY = 'desk.heavyMode';
const KEYS = HEAVYWEIGHTS.map((h) => `NSE_EQ:${h.securityId}`);
const SUBS = HEAVYWEIGHTS.map((h) => ({ securityId: h.securityId, exchange: 'NSE_EQ', mode: 'full' as const }));

// Module-level memory so the history survives the panel re-mounting.
const memory = new Map<string, StockMemory>();
const mem = (id: string) => { let m = memory.get(id); if (!m) { m = emptyMemory(); memory.set(id, m); } return m; };

function readMode(): MoodMode {
  try {
    const v = window.localStorage.getItem(MODE_KEY);
    if (v === '5min') return '5m'; // first build stored '5min'
    return (MODES as readonly string[]).includes(v ?? '') ? (v as MoodMode) : '5m';
  } catch { return '5m'; }
}

const moodText: Record<Mood, string> = { green: 'text-bullish', red: 'text-bearish', flat: 'text-muted-foreground' };
const moodBg: Record<Mood, string> = { green: 'bg-bullish', red: 'bg-bearish', flat: 'bg-muted-foreground/40' };
const fmtPct = (p: number, d: number) => `${p >= 0 ? '+' : ''}${p.toFixed(d)}%`;

export function HeavyweightsPanel() {
  useFeedSubscriptions(SUBS);
  const version = useTicksVersion(KEYS, 250);
  const [mode, setModeState] = useState<MoodMode>(readMode);
  const [now, setNow] = useState(() => Date.now());
  const setMode = (m: MoodMode) => {
    try { window.localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
    setModeState(m);
  };
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Record every stock's price BEFORE drawing (re-renders on each tick burst via
  // `version`, and once a second so the windows keep sliding when quiet).
  // Recording in an effect would draw one update late.
  void version;
  {
    const t = Date.now();
    for (const h of HEAVYWEIGHTS) {
      const ltp = getTickFromStore('NSE_EQ', h.securityId)?.ltp;
      if (ltp) record(mem(h.securityId), t, ltp);
    }
  }

  // One weighted box per window.
  const strip = MODES.map((m) => {
    const avg = weightedMove(HEAVYWEIGHTS.map((h) => ({ weight: h.weight, pct: movePct(mem(h.securityId), m, now) })));
    const warm = HEAVYWEIGHTS.every((h) => isWarm(mem(h.securityId), m, now));
    return { mode: m, avg, mood: moodOf(avg, FLAT_BAND_PCT), warm };
  });
  const picked = strip.find((s) => s.mode === mode)!;

  const rows = HEAVYWEIGHTS.map((h) => {
    const m = mem(h.securityId);
    const pct = movePct(m, mode, now);
    return { ...h, price: m.last, pct, mood: moodOf(pct) };
  });

  return (
    <div data-testid="heavyweights" className="border-t border-border/40 px-3 py-2 text-xs">
      <div className="flex items-center gap-2 mb-1.5">
        <span className="font-semibold">Nifty heavyweights</span>
        {!picked.warm && <span data-testid="heavy-warming" className="text-muted-foreground">warming up</span>}
        <span
          data-testid="heavy-light"
          data-mood={picked.mood}
          className={`ml-auto px-2 py-0.5 rounded font-bold text-white ${moodBg[picked.mood]}`}
        >{picked.mood === 'green' ? 'GREEN' : picked.mood === 'red' ? 'RED' : 'FLAT'}{picked.avg != null ? ` ${fmtPct(picked.avg, 3)}` : ''}</span>
      </div>
      {/* timeframe strip: each box = weighted move over that window; click to pick */}
      <div data-testid="heavy-mode" className="flex gap-1 mb-1.5">
        {strip.map((s) => (
          <button
            key={s.mode}
            type="button"
            data-mode={s.mode}
            data-mood={s.mood}
            data-active={mode === s.mode ? '1' : '0'}
            title={`${s.mode === 'live' ? 'Last tick' : `Last ${s.mode}`}: ${s.mood === 'green' ? 'trend up' : s.mood === 'red' ? 'trend down' : 'flat'}${s.warm ? '' : ' (warming up — not watched this long yet)'}`}
            onClick={() => setMode(s.mode)}
            className={`flex-1 rounded px-1 py-0.5 text-center leading-tight text-white ${moodBg[s.mood]} ${
              mode === s.mode ? 'ring-2 ring-primary ring-offset-1 ring-offset-background' : ''} ${s.warm ? '' : 'opacity-50'}`}
          >
            {/* trend only: up / down for that window, no numbers (Partha 2026-12-18) */}
            <div className="font-semibold">{s.mode === 'live' ? 'LIVE' : s.mode}</div>
            <div data-testid="heavy-trend" className="text-[11px] font-bold">{s.mood === 'green' ? '▲ UP' : s.mood === 'red' ? '▼ DOWN' : '–'}</div>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
        {rows.map((r) => (
          <div key={r.securityId} data-testid="heavy-row" data-symbol={r.symbol} data-mood={r.mood} className="flex items-center gap-1.5">
            <span className={`inline-block w-2 h-2 rounded-full ${moodBg[r.mood]}`} />
            <span className="flex-1 truncate">{r.symbol}</span>
            <span className="tabular-nums">{r.price != null ? r.price.toFixed(2) : '—'}</span>
            <span className={`tabular-nums w-14 text-right ${moodText[r.mood]}`}>
              {r.pct != null ? fmtPct(r.pct, 2) : ''}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default HeavyweightsPanel;
