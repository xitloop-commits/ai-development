// @vitest-environment jsdom
/**
 * T201 — bottom bar turns blue while the app window is not focused (Partha 2026-12-15):
 * keyboard trading keys can't reach an unfocused app.
 */
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAppFocused } from './MainFooter';

describe('useAppFocused', () => {
  it('follows window blur / focus', () => {
    const { result } = renderHook(() => useAppFocused());
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(result.current).toBe(false);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(result.current).toBe(true);
  });
});
