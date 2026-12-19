import { useEffect } from 'react';

import { eventBus } from '@/eventBus';
import {
  findOverridePositionForHotkey,
  overridePercentForPosition,
} from '@/lib/overridePresetHotkeys';
import { isMomentarySidebarButton } from '@/lib/virtualSidebarButtons';
import {
  findButtonIdForHotkey,
  hotkeyFromKeyboardEvent,
  shouldIgnoreGlobalHotkeyTarget,
} from '@/lib/virtualSidebarHotkeys';
import { useAppStore } from '@/store';
import { useVirtualSidebarActions } from './useVirtualSidebarActions';

/**
 * Listens for configured virtual-sidebar and override-preset hotkeys
 * and triggers the matching action.
 */
export function useGlobalHotkeyListener() {
  const virtualSidebarHotkeys = useAppStore((s) => s.virtualSidebarHotkeys);
  const feedOverrideHotkeys = useAppStore((s) => s.feedOverrideHotkeys);
  const spindleOverrideHotkeys = useAppStore((s) => s.spindleOverrideHotkeys);
  const { executeButton } = useVirtualSidebarActions();

  useEffect(() => {
    // Held buttons (torch pulse, ohmic test) release on keyup of the same key, whatever the
    // modifiers are by then: letting go of Shift first must not leave the ohmic test running.
    const held = new Map<string, Parameters<typeof executeButton>[0]>();

    const onKeyUp = (event: KeyboardEvent) => {
      const buttonId = held.get(event.key);
      if (buttonId == null) return;
      held.delete(event.key);
      executeButton(buttonId, 'hotkey', 'release');
    };

    const releaseAll = () => {
      held.forEach((buttonId) => executeButton(buttonId, 'hotkey', 'release'));
      held.clear();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      if (shouldIgnoreGlobalHotkeyTarget(event.target)) return;

      const hotkey = hotkeyFromKeyboardEvent(event);
      if (!hotkey) return;

      const buttonId = findButtonIdForHotkey(virtualSidebarHotkeys, hotkey);
      if (buttonId != null) {
        event.preventDefault();
        event.stopPropagation();
        if (isMomentarySidebarButton(buttonId)) {
          held.set(event.key, buttonId);
        }
        executeButton(buttonId, 'hotkey');
        return;
      }

      const feedPosition = findOverridePositionForHotkey(feedOverrideHotkeys, hotkey);
      if (feedPosition != null) {
        event.preventDefault();
        event.stopPropagation();
        eventBus.publish('ui.feed.setOverride', {
          percent: overridePercentForPosition(feedPosition),
          source: 'hotkey',
        });
        return;
      }

      const spindlePosition = findOverridePositionForHotkey(spindleOverrideHotkeys, hotkey);
      if (spindlePosition != null) {
        event.preventDefault();
        event.stopPropagation();
        eventBus.publish('ui.spindle.setOverride', {
          percent: overridePercentForPosition(spindlePosition),
          source: 'hotkey',
        });
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    // A keyup that lands in another window never arrives here.
    window.addEventListener('blur', releaseAll);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [
    virtualSidebarHotkeys,
    feedOverrideHotkeys,
    spindleOverrideHotkeys,
    executeButton,
  ]);
}
