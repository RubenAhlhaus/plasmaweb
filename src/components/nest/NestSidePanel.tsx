import { useState, type ChangeEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { importDxf } from '@/features/nest/dxf/importDxf';
import { buildPartDef } from '@/features/nest/geometry/classify';
import { bounds } from '@/features/nest/geometry/transform';
import { MAX_PART_SCALE, MIN_PART_SCALE, useNestStore } from '@/features/nest/layout/nestStore';
import type { Validation } from '@/features/nest/layout/validate';
import { pierceMark, type PierceMark, type PlanProblem } from '@/features/nest/toolpath/plan';

import { issueColor } from './issueColors';
import { isFixed, type PartDef, type PierceMode } from '@/features/nest/types';

export type ArrangeStatus = {
  running: boolean;
  elapsedS: number;
  limitS: number;
  /** Parts the last finished arrange could not place; null before the first run. */
  unplaced: number | null;
};

export type NestSidePanelProps = {
  validation: Validation;
  arrange: ArrangeStatus;
  onArrange: () => void;
  onStopArrange: () => void;
  onSave: () => void;
  onOpen: () => void;
  /** Outcome of the last save / open, shown under the buttons. */
  fileMessage: string | null;
  /** Send to program; only reachable while the layout validates. */
  onSend?: () => void;
  /** The program for this layout failed LinuxCNC's check; Send stays off until the layout changes. */
  sendBlocked?: boolean;
  /** A check or send is in flight. */
  sendBusy?: boolean;
  /** Outcome of the last send, shown under the button. */
  sendMessage?: string | null;
  /** Why the program failed the check, listed under the button. */
  sendReasons?: string[];
  /** Pierce-pick mode for the selected part (taps on the sheet choose where its contours pierce). */
  pierceEdit?: boolean;
  onPierceEdit?: (on: boolean) => void;
};

type ImportNote = { key: string; file: string; text: string; kind: 'error' | 'warning' };

const PIERCE_OPTIONS: Array<PierceMode | null> = ['inside', 'outside', 'line', null];

const sectionClass = 'flex flex-col gap-2 rounded-lg border border-border/30 bg-card/60 p-3';
const headingClass = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
const buttonClass =
  'rounded-md border border-border/40 bg-card px-4 py-2 text-sm font-semibold uppercase tracking-wide hover:border-border/70 disabled:opacity-40';

function readText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function Segmented({
  value,
  onChange,
  label,
  e2e,
  small,
}: {
  value: PierceMode | null;
  onChange: (mode: PierceMode | null) => void;
  label: (mode: PierceMode | null) => string;
  e2e: (mode: PierceMode | null) => string;
  small?: boolean;
}) {
  return (
    <div className="grid grid-cols-4 gap-1" role="radiogroup">
      {PIERCE_OPTIONS.map((mode) => (
        <button
          key={mode ?? 'default'}
          type="button"
          role="radio"
          aria-checked={value === mode}
          data-e2e={e2e(mode)}
          onClick={() => onChange(mode)}
          className={`rounded-md border px-1 font-semibold transition-colors ${small ? 'py-1 text-[11px]' : 'py-2 text-xs'} ${
            value === mode
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border/30 bg-background/60 text-foreground hover:border-border/70'
          }`}
        >
          {label(mode)}
        </button>
      ))}
    </div>
  );
}

/** Marks on a part's contours, each kind once, in a fixed order. */
function partMarks(part: PartDef): PierceMark[] {
  const found = new Set(part.contours.map((_, i) => pierceMark(part, i)));
  return (['line', 'partSide'] as PierceMark[]).filter((m) => found.has(m));
}

function MarkBadge({ mark, label }: { mark: PierceMark; label: string }) {
  return (
    <span
      className="rounded border border-dashed px-1 text-[10px] font-semibold uppercase tracking-wide"
      style={{ borderColor: '#ffa500', color: '#ffa500' }}
      data-e2e={`nest-mark-${mark}`}
    >
      {label}
    </span>
  );
}

/** A pierce change waiting for the operator to accept the kerf on the part side. */
type PendingPierce = { partId: string; partName: string; index: number | null; mode: PierceMode; count: number };

/**
 * Scale of the selected part, in percent of the DXF, committed on Enter or when the field loses focus.
 * Keyed by part and scale, so it shows the stored value again after a commit or a different selection.
 */
function ScaleField({ part, disabled, cut }: { part: PartDef; disabled: boolean; cut: boolean }) {
  const { t } = useTranslation('plasma');
  const setPartScale = useNestStore((s) => s.setPartScale);
  const percent = Number(((part.scale ?? 1) * 100).toFixed(2));
  const [text, setText] = useState(String(percent));
  const b = bounds(part.contours.flatMap((c) => c.pts));
  const commit = () => {
    const value = Number(text.replace(',', '.'));
    if (Number.isFinite(value) && value > 0) setPartScale(part.id, value / 100);
    else setText(String(percent));
  };
  return (
    <div className="flex flex-col gap-1 pt-1 text-sm">
      <div className="flex items-center justify-between gap-2">
        <label className={headingClass} htmlFor="nest-scale">
          {t('nest.scale')}
        </label>
        <span className="flex items-center gap-1">
          <input
            id="nest-scale"
            type="number"
            inputMode="decimal"
            min={MIN_PART_SCALE * 100}
            max={MAX_PART_SCALE * 100}
            step="any"
            value={text}
            disabled={disabled || cut}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') setText(String(percent));
            }}
            className="w-20 rounded border border-border/50 bg-background px-2 py-1 text-right tabular-nums"
            data-e2e="nest-scale"
          />
          <span>%</span>
        </span>
      </div>
      <div className="flex items-baseline justify-between">
        <span className={headingClass}>{t('nest.size')}</span>
        <span className="tabular-nums" data-e2e="nest-size">
          {(b.maxX - b.minX).toFixed(1)} × {(b.maxY - b.minY).toFixed(1)} mm
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{cut ? t('nest.scaleLockedHint') : t('nest.scaleHint')}</p>
    </div>
  );
}

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className={sectionClass}>
      {title && <h3 className={headingClass}>{title}</h3>}
      {children}
    </section>
  );
}

/** The right-hand column of the NEST screen, top to bottom as in layout B. */
export function NestSidePanel({
  validation,
  arrange,
  onArrange,
  onStopArrange,
  onSave,
  onOpen,
  fileMessage,
  onSend = () => undefined,
  sendBlocked = false,
  sendBusy = false,
  sendMessage = null,
  sendReasons = [],
  pierceEdit = false,
  onPierceEdit = () => undefined,
}: NestSidePanelProps) {
  const { t } = useTranslation('plasma');
  const parts = useNestStore((s) => s.parts);
  const instances = useNestStore((s) => s.instances);
  const selectedId = useNestStore((s) => s.selectedId);
  const { addPart, select, setPartPierce, setContourPierce, clearPiercePoints, setAllDisabled } =
    useNestStore.getState();
  const [notes, setNotes] = useState<ImportNote[]>([]);
  const [showContours, setShowContours] = useState(false);
  const [pendingPierce, setPendingPierce] = useState<PendingPierce | null>(null);

  const selected = instances.find((i) => i.id === selectedId) ?? null;
  const selectedPart = selected ? parts.find((p) => p.id === selected.partId) ?? null : null;
  const partName = (instanceId: string) => {
    const inst = instances.find((i) => i.id === instanceId);
    return parts.find((p) => p.id === inst?.partId)?.name ?? instanceId;
  };
  const listed = parts
    .map((part) => ({ part, copies: instances.filter((i) => i.partId === part.id) }))
    .filter((row) => row.copies.length > 0);
  const canArrange = instances.some((i) => !isFixed(i));

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const files = Array.from(input.files ?? []);
    const next: ImportNote[] = [];
    for (const file of files) {
      const note = (text: string, kind: ImportNote['kind']) =>
        next.push({ key: `${file.name}-${next.length}`, file: file.name, text, kind });
      let text: string;
      try {
        text = await readText(file);
      } catch (err) {
        note(err instanceof Error ? err.message : String(err), 'error');
        continue;
      }
      const imported = importDxf(text);
      if (!imported.ok) {
        note(imported.error, 'error');
        continue;
      }
      const built = buildPartDef(file.name.replace(/\.dxf$/i, ''), imported.contours);
      if (!built.ok) {
        note(built.error, 'error');
        continue;
      }
      imported.warnings.forEach((w) => note(w, 'warning'));
      select(addPart(built.part));
    }
    setNotes(next);
    input.value = '';
  };

  const pierceLabel = (mode: PierceMode | null) => t(`nest.pierceMode.${mode ?? 'default'}`);
  const markLabel = (mark: PierceMark) => t(`nest.mark.${mark}`);

  /**
   * Applies a part (index null) or contour pierce choice. One that puts the kerf on the part side of a
   * contour that didn't have it there (part out of size, pierce on the part) is confirmed first.
   */
  const choosePierce = (part: PartDef, index: number | null, mode: PierceMode | null) => {
    const apply = () => (index === null ? setPartPierce(part.id, mode) : setContourPierce(part.id, index, mode));
    let next: PartDef;
    if (index === null) next = { ...part, pierce: mode };
    else {
      const contourPierce = { ...part.contourPierce };
      if (mode === null) delete contourPierce[index];
      else contourPierce[index] = mode;
      next = { ...part, contourPierce };
    }
    const count = part.contours.filter(
      (_, i) => pierceMark(next, i) === 'partSide' && pierceMark(part, i) !== 'partSide',
    ).length;
    if (count === 0 || mode === null) {
      apply();
      return;
    }
    setPendingPierce({ partId: part.id, partName: part.name, index, mode, count });
  };
  const confirmPierce = () => {
    const pending = pendingPierce;
    setPendingPierce(null);
    if (!pending) return;
    if (pending.index === null) setPartPierce(pending.partId, pending.mode);
    else setContourPierce(pending.partId, pending.index, pending.mode);
  };
  const contourDefault = (part: PartDef, index: number) => part.pierce ?? part.contours[index].defaultPierce;
  /** One line per distinct text, in its message's colour (the same as its marking on the sheet). */
  const describe = (list: PlanProblem[], kind: 'error' | 'warning') => {
    const lines = new Map<string, string>();
    for (const p of list) {
      const text = p.instanceId ? t('nest.problem', { part: partName(p.instanceId), message: p.message }) : p.message;
      if (!lines.has(text)) lines.set(text, issueColor(p.message, kind));
    }
    return Array.from(lines, ([text, color]) => ({ text, color }));
  };
  const problems = describe(validation.problems, 'error');
  const warnings = describe(validation.warnings, 'warning');

  return (
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1" data-e2e="nest-side-panel">
      <Section>
        <label className={`${buttonClass} cursor-pointer text-center`}>
          {t('nest.import')}
          <input
            type="file"
            accept=".dxf"
            multiple
            className="sr-only"
            data-e2e="nest-import"
            onChange={(e) => void onFiles(e)}
          />
        </label>
        {notes.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs" data-e2e="nest-import-notes">
            {notes.map((n) => (
              <li key={n.key} className={n.kind === 'error' ? 'text-destructive' : 'text-muted-foreground'}>
                {n.kind === 'error'
                  ? t('nest.importError', { file: n.file, error: n.text })
                  : t('nest.importWarning', { file: n.file, warning: n.text })}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t('nest.parts')}>
        {listed.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('nest.noParts')}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {listed.map(({ part, copies }) => (
              <li key={part.id}>
                <button
                  type="button"
                  data-e2e={`nest-part-${part.id}`}
                  onClick={() => select(copies[0].id)}
                  className={`flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm ${
                    selectedPart?.id === part.id
                      ? 'border-primary text-foreground'
                      : 'border-border/20 text-foreground hover:border-border/60'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="truncate">{part.name}</span>
                    {partMarks(part).map((mark) => (
                      <MarkBadge key={mark} mark={mark} label={markLabel(mark)} />
                    ))}
                  </span>
                  <span className="flex shrink-0 flex-col items-end tabular-nums text-muted-foreground">
                    <span>{t('nest.copies', { count: copies.length })}</span>
                    {copies.some((c) => c.disabled) && (
                      <span className="text-[11px]" data-e2e={`nest-part-disabled-${part.id}`}>
                        {t('nest.disabledCopies', { count: copies.filter((c) => c.disabled).length })}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {selected && selectedPart ? (
        <Section title={t('nest.pierce')}>
          {selected.disabled && (
            <p className="text-xs text-muted-foreground" data-e2e="nest-disabled-hint">
              {t('nest.disabledHint')}
            </p>
          )}
          <Segmented
            value={selectedPart.pierce}
            onChange={(mode) => choosePierce(selectedPart, null, mode)}
            label={pierceLabel}
            e2e={(mode) => `nest-pierce-${mode ?? 'default'}`}
          />
          <button
            type="button"
            aria-expanded={showContours}
            data-e2e="nest-contours-toggle"
            onClick={() => setShowContours((v) => !v)}
            className="self-start text-xs font-semibold text-primary underline-offset-4 hover:underline"
          >
            {t('nest.contours')}
          </button>
          {showContours && (
            <ul className="flex flex-col gap-2" data-e2e="nest-contours">
              {selectedPart.contours.map((c, i) => (
                <li key={i} className="flex flex-col gap-1">
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    {t('nest.contour', { index: i + 1, role: t(`nest.role.${c.role}`) })}
                    {(() => {
                      const mark = pierceMark(selectedPart, i);
                      return mark ? <MarkBadge mark={mark} label={markLabel(mark)} /> : null;
                    })()}
                  </span>
                  <Segmented
                    small
                    value={selectedPart.contourPierce[i] ?? null}
                    onChange={(mode) => choosePierce(selectedPart, i, mode)}
                    label={(mode) =>
                      mode ? pierceLabel(mode) : `${pierceLabel(null)} (${pierceLabel(contourDefault(selectedPart, i))})`
                    }
                    e2e={(mode) => `nest-contour-${i}-${mode ?? 'default'}`}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-baseline justify-between pt-1 text-sm">
            <span className={headingClass}>{t('nest.rotation')}</span>
            <span className="font-semibold tabular-nums" data-e2e="nest-rotation">
              {Number(selected.rot.toFixed(1))}°
            </span>
          </div>
          <div className="flex flex-col gap-1 pt-1">
            <div className="flex gap-1">
              <button
                type="button"
                aria-pressed={pierceEdit}
                data-e2e="nest-pierce-pick"
                disabled={arrange.running}
                onClick={() => onPierceEdit(!pierceEdit)}
                className={`flex-1 rounded border px-2 py-1 text-xs font-semibold ${
                  pierceEdit ? 'border-primary bg-primary text-primary-foreground' : 'border-border/50'
                }`}
              >
                {pierceEdit ? t('nest.piercePickDone') : t('nest.piercePick')}
              </button>
              <button
                type="button"
                data-e2e="nest-pierce-reset"
                disabled={arrange.running || Object.keys(selectedPart.pierceAt ?? {}).length === 0}
                onClick={() => clearPiercePoints(selectedPart.id)}
                className="rounded border border-border/50 px-2 py-1 text-xs font-semibold disabled:opacity-40"
              >
                {t('nest.pierceReset')}
              </button>
            </div>
            {pierceEdit && <p className="text-xs text-muted-foreground">{t('nest.piercePickHint')}</p>}
          </div>
          <ScaleField
            key={`${selectedPart.id}:${selectedPart.scale ?? 1}`}
            part={selectedPart}
            disabled={arrange.running}
            cut={instances.some((i) => i.partId === selectedPart.id && i.disabled)}
          />
        </Section>
      ) : (
        <Section>
          <p className="text-xs text-muted-foreground">{t('nest.noSelection')}</p>
        </Section>
      )}

      <Section>
        {arrange.running ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm tabular-nums" data-e2e="nest-arrange-progress">
              {t('nest.arranging', { elapsed: Math.floor(arrange.elapsedS), limit: arrange.limitS })}
            </span>
            <button type="button" className={buttonClass} data-e2e="nest-stop" onClick={onStopArrange}>
              {t('nest.stop')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={buttonClass}
            data-e2e="nest-auto-arrange"
            disabled={!canArrange}
            onClick={onArrange}
          >
            {t('nest.autoArrange')}
          </button>
        )}
        {!arrange.running && arrange.unplaced !== null && arrange.unplaced > 0 && (
          <p className="text-xs text-destructive">{t('nest.unplaced', { count: arrange.unplaced })}</p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            className={buttonClass}
            data-e2e="nest-disable-all"
            disabled={arrange.running || !instances.some((i) => !i.disabled)}
            onClick={() => setAllDisabled(true)}
          >
            {t('nest.disableAll')}
          </button>
          <button
            type="button"
            className={buttonClass}
            data-e2e="nest-enable-all"
            disabled={arrange.running || !instances.some((i) => i.disabled)}
            onClick={() => setAllDisabled(false)}
          >
            {t('nest.enableAll')}
          </button>
        </div>
        <p className="text-xs text-muted-foreground">{t('nest.disableAllHint')}</p>
      </Section>

      <Section>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={buttonClass} data-e2e="nest-save" onClick={onSave} disabled={arrange.running}>
            {t('nest.save')}
          </button>
          <button type="button" className={buttonClass} data-e2e="nest-open" onClick={onOpen} disabled={arrange.running}>
            {t('nest.open')}
          </button>
        </div>
        {fileMessage && (
          <p className="text-xs text-muted-foreground" data-e2e="nest-file-message">
            {fileMessage}
          </p>
        )}
      </Section>

      <Section>
        <Button
          size="lg"
          className="w-full font-semibold uppercase tracking-wide"
          data-e2e="nest-send"
          disabled={!validation.ok || arrange.running || sendBlocked || sendBusy}
          onClick={onSend}
        >
          {sendBusy ? t('nest.sending') : t('nest.send')}
        </Button>
        {sendMessage && (
          <p className="text-xs text-muted-foreground" data-e2e="nest-send-message">
            {sendMessage}
          </p>
        )}
        {sendReasons.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs text-destructive" data-e2e="nest-send-reasons">
            {sendReasons.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        )}
        {problems.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs" data-e2e="nest-problems">
            {problems.map(({ text, color }) => (
              <li key={text} className="flex gap-1.5" style={{ color }}>
                <span aria-hidden className="font-bold">
                  ✕
                </span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
        {warnings.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs" data-e2e="nest-warnings">
            {warnings.map(({ text, color }) => (
              <li key={text} className="flex gap-1.5" style={{ color }}>
                <span aria-hidden className="font-bold">
                  !
                </span>
                <span>{text}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Dialog open={pendingPierce !== null} onOpenChange={(open) => !open && setPendingPierce(null)}>
        <DialogContent title={t('nest.partSideTitle')} data-e2e="nest-partside-dialog">
          <p className="text-sm">
            {pendingPierce &&
              t('nest.partSideWarning', {
                count: pendingPierce.count,
                part: pendingPierce.partName,
                mode: pierceLabel(pendingPierce.mode),
              })}
          </p>
          <DialogFooter>
            <Button variant="ghost" data-e2e="nest-partside-cancel" onClick={() => setPendingPierce(null)}>
              {t('nest.cancel')}
            </Button>
            <Button variant="destructive" data-e2e="nest-partside-confirm" onClick={confirmPierce}>
              {t('nest.partSideConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
