import { eventBus, type VirtualSidebarLikeSource } from '@/eventBus';
import {
  halSoftkeyDisplaySlotForButton,
  VIRTUAL_SIDEBAR_ACTION_BUTTON_IDS,
} from '@/lib/virtualSidebarButtons';
import type { VirtualSidebarButtonId } from '@/lib/virtualSidebarHotkeys';

export type VirtualSidebarActionSource = VirtualSidebarLikeSource;

export type VirtualSidebarButtonPhase = 'press' | 'release';

/**
 * Run one sidebar button.
 *
 * `phase` only matters for the held buttons (torch pulse, ohmic test): every other button acts
 * on `press` and ignores `release`. A HAL panel input has no release event here, so its press
 * is followed straight away by a release. For torch pulse that still fires the full pulse time;
 * ohmic test needs holding and so does nothing useful from a panel input.
 */
export function dispatchVirtualSidebarButton(
  buttonId: VirtualSidebarButtonId,
  source: VirtualSidebarActionSource,
  phase: VirtualSidebarButtonPhase = 'press',
): void {
  if (buttonId === 19 || buttonId === 20) {
    const action = buttonId === 19 ? 'torchPulse' : 'ohmicTest';
    eventBus.publish('ui.plasma.momentary', { action, phase, source });
    if (source === 'hal' && phase === 'press') {
      eventBus.publish('ui.plasma.momentary', { action, phase: 'release', source });
    }
    return;
  }
  if (phase === 'release') return;

  switch (buttonId) {
    case 1:
      eventBus.publish('ui.machine.toggle', { source });
      break;
    case 2:
      eventBus.publish('ui.homing.openDialog', { source });
      break;
    case 3:
      eventBus.publish('ui.program.cycleStart', { source });
      break;
    case 4:
      eventBus.publish('ui.estop.toggle', { source });
      break;
    case 5:
      eventBus.publish('ui.coordinates.openAxisDialog', { axis: 'x', source });
      break;
    case 6:
      eventBus.publish('ui.coordinates.openAxisDialog', { axis: 'y', source });
      break;
    case 7:
      eventBus.publish('ui.coordinates.openAxisDialog', { axis: 'z', source });
      break;
    case 17:
      eventBus.publish('ui.plasma.toggle', { name: 'torch', source });
      break;
    case 18:
      eventBus.publish('ui.plasma.toggle', { name: 'thc', source });
      break;
    case 14:
      eventBus.publish('ui.program.pause', { source });
      break;
    case 15:
      eventBus.publish('ui.program.stop', { source });
      break;
    case 8:
    case 13:
    case 16:
      eventBus.publish('ui.hal.softkey', {
        slot: halSoftkeyDisplaySlotForButton(buttonId),
        source,
      });
      break;
    default:
      break;
  }
}

export function isVirtualSidebarButtonId(value: unknown): value is VirtualSidebarButtonId {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    VIRTUAL_SIDEBAR_ACTION_BUTTON_IDS.has(value as VirtualSidebarButtonId)
  );
}
