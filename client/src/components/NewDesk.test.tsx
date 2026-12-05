/**
 * No-AI redesign (2026-12-05) — locked behaviours.
 *
 *   1. SHOW_AI is off.
 *   2. NewDesk renders an empty, non-scrolling centre.
 *   3. The right drawer shows only the Alerts tab (Signals hidden).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SHOW_AI } from '@/lib/features';
import { NewDesk } from './NewDesk';

vi.mock('@/contexts/AlertContext', () => ({
  useAlerts: () => ({ alerts: [] }),
}));
vi.mock('@/components/AlertHistory', () => ({
  default: () => <div data-testid="alert-history" />,
}));
vi.mock('@/components/SignalsFeed', () => ({
  default: () => <div data-testid="signals-feed" />,
}));
vi.mock('@/hooks/useDrawerPin', () => ({
  useDrawerPin: () => ({ pinned: false, togglePin: () => {} }),
}));

import RightSidebar from './RightDrawer';

describe('no-AI redesign', () => {
  it('has AI switched off', () => {
    expect(SHOW_AI).toBe(false);
  });

  it('NewDesk is blank and does not scroll', () => {
    render(<NewDesk />);
    const desk = screen.getByTestId('new-desk');
    expect(desk).toBeEmptyDOMElement();
    expect(desk.className).toContain('overflow-hidden');
  });

  it('right drawer shows Alerts only, opened on Alerts', () => {
    render(<RightSidebar visible signals={[]} />);
    expect(screen.queryByText('Signals')).toBeNull();
    expect(screen.getByText('Alerts')).toBeInTheDocument();
    expect(screen.getByTestId('alert-history')).toBeInTheDocument();
    expect(screen.queryByTestId('signals-feed')).toBeNull();
  });
});
