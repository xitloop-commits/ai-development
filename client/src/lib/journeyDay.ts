/**
 * Current 250-day journey day, published by JourneyPanel (which works it out from
 * the real trades) and shown in the top bar next to "days left" (Partha 2026-12-15).
 * Tiny external store — no context needed; null = journey not shown / not loaded.
 */
import { useSyncExternalStore } from 'react';

let day: number | null = null;
let done: number | null = null;
const subs = new Set<() => void>();

/** `completed` = days done (banked) — the top bar's "N left" = 250 − completed. */
export function setJourneyDay(d: number | null, completed: number | null = null): void {
  if (d === day && completed === done) return;
  day = d;
  done = d == null ? null : completed;
  subs.forEach((f) => f());
}

/** Days done in the new journey (null = journey not shown). */
export function useJourneyDone(): number | null {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => done,
    () => done,
  );
}

export function useJourneyDay(): number | null {
  return useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => day,
    () => day,
  );
}
