import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/store';
import { formatMachineCoordinate } from '@/lib/formatCoordinates';
import { isAxisHomed } from '@/utils/homing';
import { useJointCoordinates } from '@/hooks/useJointCoordinates';
import { Card } from './ui/card';

type Axis = 'x' | 'y' | 'z';

interface CoordinatesDisplayProps {
  onClick?: () => void;
  /** When set, each row gets a zero button that sets that axis to 0 in the active system. */
  onZeroAxis?: (axis: Axis) => void;
}

const AXES: Axis[] = ['x', 'y', 'z'];

/** Spelled out in full so Tailwind finds the class names in the source. */
const AXIS_COLOR: Record<Axis, string> = {
  x: 'text-[color:var(--axis-x)]',
  y: 'text-[color:var(--axis-y)]',
  z: 'text-[color:var(--axis-z)]',
};

const baseRowClass =
  'flex justify-between items-center py-1.5 border-b border-muted-foreground/50 last:border-b-0';

function getRowClass(isHomed: boolean) {
  return `${baseRowClass}${isHomed ? '' : ' opacity-50'}`;
}

export const CoordinatesDisplay = memo(function CoordinatesDisplay({
  onClick,
  onZeroAxis,
}: CoordinatesDisplayProps) {
  const { t } = useTranslation('components');
  const { x, y, z, motionHomed, joints } = useAppStore(
    useShallow((s) => ({
      x: s.coordinates.x,
      y: s.coordinates.y,
      z: s.coordinates.z,
      motionHomed: s.linuxCncStatus.motion.homed,
      joints: s.linuxCncStatus.joints,
    })),
  );
  const jointCoordinates = useJointCoordinates();
  const homingStatus = useMemo(
    () => ({ motion: { homed: motionHomed }, joints }),
    [motionHomed, joints],
  );
  const values: Record<Axis, number> = { x, y, z };

  return (
    <Card
      className={`flex flex-col py-1.5 ${onZeroAxis ? 'min-w-[300px] max-w-[420px] flex-1 pl-5 pr-3' : 'w-[320px] px-9'} ${
        onClick ? 'cursor-pointer hover:bg-background/80 transition-colors' : ''
      }`}
      onClick={onClick}
    >
      <div>
        {AXES.map((axis) => (
          <div key={axis} className={getRowClass(isAxisHomed(homingStatus, axis, jointCoordinates))}>
            <span className={`${AXIS_COLOR[axis]} text-2xl font-semibold`}>
              {axis.toUpperCase()}
            </span>
            <span className="flex items-center gap-3">
              <span
                data-e2e={`coord-${axis}`}
                className={`${AXIS_COLOR[axis]} text-3xl font-mono tabular-nums`}
              >
                {formatMachineCoordinate(values[axis])}
              </span>
              {onZeroAxis && (
                <button
                  type="button"
                  data-e2e={`coord-zero-${axis}`}
                  aria-label={t('coordinates.zeroAxis', { axis: axis.toUpperCase() })}
                  title={t('coordinates.zeroAxis', { axis: axis.toUpperCase() })}
                  className="min-h-[2.5rem] min-w-[3.25rem] rounded-md border border-border/50 bg-background/60 px-2 text-sm font-semibold uppercase text-foreground transition-colors hover:border-border"
                  // The card itself opens the coordinate systems dialog.
                  onClick={(event) => {
                    event.stopPropagation();
                    onZeroAxis(axis);
                  }}
                >
                  {t('coordinates.zero')}
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
});
