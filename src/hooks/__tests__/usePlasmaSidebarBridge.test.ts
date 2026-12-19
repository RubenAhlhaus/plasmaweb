import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { eventBus } from '@/eventBus';
import { usePlasmaSidebarBridge } from '@/hooks/usePlasmaSidebarBridge';
import { useAppStore } from '@/store';

function sentCommands(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.map(([raw]) => {
    const { action, params } = JSON.parse(raw as string);
    return { action, params };
  });
}

describe('usePlasmaSidebarBridge', () => {
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    send = vi.fn();
    useAppStore.setState({
      backendWebSocket: { readyState: WebSocket.OPEN, send } as unknown as WebSocket,
      plasmaPins: { plasmac: { 'torch-enable': true, 'thc-enabled': false }, qtplasmac: {} },
      plasmaParameters: { torchPulseTime: 2.5 } as never,
    });
  });

  afterEach(() => {
    useAppStore.setState({
      backendWebSocket: null,
      plasmaPins: { plasmac: {}, qtplasmac: {} },
      plasmaParameters: null,
    });
  });

  it('flips torch enable and THC enable from their current pins', () => {
    renderHook(() => usePlasmaSidebarBridge());

    eventBus.publish('ui.plasma.toggle', { name: 'torch', source: 'virtualSidebar' });
    eventBus.publish('ui.plasma.toggle', { name: 'thc', source: 'virtualSidebar' });

    expect(sentCommands(send)).toEqual([
      { action: 'torch_enable', params: { enabled: false } },
      { action: 'thc_enable', params: { enabled: true } },
    ]);
  });

  it('sends the configured pulse time with a torch pulse press', () => {
    renderHook(() => usePlasmaSidebarBridge());

    eventBus.publish('ui.plasma.momentary', {
      action: 'torchPulse',
      phase: 'press',
      source: 'virtualSidebar',
    });
    eventBus.publish('ui.plasma.momentary', {
      action: 'ohmicTest',
      phase: 'release',
      source: 'virtualSidebar',
    });

    const [pulse, ohmic] = sentCommands(send);
    expect(pulse.action).toBe('torch_pulse');
    expect(pulse.params).toMatchObject({ action: 'press', seconds: 2.5 });
    expect(ohmic).toEqual({ action: 'ohmic_test', params: { enabled: false } });
  });
});
