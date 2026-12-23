import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Ban, Copy, Lock, RotateCcw, RotateCw, Trash2, Unlock } from 'lucide-react';

import { useNestStore } from '@/features/nest/layout/nestStore';

/** Manual rotation steps, degrees; positive is counter-clockwise. */
const ROTATE_STEP_DEG = 5;
const ROTATE_QUARTER_DEG = 90;

export type NestPartToolbarProps = {
  /** False while auto-arrange owns the positions. */
  disabled: boolean;
};

function ToolButton({
  label,
  e2e,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  e2e: string;
  active?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      data-e2e={e2e}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-11 w-11 items-center justify-center rounded-md border transition-colors disabled:opacity-40 ${
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border/40 bg-card text-foreground hover:border-border/80'
      }`}
    >
      {children}
    </button>
  );
}

/** A rotate icon with "90" under it, so the quarter-turn buttons read apart from the 5° ones. */
function QuarterTurn({ children }: { children: ReactNode }) {
  return (
    <span className="flex flex-col items-center leading-none">
      {children}
      <span className="text-[10px] font-semibold">90</span>
    </span>
  );
}

/**
 * Duplicate, rotate −5° / +5° and −90° / +90°, lock and delete for the selected instance. Floats beside it on
 * the sheet.
 * A locked instance keeps its position and angle, so rotate is off while it is locked. Disable leaves the
 * instance out of the program (already cut); a disabled instance can't be rotated, moved or unlocked either.
 */
export function NestPartToolbar({ disabled }: NestPartToolbarProps) {
  const { t } = useTranslation('plasma');
  const selectedId = useNestStore((s) => s.selectedId);
  const locked = useNestStore((s) => s.instances.find((i) => i.id === s.selectedId)?.locked ?? false);
  const off = useNestStore((s) => s.instances.find((i) => i.id === s.selectedId)?.disabled ?? false);
  const { duplicate, rotate, toggleLock, toggleDisabled, remove, select } = useNestStore.getState();
  const fixed = locked || off;
  if (!selectedId) return null;

  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-border/40 bg-background/90 p-1 shadow-lg"
      data-e2e="nest-toolbar"
    >
      <ToolButton
        label={t('nest.duplicate')}
        e2e="nest-duplicate"
        disabled={disabled}
        onClick={() => {
          const id = duplicate(selectedId);
          if (id) select(id);
        }}
      >
        <Copy className="h-5 w-5" />
      </ToolButton>
      <ToolButton
        label={t('nest.rotateCw')}
        e2e="nest-rotate-cw"
        disabled={disabled || fixed}
        onClick={() => rotate(selectedId, -ROTATE_STEP_DEG)}
      >
        <RotateCw className="h-5 w-5" />
      </ToolButton>
      <ToolButton
        label={t('nest.rotateCcw')}
        e2e="nest-rotate-ccw"
        disabled={disabled || fixed}
        onClick={() => rotate(selectedId, ROTATE_STEP_DEG)}
      >
        <RotateCcw className="h-5 w-5" />
      </ToolButton>
      <ToolButton
        label={t('nest.rotateCw90')}
        e2e="nest-rotate-cw-90"
        disabled={disabled || fixed}
        onClick={() => rotate(selectedId, -ROTATE_QUARTER_DEG)}
      >
        <QuarterTurn>
          <RotateCw className="h-4 w-4" />
        </QuarterTurn>
      </ToolButton>
      <ToolButton
        label={t('nest.rotateCcw90')}
        e2e="nest-rotate-ccw-90"
        disabled={disabled || fixed}
        onClick={() => rotate(selectedId, ROTATE_QUARTER_DEG)}
      >
        <QuarterTurn>
          <RotateCcw className="h-4 w-4" />
        </QuarterTurn>
      </ToolButton>
      <ToolButton
        label={locked ? t('nest.unlock') : t('nest.lock')}
        e2e="nest-lock"
        active={locked}
        disabled={disabled || off}
        onClick={() => toggleLock(selectedId)}
      >
        {locked ? <Lock className="h-5 w-5" /> : <Unlock className="h-5 w-5" />}
      </ToolButton>
      <ToolButton
        label={off ? t('nest.enablePart') : t('nest.disablePart')}
        e2e="nest-disable"
        active={off}
        disabled={disabled}
        onClick={() => toggleDisabled(selectedId)}
      >
        <Ban className="h-5 w-5" />
      </ToolButton>
      <ToolButton
        label={t('nest.delete')}
        e2e="nest-delete"
        disabled={disabled}
        onClick={() => remove(selectedId)}
      >
        <Trash2 className="h-5 w-5" />
      </ToolButton>
    </div>
  );
}
