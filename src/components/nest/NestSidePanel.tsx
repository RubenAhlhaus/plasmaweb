import { useState, type ChangeEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { importDxf } from '@/features/nest/dxf/importDxf';
import { buildPartDef } from '@/features/nest/geometry/classify';
import { useNestStore } from '@/features/nest/layout/nestStore';
import type { Validation } from '@/features/nest/layout/validate';
import type { PartDef, PierceMode } from '@/features/nest/types';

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
}: NestSidePanelProps) {
  const { t } = useTranslation('plasma');
  const parts = useNestStore((s) => s.parts);
  const instances = useNestStore((s) => s.instances);
  const selectedId = useNestStore((s) => s.selectedId);
  const { addPart, select, setPartPierce, setContourPierce } = useNestStore.getState();
  const [notes, setNotes] = useState<ImportNote[]>([]);
  const [showContours, setShowContours] = useState(false);

  const selected = instances.find((i) => i.id === selectedId) ?? null;
  const selectedPart = selected ? parts.find((p) => p.id === selected.partId) ?? null : null;
  const partName = (instanceId: string) => {
    const inst = instances.find((i) => i.id === instanceId);
    return parts.find((p) => p.id === inst?.partId)?.name ?? instanceId;
  };
  const listed = parts
    .map((part) => ({ part, copies: instances.filter((i) => i.partId === part.id) }))
    .filter((row) => row.copies.length > 0);
  const canArrange = instances.some((i) => !i.locked);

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
  const contourDefault = (part: PartDef, index: number) => part.pierce ?? part.contours[index].defaultPierce;
  const problems = Array.from(
    new Set(
      validation.problems.map((p) =>
        p.instanceId ? t('nest.problem', { part: partName(p.instanceId), message: p.message }) : p.message,
      ),
    ),
  );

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
                  <span className="truncate">{part.name}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {t('nest.copies', { count: copies.length })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {selected && selectedPart ? (
        <Section title={t('nest.pierce')}>
          <Segmented
            value={selectedPart.pierce}
            onChange={(mode) => setPartPierce(selectedPart.id, mode)}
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
                  <span className="text-xs text-muted-foreground">
                    {t('nest.contour', { index: i + 1, role: t(`nest.role.${c.role}`) })}
                  </span>
                  <Segmented
                    small
                    value={selectedPart.contourPierce[i] ?? null}
                    onChange={(mode) => setContourPierce(selectedPart.id, i, mode)}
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
          <ul className="flex flex-col gap-1 text-xs text-destructive" data-e2e="nest-problems">
            {problems.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
