import type { PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { useVirtualSidebarActions } from '@/hooks/useVirtualSidebarActions';
import {
  dataE2eForVirtualSidebarButton,
  getVirtualSidebarButtonLabel,
  isHalSoftkeyActive,
  isMomentarySidebarButton,
  VIRTUAL_SIDEBAR_ACTION_BUTTON_IDS,
  VIRTUAL_SIDEBAR_BUTTON_ORDER,
} from '@/lib/virtualSidebarButtons';
import type { VirtualSidebarButtonId } from '@/lib/virtualSidebarHotkeys';
import { usePlasmaScreenFormat } from '@/hooks/usePlasmaScreenFormat';
import { useAppStore } from '@/store';
import type { LinuxCncStatusRoot } from '@/store/types';
import { TaskState } from '@/store/types';
import { isProgramInterpreterPaused } from '@/utils/isProgramInterpreterPaused';

export function VirtualButtonSidebar() {
  const { t } = useTranslation('components');
  const { executeButton } = useVirtualSidebarActions();
  const {
    taskState,
    hardwareEstop,
    plasmaAvailable,
    torchEnabled,
    thcEnabled,
    torchOn,
    programPaused,
    halSoftkey14Active,
    halSoftkey15Active,
    halSoftkey16Active,
  } = useAppStore(
    useShallow((s) => {
      const plasmac = s.plasmaPins.plasmac;
      const halSoftkeys = s.linuxCncStatus.io.hal_softkeys;
      const programSlice = {
        program: {
          paused: s.linuxCncStatus.program.paused,
          interp_state: s.linuxCncStatus.program.interp_state,
        },
      } as LinuxCncStatusRoot;
      return {
        taskState: s.linuxCncStatus.machine.task_state,
        hardwareEstop: s.linuxCncStatus.machine.error === true,
        plasmaAvailable: s.plasmaAvailable,
        torchEnabled: Boolean(plasmac['torch-enable']),
        thcEnabled: Boolean(plasmac['thc-enabled']),
        torchOn: Boolean(plasmac['torch-on']),
        programPaused: isProgramInterpreterPaused(programSlice),
        halSoftkey14Active: isHalSoftkeyActive(halSoftkeys, 8),
        halSoftkey15Active: isHalSoftkeyActive(halSoftkeys, 13),
        halSoftkey16Active: isHalSoftkeyActive(halSoftkeys, 16),
      };
    }),
  );
  const estopActive = taskState === TaskState.STATE_ESTOP || hardwareEstop;
  const machineOn = taskState === TaskState.STATE_ON;

  const activeStateByButton: Record<number, boolean> = {
    1: machineOn,
    4: estopActive,
    14: programPaused,
    17: torchEnabled,
    18: thcEnabled,
    19: torchOn,
    8: halSoftkey14Active,
    13: halSoftkey15Active,
    16: halSoftkey16Active,
  };

  const activeClassForButton = (num: number) => {
    if (!activeStateByButton[num]) return '';
    // Estop keeps the machine's estop colour; everything else takes its highlight, so the
    // sidebar follows the same theme as the rest of the screen.
    if (num === 4) return '!bg-destructive !text-destructive-foreground !border-destructive';
    return '!bg-primary !text-primary-foreground !border-primary';
  };

  const format = usePlasmaScreenFormat();

  const buttonLabel = (num: VirtualSidebarButtonId) =>
    getVirtualSidebarButtonLabel(num, t, 'virtualSidebar.');

  return (
    <div className="h-full w-full flex flex-col items-stretch justify-start py-1 px-0 gap-0 surface-subtle border-r border-border/60 bg-background/40">
      {VIRTUAL_SIDEBAR_BUTTON_ORDER.map((num) => (
        <Button
          key={num}
          variant="surface"
          // The labels are words, not icons, so a narrower sidebar needs smaller type rather
          // than a smaller button: "Torch enable" clipped to "rch enable" helps nobody.
          className={`w-full ${format === 'wide' ? 'h-[110px] text-xs' : 'h-[86px] text-[0.6rem]'} whitespace-normal break-words font-semibold leading-tight px-1 ${activeClassForButton(num)}`}
          data-e2e={dataE2eForVirtualSidebarButton(num)}
          data-active={activeStateByButton[num] ? 'true' : 'false'}
          disabled={num >= 17 && num <= 20 && !plasmaAvailable}
          {...(isMomentarySidebarButton(num)
            ? {
                // Held, like QtPlasmaC's buttons: lifting the finger, or sliding it off the
                // button, ends the pulse or the ohmic test.
                onPointerDown: () => executeButton(num, 'virtualSidebar', 'press'),
                onPointerUp: () => executeButton(num, 'virtualSidebar', 'release'),
                onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => {
                  if (event.buttons !== 0) executeButton(num, 'virtualSidebar', 'release');
                },
              }
            : {
                onClick: VIRTUAL_SIDEBAR_ACTION_BUTTON_IDS.has(num)
                  ? () => executeButton(num, 'virtualSidebar')
                  : undefined,
              })}
        >
          {num === 1 ? (
            <span className="flex flex-col leading-tight">
              <span>{t('virtualSidebar.machineLine1')}</span>
              <span>{t('virtualSidebar.machineLine2')}</span>
            </span>
          ) : (
            buttonLabel(num)
          )}
        </Button>
      ))}
    </div>
  );
}
