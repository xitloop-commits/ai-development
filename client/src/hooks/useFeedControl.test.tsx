import { describe, it, expect, vi } from 'vitest';
import { StrictMode } from 'react';
import { render } from '@testing-library/react';

const calls: string[] = [];
vi.mock('@/lib/trpc', () => ({
  trpc: { broker: { feed: {
    subscribe: { useMutation: () => ({ mutateAsync: async () => { calls.push('sub'); } }) },
    unsubscribe: { useMutation: () => ({ mutateAsync: async () => { calls.push('unsub'); } }) },
  } } },
}));
vi.mock('@/hooks/useTickStream', () => ({ useWsGeneration: () => 0 }));

import { useFeedSubscriptions } from './useFeedControl';

const SUBS = [{ securityId: '2885', exchange: 'NSE_EQ' }];
function Probe() { useFeedSubscriptions(SUBS); return null; }

describe('useFeedSubscriptions', () => {
  it('asks for the feed again when effects are re-run with state kept (hot reload)', () => {
    // StrictMode re-runs effects the same way a hot reload does.
    render(<StrictMode><Probe /></StrictMode>);
    expect(calls).toEqual(['sub', 'unsub', 'sub']);
  });
});
