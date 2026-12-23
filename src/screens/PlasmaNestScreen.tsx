import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NestPartToolbar } from '@/components/nest/NestPartToolbar';
import { NestPreview } from '@/components/nest/NestPreview';
import { NestSendDialogs } from '@/components/nest/NestSendDialogs';
import { NestSheetCanvas } from '@/components/nest/NestSheetCanvas';
import { NestSidePanel } from '@/components/nest/NestSidePanel';
import { problemsByInstance } from '@/components/nest/sheetDrawing';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { parseLayout, serializeLayout } from '@/features/nest/layout/layoutFile';
import { useNestStore } from '@/features/nest/layout/nestStore';
import { travelFromStatus, type MachineTravel } from '@/features/nest/layout/travel';
import { validateLayout, type Material } from '@/features/nest/layout/validate';
import { startNest, type NestRun } from '@/features/nest/nesting/runNest';
import type { NestItem } from '@/features/nest/nesting/place';
import { isFixed } from '@/features/nest/types';
import type { SearchProgress } from '@/features/nest/nesting/search';
import { useNestCommands, useNestSettings } from '@/hooks/useNestCommands';
import { useNestSend } from '@/hooks/useNestSend';
import { usePendingWsCommandResult } from '@/hooks/usePendingWsCommandResult';
import { useAppStore } from '@/store';

/** How often the elapsed readout ticks while auto-arrange runs, ms. */
const ARRANGE_TICK_MS = 250;

type SavedLayout = { name: string; modified: number };

/** The material on the setpoints now, in the shape `validateLayout` takes. */
function useCurrentMaterial(): Material {
  const plasmaMaterials = useAppStore((s) => s.plasmaMaterials);
  return useMemo(() => {
    const current = plasmaMaterials?.materials.find((m) => m.number === plasmaMaterials.selected);
    return current ? { number: current.number, name: current.name, kerfWidth: current.kerfWidth } : null;
  }, [plasmaMaterials]);
}

/**
 * The machine's X/Y soft limits and active work offset, for refusing cuts the torch can't reach. Read as
 * numbers so the status stream's new arrays don't re-run validation; null until LinuxCNC has reported them.
 */
function useMachineTravel(): MachineTravel | null {
  const minX = useAppStore((s) => s.linuxCncStatus.axes?.[0]?.min_position_limit);
  const maxX = useAppStore((s) => s.linuxCncStatus.axes?.[0]?.max_position_limit);
  const minY = useAppStore((s) => s.linuxCncStatus.axes?.[1]?.min_position_limit);
  const maxY = useAppStore((s) => s.linuxCncStatus.axes?.[1]?.max_position_limit);
  const offsetX = useAppStore((s) => s.linuxCncStatus.motion?.g5x_offset?.[0]);
  const offsetY = useAppStore((s) => s.linuxCncStatus.motion?.g5x_offset?.[1]);
  const units = useAppStore((s) => s.iniRuntimeConfig?.linear_units);
  return useMemo(
    () =>
      travelFromStatus(
        [
          { min_position_limit: minX, max_position_limit: maxX },
          { min_position_limit: minY, max_position_limit: maxY },
        ],
        [offsetX, offsetY],
        units,
      ),
    [minX, maxX, minY, maxY, offsetX, offsetY, units],
  );
}

/** Auto-arrange: one worker search at a time, applying each improvement as it arrives. */
function useAutoArrange(material: Material) {
  const tokenRef = useRef<object | null>(null);
  const runRef = useRef<NestRun | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [unplaced, setUnplaced] = useState<number | null>(null);

  const start = useCallback(() => {
    if (runRef.current) return;
    const { parts, instances, settings, applyArrangement } = useNestStore.getState();
    const items: NestItem[] = instances.flatMap((inst) => {
      const part = parts.find((p) => p.id === inst.partId);
      return part ? [{ id: inst.id, part, locked: isFixed(inst), x: inst.x, y: inst.y, rot: inst.rot }] : [];
    });
    if (!items.some((it) => !it.locked)) return;
    // Room for lead-ins between parts, so the cut plan doesn't refuse the arrangement.
    const kerf = material?.kerfWidth ?? 0;
    const partGap = kerf > 0 ? Math.max(settings.partGap, 2.5 * kerf + 1) : settings.partGap;

    const token = {};
    tokenRef.current = token;
    const apply = (p: SearchProgress) => {
      if (tokenRef.current !== token) return;
      // Stopped before any report: nothing to apply.
      if (p.best.placements.length === 0 && !Number.isFinite(p.best.score)) return;
      applyArrangement(p.best.placements);
    };
    const run = startNest(items, { ...settings, partGap }, apply);
    runRef.current = run;
    setUnplaced(null);
    setStartedAt(Date.now());
    setNow(Date.now());
    void run.done.then((final) => {
      if (tokenRef.current !== token) return;
      apply(final);
      tokenRef.current = null;
      runRef.current = null;
      setUnplaced(final.best.unplaced.length);
      setStartedAt(null);
    });
  }, [material]);

  const stop = useCallback(() => runRef.current?.stop(), []);

  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), ARRANGE_TICK_MS);
    return () => clearInterval(timer);
  }, [startedAt]);

  // Leaving the screen ends the search; its result is dropped.
  useEffect(
    () => () => {
      tokenRef.current = null;
      runRef.current?.stop();
      runRef.current = null;
    },
    [],
  );

  return {
    running: startedAt !== null,
    elapsedS: startedAt === null ? 0 : Math.max(0, now - startedAt) / 1000,
    unplaced,
    start,
    stop,
  };
}

/** Save (with an overwrite prompt on `file_exists`) and open through the backend's nest commands. */
function useLayoutFiles() {
  const { t } = useTranslation('plasma');
  const commands = useNestCommands();
  const settings = useNestSettings();
  const load = useNestStore((s) => s.load);
  const [message, setMessage] = useState<string | null>(null);
  const [saveName, setSaveName] = useState<string | null>(null);
  const [overwriteName, setOverwriteName] = useState<string | null>(null);
  const [layouts, setLayouts] = useState<SavedLayout[] | null>(null);
  const [openShown, setOpenShown] = useState(false);
  const [discardShown, setDiscardShown] = useState(false);
  const saveRef = useRef<string | null>(null);
  /** What was written by the save in flight: its name and the layout as it was then. */
  const savingRef = useRef<{ name: string; parts: unknown; instances: unknown }>({ name: '', parts: null, instances: null });
  const listRef = useRef<string | null>(null);
  const readRef = useRef<string | null>(null);
  const openingNameRef = useRef('');

  const save = (name: string, overwrite: boolean) => {
    const state = useNestStore.getState();
    // The file carries the name it is saved under, not the name the layout had before.
    const content = serializeLayout({ ...state, name }, settings);
    const id = commands.saveLayout(name, content, overwrite);
    if (!id) {
      setMessage(t('nest.offline'));
      return;
    }
    savingRef.current = { name, parts: state.parts, instances: state.instances };
    saveRef.current = id;
  };

  usePendingWsCommandResult(saveRef, {
    onResult: (result) => {
      saveRef.current = null;
      const { name, parts, instances } = savingRef.current;
      if (result.ok) {
        // Edits made while the save was in flight are not in the file: the layout stays unsaved.
        const now = useNestStore.getState();
        useNestStore.setState({ name, dirty: now.parts !== parts || now.instances !== instances });
        setSaveName(null);
        setOverwriteName(null);
        setMessage(t('nest.saved', { name }));
      } else if (result.error?.code === 'file_exists') {
        setOverwriteName(name);
      } else {
        setMessage(result.error?.message ?? result.error?.code ?? null);
      }
    },
  });

  const showOpen = () => {
    const id = commands.listLayouts();
    if (!id) {
      setMessage(t('nest.offline'));
      return;
    }
    listRef.current = id;
    setLayouts(null);
    setOpenShown(true);
  };

  /** Open replaces the layout on screen: unsaved changes are only dropped once the operator agrees. */
  const requestOpen = () => {
    if (useNestStore.getState().dirty) setDiscardShown(true);
    else showOpen();
  };
  const confirmDiscard = () => {
    setDiscardShown(false);
    showOpen();
  };

  usePendingWsCommandResult(listRef, {
    onResult: (result) => {
      listRef.current = null;
      if (!result.ok) {
        setOpenShown(false);
        setMessage(result.error?.message ?? null);
        return;
      }
      setLayouts(((result.result?.layouts as SavedLayout[] | undefined) ?? []).slice());
    },
  });

  const open = (name: string) => {
    const id = commands.readLayout(name);
    if (!id) {
      setMessage(t('nest.offline'));
      return;
    }
    openingNameRef.current = name;
    readRef.current = id;
  };

  usePendingWsCommandResult(readRef, {
    onResult: (result) => {
      readRef.current = null;
      setOpenShown(false);
      if (!result.ok) {
        setMessage(result.error?.message ?? null);
        return;
      }
      const parsed = parseLayout(String(result.result?.content ?? ''));
      if (!parsed.ok) {
        setMessage(parsed.error);
        return;
      }
      // Named after the file it came from: Save and Send then use the name the operator picked.
      const name = openingNameRef.current || parsed.file.name;
      load({ ...parsed.file, name });
      setMessage(t('nest.opened', { name }));
    },
  });

  return {
    message,
    saveName,
    setSaveName,
    overwriteName,
    setOverwriteName,
    save,
    layouts,
    openShown,
    setOpenShown,
    requestOpen,
    discardShown,
    setDiscardShown,
    confirmDiscard,
    open,
  };
}

const modeClass = (active: boolean) =>
  `rounded-md px-4 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors ${
    active ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-card'
  }`;

/**
 * The NEST tab: the sheet (Layout) or the interpreter-checked program playback (Preview) on the
 * left, controls on the right.
 */
export function PlasmaNestScreen() {
  const { t } = useTranslation('plasma');
  const nestSettings = useNestSettings();
  const setSettings = useNestStore((s) => s.setSettings);
  const parts = useNestStore((s) => s.parts);
  const instances = useNestStore((s) => s.instances);
  const selectedId = useNestStore((s) => s.selectedId);
  // Pierce-pick mode belongs to one selection; a new selection or auto-arrange ends it.
  const [pierceEdit, setPierceEdit] = useState(false);
  const settings = useNestStore((s) => s.settings);
  const material = useCurrentMaterial();
  const travel = useMachineTravel();
  const arrange = useAutoArrange(material);
  const files = useLayoutFiles();
  const [mode, setMode] = useState<'layout' | 'preview'>('layout');
  const previewing = mode === 'preview';
  const sender = useNestSend(material, { autoCheck: previewing && !arrange.running });

  useEffect(() => {
    setSettings(nestSettings);
  }, [nestSettings, setSettings]);

  useEffect(() => setPierceEdit(false), [selectedId, arrange.running, previewing]);

  const validation = useMemo(
    () => validateLayout(parts, instances, settings, material, travel),
    [parts, instances, settings, material, travel],
  );
  const problems = useMemo(() => problemsByInstance(validation.problems, validation.warnings), [validation]);

  return (
    <div className="grid h-full min-h-0 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]" data-e2e="plasma-nest">
      <div className="flex min-h-[24rem] flex-col rounded-lg border border-border/30 bg-background">
        <div className="flex gap-1 self-start p-2" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={!previewing}
            data-e2e="nest-mode-layout"
            className={modeClass(!previewing)}
            onClick={() => setMode('layout')}
          >
            {t('nest.modeLayout')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={previewing}
            data-e2e="nest-mode-preview"
            className={modeClass(previewing)}
            disabled={arrange.running}
            onClick={() => setMode('preview')}
          >
            {t('nest.modePreview')}
          </button>
        </div>
        <div className="min-h-0 flex-1">
          {previewing ? (
            <NestPreview
              toolpath={sender.toolpath}
              verifying={sender.checking}
              verified={sender.verified}
              reasons={sender.reasons}
              onRetry={sender.recheck}
            />
          ) : (
            <NestSheetCanvas
              problems={problems}
              editable={!arrange.running}
              toolbar={pierceEdit ? undefined : <NestPartToolbar disabled={arrange.running} />}
              pierceEdit={pierceEdit}
              cuts={validation.cuts}
              travel={travel}
            />
          )}
        </div>
      </div>

      <NestSidePanel
        validation={validation}
        arrange={{
          running: arrange.running,
          elapsedS: arrange.elapsedS,
          limitS: settings.timeLimitS,
          unplaced: arrange.unplaced,
        }}
        onArrange={arrange.start}
        onStopArrange={arrange.stop}
        onSave={() => files.setSaveName(useNestStore.getState().name)}
        onOpen={files.requestOpen}
        fileMessage={files.message}
        onSend={sender.send}
        sendBlocked={sender.blocked}
        sendBusy={sender.checking || sender.sending}
        sendMessage={sender.message}
        sendReasons={previewing ? [] : sender.reasons}
        pierceEdit={pierceEdit}
        onPierceEdit={setPierceEdit}
      />

      <NestSendDialogs
        nameDraft={sender.nameDraft}
        onNameChange={sender.setNameDraft}
        onConfirmName={sender.confirmName}
        overwriteName={sender.overwrite}
        onConfirmOverwrite={sender.confirmOverwrite}
        onCancelOverwrite={sender.cancelOverwrite}
      />

      <Dialog open={files.saveName !== null} onOpenChange={(open) => !open && files.setSaveName(null)}>
        <DialogContent title={t('nest.saveTitle')} data-e2e="nest-save-dialog">
          <label className="flex flex-col gap-1 text-sm text-muted-foreground">
            {t('nest.layoutName')}
            <input
              className="rounded-md border border-input bg-background/80 px-3 py-2 text-base text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              value={files.saveName ?? ''}
              maxLength={64}
              data-e2e="nest-save-name"
              onChange={(e) => files.setSaveName(e.target.value)}
            />
          </label>
          <DialogFooter>
            <Button variant="ghost" onClick={() => files.setSaveName(null)}>
              {t('nest.cancel')}
            </Button>
            <Button
              data-e2e="nest-save-confirm"
              disabled={!files.saveName?.trim()}
              onClick={() => files.save((files.saveName ?? '').trim(), false)}
            >
              {t('nest.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={files.overwriteName !== null} onOpenChange={(open) => !open && files.setOverwriteName(null)}>
        <DialogContent title={t('nest.overwriteTitle')} overlayClassName="z-[60]" data-e2e="nest-overwrite-dialog">
          <p className="text-sm">{t('nest.overwrite', { name: files.overwriteName ?? '' })}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => files.setOverwriteName(null)}>
              {t('nest.cancel')}
            </Button>
            <Button
              variant="destructive"
              data-e2e="nest-overwrite-confirm"
              onClick={() => files.overwriteName && files.save(files.overwriteName, true)}
            >
              {t('nest.overwriteConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={files.discardShown} onOpenChange={files.setDiscardShown}>
        <DialogContent title={t('nest.discardTitle')} data-e2e="nest-discard-dialog">
          <p className="text-sm">{t('nest.discard')}</p>
          <DialogFooter>
            <Button variant="ghost" data-e2e="nest-discard-cancel" onClick={() => files.setDiscardShown(false)}>
              {t('nest.cancel')}
            </Button>
            <Button variant="destructive" data-e2e="nest-discard-confirm" onClick={files.confirmDiscard}>
              {t('nest.discardConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={files.openShown} onOpenChange={files.setOpenShown}>
        <DialogContent title={t('nest.openTitle')} data-e2e="nest-open-dialog">
          {files.layouts === null ? (
            <p className="text-sm text-muted-foreground">{t('nest.loadingLayouts')}</p>
          ) : files.layouts.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('nest.noLayouts')}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {files.layouts.map((layout) => (
                <li key={layout.name}>
                  <button
                    type="button"
                    data-e2e={`nest-layout-${layout.name}`}
                    onClick={() => files.open(layout.name)}
                    className="flex w-full items-center justify-between rounded-md border border-border/20 px-3 py-2 text-left text-sm hover:border-border/60"
                  >
                    <span className="truncate">{layout.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {new Date(layout.modified * 1000).toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => files.setOpenShown(false)}>
              {t('nest.cancel')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
