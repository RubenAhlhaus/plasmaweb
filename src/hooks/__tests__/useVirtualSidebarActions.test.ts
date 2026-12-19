import { afterEach, describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVirtualSidebarActions } from '../useVirtualSidebarActions';
import { eventBus } from '@/eventBus';

describe('useVirtualSidebarActions', () => {
  afterEach(() => {
    // no store side effects
  });

  it('publishes ui.plasma.toggle for torch enable and THC enable', () => {
    const received: Array<{ name: string; source: string }> = [];
    const unsub = eventBus.subscribe('ui.plasma.toggle', (payload) => {
      received.push(payload);
    });

    const { result } = renderHook(() => useVirtualSidebarActions());
    act(() => {
      result.current.executeButton(17, 'virtualSidebar');
      result.current.executeButton(18, 'hotkey');
      // Toggles act on press only.
      result.current.executeButton(17, 'virtualSidebar', 'release');
    });

    expect(received).toEqual([
      { name: 'torch', source: 'virtualSidebar' },
      { name: 'thc', source: 'hotkey' },
    ]);
    unsub();
  });

  it('publishes press and release for torch pulse and ohmic test', () => {
    const received: Array<{ action: string; phase: string; source: string }> = [];
    const unsub = eventBus.subscribe('ui.plasma.momentary', (payload) => {
      received.push(payload);
    });

    const { result } = renderHook(() => useVirtualSidebarActions());
    act(() => {
      result.current.executeButton(19, 'virtualSidebar', 'press');
      result.current.executeButton(19, 'virtualSidebar', 'release');
      result.current.executeButton(20, 'hotkey', 'press');
      result.current.executeButton(20, 'hotkey', 'release');
    });

    expect(received).toEqual([
      { action: 'torchPulse', phase: 'press', source: 'virtualSidebar' },
      { action: 'torchPulse', phase: 'release', source: 'virtualSidebar' },
      { action: 'ohmicTest', phase: 'press', source: 'hotkey' },
      { action: 'ohmicTest', phase: 'release', source: 'hotkey' },
    ]);
    unsub();
  });

  it('releases a held button straight away when the press comes from a HAL panel', () => {
    const received: Array<{ action: string; phase: string }> = [];
    const unsub = eventBus.subscribe('ui.plasma.momentary', ({ action, phase }) => {
      received.push({ action, phase });
    });

    const { result } = renderHook(() => useVirtualSidebarActions());
    act(() => {
      result.current.executeButton(19, 'hal');
    });

    expect(received).toEqual([
      { action: 'torchPulse', phase: 'press' },
      { action: 'torchPulse', phase: 'release' },
    ]);
    unsub();
  });

  it('publishes ui.hal.softkey for HAL softkey buttons', () => {
    const received: Array<{ slot: number; source: string }> = [];
    const unsub = eventBus.subscribe('ui.hal.softkey', (payload) => {
      received.push(payload);
    });

    const { result } = renderHook(() => useVirtualSidebarActions());
    act(() => {
      result.current.executeButton(8, 'virtualSidebar');
      result.current.executeButton(13, 'hotkey');
      result.current.executeButton(16, 'virtualSidebar');
    });

    expect(received).toEqual([
      { slot: 14, source: 'virtualSidebar' },
      { slot: 15, source: 'hotkey' },
      { slot: 16, source: 'virtualSidebar' },
    ]);
    unsub();
  });
});
