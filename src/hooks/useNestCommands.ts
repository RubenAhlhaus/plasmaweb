import { useCallback, useMemo } from 'react';

import { createCommandEnvelope } from '@/api/backendCommands';
import { DEFAULT_NEST_SETTINGS, type NestSettings } from '@/features/nest/types';
import { usePlasmaCommands } from '@/hooks/usePlasmaCommands';
import { useAppStore } from '@/store';

/** The nesting settings the backend reported, or the built-in defaults when prefs have none. */
export function useNestSettings(): NestSettings {
  const nesting = useAppStore((s) => s.plasmaParameters?.nesting);
  return useMemo(() => ({ ...DEFAULT_NEST_SETTINGS, ...nesting }), [nesting]);
}

/**
 * Senders for the nesting tool's `plasma` commands. Every call returns its `commandId`
 * (null when the socket is down) so the caller can match the result with
 * `usePendingWsCommandResult`.
 */
export function useNestCommands() {
  const socket = useAppStore((s) => s.backendWebSocket);
  const plasma = usePlasmaCommands();

  const sendForResult = useCallback(
    (action: string, params: Record<string, unknown>): string | null => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return null;
      const envelope = createCommandEnvelope('plasma', action, params);
      socket.send(JSON.stringify(envelope));
      return envelope.commandId;
    },
    [socket],
  );

  return useMemo(
    () => ({
      saveSettings: (values: NestSettings) => sendForResult('save_nesting_settings', { values }),
      saveLayout: (name: string, content: string, overwrite: boolean) =>
        sendForResult('nest_save_layout', { name, content, overwrite }),
      listLayouts: () => sendForResult('nest_list_layouts', {}),
      readLayout: (name: string) => sendForResult('nest_read_layout', { name }),
      send: (name: string, gcode: string, overwrite: boolean) =>
        sendForResult('nest_send', { name, gcode, overwrite }),
      toolpathFromGcode: plasma.toolpathFromGcode,
    }),
    [sendForResult, plasma.toolpathFromGcode],
  );
}
