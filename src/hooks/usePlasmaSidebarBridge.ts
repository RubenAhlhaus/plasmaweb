import { useEffect } from 'react';

import { eventBus } from '@/eventBus';
import { DEFAULT_TORCH_PULSE_SECONDS, usePlasmaCommands } from '@/hooks/usePlasmaCommands';
import { useAppStore } from '@/store';

/**
 * Turns the virtual sidebar's plasma buttons (torch enable, THC enable, torch pulse, ohmic
 * test) into `plasma` commands. Call once at app root.
 *
 * The toggles read the pin's current value at the moment of the press rather than keeping
 * their own state: HAL is the authority, the same as on the plasma MAIN screen.
 */
export function usePlasmaSidebarBridge(): void {
  const commands = usePlasmaCommands();

  useEffect(() => {
    const unsubToggle = eventBus.subscribe('ui.plasma.toggle', ({ name }) => {
      const pins = useAppStore.getState().plasmaPins.plasmac;
      if (name === 'torch') {
        commands.torchEnable(!pins['torch-enable']);
      } else {
        commands.thcEnable(!pins['thc-enabled']);
      }
    });

    const unsubMomentary = eventBus.subscribe('ui.plasma.momentary', ({ action, phase }) => {
      if (action === 'torchPulse') {
        if (phase === 'press') {
          // plasmac's pulse-time pin starts at 0, which on 2.9 means no pulse at all.
          const seconds =
            useAppStore.getState().plasmaParameters?.torchPulseTime ?? DEFAULT_TORCH_PULSE_SECONDS;
          commands.torchPulse('press', seconds);
        } else {
          commands.torchPulse('release');
        }
        return;
      }
      commands.ohmicTest(phase === 'press');
    });

    return () => {
      unsubToggle();
      unsubMomentary();
    };
  }, [commands]);
}
