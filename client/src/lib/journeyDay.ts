/**
 * Current 250-day journey day, published by JourneyPanel (which works it out from
 * the real trades) and shown in the top bar next to "days left" (Partha 2026-12-15).
 * Tiny external store — no context needed; null = journey not shown / not loaded.
 */
import { useSyncExternalStore } from 'react';

let day: number | null = null;
const subs = new Set<() => void>();

export function setJourneyDay(d: number | null): void {
  if (d === day) return;
  day = d;
  subs.forEach((f) => f());
}

export function useJourneyDay(): number | null {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => day,
    () => day,
  );
}
