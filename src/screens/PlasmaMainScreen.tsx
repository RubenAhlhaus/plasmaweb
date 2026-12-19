import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useSendCommand } from '@/api/backendCommands';
import { CoordinatesDisplay } from '@/components/CoordinatesDisplay';
import { SliderControl } from '@/components/SliderControl';
import { DirectionalControl } from '@/components/DirectionalControl';
import { IncrementSelector } from '@/components/IncrementSelector';
import { CutRecoveryPad } from '@/components/plasma/CutRecoveryPad';
import { usePlasmaScreenFormat } from '@/hooks/usePlasmaScreenFormat';
import { usePlasmaTooltips } from '@/hooks/usePlasmaTooltips';
import type { PlasmaScreenFormat } from '@/lib/plasmaScreenFormat';
import { PowerMaxPanel } from '@/components/plasma/PowerMaxPanel';
import { SheetAlignControl } from '@/components/plasma/SheetAlignControl';
import { SingleCutControl } from '@/components/plasma/SingleCutControl';
import { UserButtonPanel } from '@/components/plasma/UserButtonPanel';
import { HeightOverrideControl } from '@/components/plasma/HeightOverrideControl';
import { PlasmaLed } from '@/components/plasma/PlasmaLed';
import { PlasmaReadout } from '@/components/plasma/PlasmaReadout';
import { PlasmaStatisticsPanel } from '@/components/plasma/PlasmaStatisticsPanel';
import { PlasmaToggleButton } from '@/components/plasma/PlasmaToggleButton';
import { eventBus } from '@/eventBus';
import { useJogPanelSize } from '@/hooks/useJogPanelSize';
import { useSpindleFeedSlidersFromStatus } from '@/hooks/useSpindleFeedSlidersFromStatus';
import { DEFAULT_TORCH_PULSE_SECONDS, usePlasmaCommands } from '@/hooks/usePlasmaCommands';
import { usePlasmacFlag, usePlasmacNumber, usePlasmacPin } from '@/hooks/usePlasmaPins';
import { useAppStore } from '@/store';

/**
 * QtPlasmaC's MAIN tab.
 *
 * Everything shown here is a HAL pin: no value is computed in the browser, and every
 * control writes a setpoint and then waits for the pin to come back. Losing the WebSocket
 * therefore blanks the display but cannot change machine state — torch enable, THC enable
 * and friends are latched in HAL, not here.
 */
/**
 * How the screen divides itself, per format. Upstream ships three whole screens for this; the
 * arrangement is the only thing that differs between them, so it is the only thing here that
 * does. On a tall panel the tools stack under the readouts rather than beside them, because a
 * 25 rem column beside a 750 px screen leaves nothing for the readouts.
 */
const MAIN_GRID: Record<PlasmaScreenFormat, string> = {
  wide: 'grid-cols-[minmax(0,1fr)_25rem]',
  standard: 'grid-cols-[minmax(0,1fr)_20rem]',
  tall: 'grid-rows-[minmax(0,1fr)_auto]',
};

/** The readouts are the first thing to lose columns when the screen narrows. */
const READOUT_GRID: Record<PlasmaScreenFormat, string> = {
  wide: 'grid-cols-4',
  standard: 'grid-cols-2 xl:grid-cols-4',
  tall: 'grid-cols-2',
};

export function PlasmaMainScreen() {
  const { t } = useTranslation('plasma');
  const jogPanelRef = useRef<HTMLDivElement>(null);
  const jogSize = useJogPanelSize(jogPanelRef);
  const commands = usePlasmaCommands();
  const sendCommand = useSendCommand();
  const { feedRate: programFeed, feedOverridePercent } = useSpindleFeedSlidersFromStatus();

  const available = useAppStore((s) => s.plasmaAvailable);
  const plasmaState = useAppStore((s) => s.plasmaState);

  const arcVoltage = usePlasmacNumber('arc-voltage-out');
  const targetVolts = usePlasmacNumber('target-volts');
  const zHeight = usePlasmacNumber('z-height');
  const feedRate = usePlasmacNumber('current-feed-rate');

  const torchOn = usePlasmacFlag('torch-on');
  const arcOk = usePlasmacFlag('arc-ok-out');
  const thcActive = usePlasmacFlag('thc-active');
  const ledUp = usePlasmacFlag('led-up');
  const ledDown = usePlasmacFlag('led-down');
  const cornerLocked = usePlasmacFlag('cornerlock-is-locked');
  const voidLocked = usePlasmacFlag('voidlock-is-locked');
  // Sensors are one shared "something tripped" output on plasmac; float/ohmic/breakaway
  // arrive debounced on the input side, so both are shown.
  const sensorActive = usePlasmacFlag('sensor-active');
  const floatSwitch = usePlasmacPin('float-switch');
  const ohmicProbe = usePlasmacPin('ohmic-probe');
  const breakaway = usePlasmacPin('breakaway');

  const torchEnabled = usePlasmacFlag('torch-enable');
  // Sent with each press: plasmac's pulse-time pin starts at 0, which on 2.9 means no pulse.
  const torchPulseTime = useAppStore(
    (s) => s.plasmaParameters?.torchPulseTime ?? DEFAULT_TORCH_PULSE_SECONDS,
  );
  const thcEnabled = usePlasmacFlag('thc-enabled');
  const cornerlockEnable = usePlasmacFlag('cornerlock-enable');
  const voidlockEnable = usePlasmacFlag('voidlock-enable');
  const autoVolts = usePlasmacFlag('use-auto-volts');
  const meshEnable = usePlasmacFlag('mesh-enable');
  const ohmicProbeEnable = usePlasmacFlag('ohmic-probe-enable');
  // Probing and recovery only make sense while the program is paused or idle, and plasmac
  // itself is the authority on that — hence `paused-motion`, not a flag of our own.
  const pausedMotion = usePlasmacFlag('paused-motion');
  const programPaused = usePlasmacFlag('program-is-paused');

  if (!available) {
    return (
      <div
        className="flex h-full items-center justify-center text-sm text-muted-foreground"
        data-e2e="plasma-unavailable"
      >
        {t('unavailable')}
      </div>
    );
  }

  const format = usePlasmaScreenFormat();
  // QtPlasmaC's own wording, and its own switch for whether to show it at all.
  const tip = usePlasmaTooltips();

  // min-h + leading-tight rather than a fixed height: "Cycle start" and "Torch pulse" wrap
  // to two lines in German and in narrow kiosk widths.
  const cycleButtonClass =
    'flex min-h-[3.25rem] flex-1 items-center justify-center rounded-lg border border-border/40 bg-card px-3 py-2 text-center text-sm font-semibold uppercase leading-tight tracking-wide text-foreground transition-colors hover:border-border/70';

  return (
    <div
      className={`grid h-full min-h-0 gap-4 ${MAIN_GRID[format]}`}
      data-e2e="plasma-main"
      data-format={format}
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        <div className="flex flex-wrap items-center gap-3">
          <CoordinatesDisplay
            onClick={() =>
              eventBus.publish('ui.coordinates.openDialog', { source: 'coordinatesDisplay' })
            }
            // Same as typing 0 into the axis dialog: the backend works out the offset from
            // the machine position, in whichever coordinate system is active.
            onZeroAxis={(axis) => sendCommand('motion', 'set_axis_coordinate', { axis, value: 0 })}
          />
          <div className="w-[180px] shrink-0" data-e2e="plasma-feed-override">
            <SliderControl
              value={programFeed}
              integerDisplay
              percentage={feedOverridePercent}
              label={t('readout.feedOverride')}
              unit="mm/min"
              onClick={() => eventBus.publish('ui.feed.openDialog', { source: 'sliderControl' })}
            />
          </div>
        </div>

        <div className={`grid gap-3 ${READOUT_GRID[format]}`}>
          <PlasmaReadout
            label={t('readout.arcVoltage')}
            value={arcVoltage}
            unit={t('units.volts')}
            emphasis
            data-e2e="plasma-arc-voltage"
          />
          <PlasmaReadout
            label={t('readout.targetVoltage')}
            value={targetVolts}
            unit={t('units.volts')}
            data-e2e="plasma-target-voltage"
          />
          <PlasmaReadout
            label={t('readout.zHeight')}
            value={zHeight}
            decimals={2}
            data-e2e="plasma-z-height"
          />
          <PlasmaReadout
            label={t('readout.cutFeedRate')}
            value={feedRate}
            decimals={0}
            data-e2e="plasma-feed-rate"
          />
        </div>

        <section className="rounded-lg border border-border/25 bg-card px-3 py-3">
          <div className="mb-2 flex items-baseline gap-2">
            <span className="text-[0.65rem] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('state.title')}
            </span>
            <span className="font-mono text-sm text-foreground" data-e2e="plasma-state-name">
              {plasmaState.stateName ?? '—'}
            </span>
            {plasmaState.stopTypeName && plasmaState.stopTypeName !== 'NONE' && (
              <span className="text-xs uppercase text-[color:var(--plasma-led)]" data-e2e="plasma-stop-type">
                {plasmaState.stopTypeName}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-y-2 sm:grid-cols-4">
            <PlasmaLed label={t('led.torchOn')} on={torchOn} tone="red" data-e2e="plasma-led-torch-on" />
            <PlasmaLed label={t('led.arcOk')} on={arcOk} data-e2e="plasma-led-arc-ok" />
            <PlasmaLed label={t('led.thcActive')} on={thcActive} tone="blue" data-e2e="plasma-led-thc-active" />
            <PlasmaLed label={t('led.sensorActive')} on={sensorActive} tone="amber" data-e2e="plasma-led-sensor" />
            <PlasmaLed label={t('led.up')} on={ledUp} tone="blue" data-e2e="plasma-led-up" />
            <PlasmaLed label={t('led.down')} on={ledDown} tone="blue" data-e2e="plasma-led-down" />
            <PlasmaLed label={t('led.cornerLocked')} on={cornerLocked} tone="amber" data-e2e="plasma-led-cornerlock" />
            <PlasmaLed label={t('led.voidLocked')} on={voidLocked} tone="amber" data-e2e="plasma-led-voidlock" />
            <PlasmaLed
              label={t('led.float')}
              on={floatSwitch === undefined ? undefined : Boolean(floatSwitch)}
              tone="amber"
              data-e2e="plasma-led-float"
            />
            <PlasmaLed
              label={t('led.ohmic')}
              on={ohmicProbe === undefined ? undefined : Boolean(ohmicProbe)}
              tone="amber"
              data-e2e="plasma-led-ohmic"
            />
            <PlasmaLed
              label={t('led.breakaway')}
              on={breakaway === undefined ? undefined : Boolean(breakaway)}
              tone="red"
              data-e2e="plasma-led-breakaway"
            />
          </div>
        </section>

        <HeightOverrideControl />

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <PlasmaToggleButton
            label={t('toggle.torchEnable')}
            active={torchEnabled}
            onToggle={(next) => commands.torchEnable(next)}
            title={tip('torchEnable')}
            data-e2e="plasma-toggle-torch"
          />
          <PlasmaToggleButton
            label={t('toggle.thcEnable')}
            active={thcEnabled}
            onToggle={(next) => commands.thcEnable(next)}
            title={tip('thcEnable')}
            data-e2e="plasma-toggle-thc"
          />
          <PlasmaToggleButton
            label={t('toggle.autoVolts')}
            active={autoVolts}
            onToggle={(next) => commands.setEnable('autoVolts', next)}
            title={tip('autoVolts')}
            data-e2e="plasma-toggle-auto-volts"
          />
          <PlasmaToggleButton
            label={t('toggle.cornerLock')}
            active={cornerlockEnable}
            onToggle={(next) => commands.setEnable('cornerlock', next)}
            title={tip('cornerLock')}
            data-e2e="plasma-toggle-cornerlock"
          />
          <PlasmaToggleButton
            label={t('toggle.voidLock')}
            active={voidlockEnable}
            onToggle={(next) => commands.setEnable('voidlock', next)}
            title={tip('voidLock')}
            data-e2e="plasma-toggle-voidlock"
          />
          <PlasmaToggleButton
            label={t('toggle.mesh')}
            active={meshEnable}
            onToggle={(next) => commands.setEnable('mesh', next)}
            title={tip('mesh')}
            data-e2e="plasma-toggle-mesh"
          />
          {/* Off is also the way out when the ohmic circuit reads closed with the torch in the
              air: plasmac then counts the torch as touching and inhibits every jog. */}
          <PlasmaToggleButton
            label={t('toggle.ohmicProbe')}
            active={ohmicProbeEnable}
            onToggle={(next) => commands.setEnable('ohmicProbe', next)}
            title={tip('ohmicProbe')}
            data-e2e="plasma-toggle-ohmic-probe"
          />
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-cycle-start"
            onClick={() => eventBus.publish('ui.program.cycleStart', { source: 'plasmaScreen' })}
          >
            {t('cycle.start')}
          </button>
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-cycle-pause"
            onClick={() => eventBus.publish('ui.program.pause', { source: 'plasmaScreen' })}
          >
            {t('cycle.pause')}
          </button>
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-cycle-stop"
            onClick={() => eventBus.publish('ui.program.stop', { source: 'plasmaScreen' })}
          >
            {t('cycle.stop')}
          </button>
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-probe-test"
            // A fixed five seconds, the way QtPlasmaC's default PROBE TEST button is
            // configured; pressing again while it runs aborts it.
            onClick={() => commands.probeTest(5)}
          >
            {t('test.probe')}
          </button>
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-ohmic-test"
            onPointerDown={() => commands.ohmicTest(true)}
            onPointerUp={() => commands.ohmicTest(false)}
            onPointerLeave={() => commands.ohmicTest(false)}
          >
            {t('test.ohmic')}
          </button>
          <button
            type="button"
            className={cycleButtonClass}
            data-e2e="plasma-torch-pulse"
            // Momentary, exactly like QtPlasmaC's button: press raises the pulse pins,
            // release drops them again.
            onPointerDown={() => commands.torchPulse('press', torchPulseTime)}
            onPointerUp={() => commands.torchPulse('release')}
            onPointerLeave={() => commands.torchPulse('release')}
          >
            {t('cycle.torchPulse')}
          </button>
        </div>
      </div>

      <div ref={jogPanelRef} className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        <CutRecoveryPad paused={programPaused || pausedMotion} />
        <SingleCutControl />
        <SheetAlignControl />
        <PowerMaxPanel />
        <UserButtonPanel />
        <div className="flex items-start gap-3">
          {/* The selector is a fixed-width column of increments; letting it shrink clips
              the labels, so the jog pad takes the remaining space instead. */}
          <div className="flex-shrink-0">
            <IncrementSelector size={jogSize} />
          </div>
          <div className="min-w-0 flex-1">
            <DirectionalControl size={jogSize} />
          </div>
        </div>
        <PlasmaStatisticsPanel />
      </div>
    </div>
  );
}
