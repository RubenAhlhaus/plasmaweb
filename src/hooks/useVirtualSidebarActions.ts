import { useCallback } from 'react';

import {
  dispatchVirtualSidebarButton,
  type VirtualSidebarActionSource,
  type VirtualSidebarButtonPhase,
} from '@/lib/dispatchVirtualSidebarButton';
import type { VirtualSidebarButtonId } from '@/lib/virtualSidebarHotkeys';

export type { VirtualSidebarActionSource };

export function useVirtualSidebarActions() {
  const executeButton = useCallback(
    (
      buttonId: VirtualSidebarButtonId,
      source: VirtualSidebarActionSource,
      phase: VirtualSidebarButtonPhase = 'press',
    ) => {
      dispatchVirtualSidebarButton(buttonId, source, phase);
    },
    [],
  );

  return { executeButton };
}
