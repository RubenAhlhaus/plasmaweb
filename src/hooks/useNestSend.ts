import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useNestStore } from '@/features/nest/layout/nestStore';
import { NO_MATERIAL, validateLayout, type Material } from '@/features/nest/layout/validate';
import { generateGcode } from '@/features/nest/toolpath/gcode';
import { buildCutPlan, type CutPlan } from '@/features/nest/toolpath/plan';
import { verifyToolpath } from '@/features/nest/toolpath/verify';
import type { Instance, NestSettings, PartDef } from '@/features/nest/types';
import { useNestCommands } from '@/hooks/useNestCommands';
import { usePendingWsCommandResult } from '@/hooks/usePendingWsCommandResult';
import { useAppStore } from '@/store';
import type { PlasmaToolpath } from '@/store/types';

/** The backend's rule for program and layout names (nest_files.check_name). */
const NAME_PATTERN = /^[A-Za-z0-9 _.-]{1,64}$/;

/** Send errors the operator can act on, with what to tell them; anything else shows the backend's text. */
const SEND_ERROR_KEYS: Record<string, string> = {
  machine_not_on: 'nest.sendError.machineNotOn',
  program_running: 'nest.programRunning',
  invalid_name: 'nest.sendError.invalidName',
  payload_too_large: 'nest.sendError.payloadTooLarge',
  no_program_directory: 'nest.sendError.noProgramDirectory',
};
const own = Object.prototype.hasOwnProperty;

/** The store's name for a layout nobody has named; never used as a program name unasked. */
const DEFAULT_LAYOUT_NAME = 'Untitled layout';

export function isValidProgramName(name: string): boolean {
  return NAME_PATTERN.test(name) && !name.startsWith('.') && name === name.trim();
}

/** Everything the generated program depends on. */
type Inputs = {
  parts: PartDef[];
  instances: Instance[];
  settings: NestSettings;
  material: Material;
  name: string;
};

/** The last check of a program against LinuxCNC's interpreter; it passed when `reasons` is empty. */
type Attempt = {
  inputs: Inputs;
  gcode: string | null;
  toolpath: PlasmaToolpath | null;
  reasons: string[];
};

type Purpose = 'preview' | 'send';
type PendingCheck = { inputs: Inputs; gcode: string; plan: CutPlan; purpose: Purpose };
type PendingSend = { name: string; gcode: string; inputs: Inputs };

function sameMaterial(a: Material, b: Material): boolean {
  if (!a || !b) return a === b;
  return a.number === b.number && a.name === b.name && a.kerfWidth === b.kerfWidth;
}

/** Same layout, settings and material: the store replaces these on every edit. */
function sameLayout(a: Inputs, b: Omit<Inputs, 'name'>): boolean {
  return (
    a.parts === b.parts && a.instances === b.instances && a.settings === b.settings && sameMaterial(a.material, b.material)
  );
}

/**
 * Preview and Send to program. Each runs validate -> plan -> G-code -> LinuxCNC's interpreter ->
 * verify; Send only reuses a program whose check passed and still matches the layout, and
 * sends exactly the G-code that was checked.
 */
export function useNestSend(material: Material, { autoCheck }: { autoCheck: boolean }) {
  const { t } = useTranslation('plasma');
  const commands = useNestCommands();
  const setProgramEditor = useAppStore((s) => s.setProgramEditor);
  const parts = useNestStore((s) => s.parts);
  const instances = useNestStore((s) => s.instances);
  const settings = useNestStore((s) => s.settings);
  const storeName = useNestStore((s) => s.name);
  const parameters = useAppStore((s) => s.plasmaParameters);
  // Until the machine's parameters arrive the nesting settings are only defaults; and the program is
  // written in mm with an mm kerf, which an inch machine would read 25.4 times too large.
  const machineBlock = !parameters
    ? t('nest.waitingForSettings')
    : Math.abs(parameters.unitsPerMm - 1) > 1e-9
      ? t('nest.inchMachine')
      : null;
  const machineBlockRef = useRef(machineBlock);
  machineBlockRef.current = machineBlock;
  /** A name typed into the send dialog, used while the layout itself has none. */
  const [enteredName, setEnteredName] = useState('');
  const trimmed = storeName.trim();
  const name = isValidProgramName(trimmed) && trimmed !== DEFAULT_LAYOUT_NAME ? trimmed : enteredName;

  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState<PendingSend | null>(null);

  const checkRef = useRef<string | null>(null);
  const pendingCheck = useRef<PendingCheck | null>(null);
  const sendRef = useRef<string | null>(null);
  const pendingSend = useRef<PendingSend | null>(null);
  const materialRef = useRef(material);
  materialRef.current = material;

  /** The layout as it is right now (not as it was when a reply was awaited). */
  const layoutNow = () => {
    const s = useNestStore.getState();
    return { parts: s.parts, instances: s.instances, settings: s.settings, material: materialRef.current };
  };

  const current: Inputs = { parts, instances, settings, material, name };
  const currentAttempt = attempt && sameLayout(attempt.inputs, current) && attempt.inputs.name === name ? attempt : null;
  const verified = currentAttempt && currentAttempt.reasons.length === 0 && currentAttempt.gcode ? currentAttempt : null;

  /** Sends a checked program, unless the layout moved on since it was generated. */
  const transmit = (pending: PendingSend, replace: boolean) => {
    if (!sameLayout(pending.inputs, layoutNow())) {
      setMessage(t('nest.layoutChanged'));
      return;
    }
    const id = commands.send(pending.name, pending.gcode, replace);
    if (!id) {
      setMessage(t('nest.offline'));
      return;
    }
    pendingSend.current = pending;
    sendRef.current = id;
    setSending(true);
    setMessage(null);
  };

  const check = (purpose: Purpose, programName: string) => {
    if (machineBlockRef.current) return;
    const layout = layoutNow();
    const inputs: Inputs = { ...layout, name: programName };
    const fail = (reasons: string[], gcode: string | null = null) =>
      setAttempt({ inputs, gcode, toolpath: null, reasons });
    const mat = layout.material;
    if (!mat || !(mat.kerfWidth > 0)) return fail([NO_MATERIAL]);
    if (!validateLayout(layout.parts, layout.instances, layout.settings, mat).ok) return fail([t('nest.layoutInvalid')]);
    const plan = buildCutPlan(layout.parts, layout.instances, layout.settings, mat.kerfWidth);
    if (plan.problems.length) return fail(plan.problems.map((p) => p.message));
    let gcode: string;
    try {
      gcode = generateGcode(plan, layout.settings, mat, programName);
    } catch (err) {
      return fail([err instanceof Error ? err.message : String(err)]);
    }
    const id = commands.toolpathFromGcode(gcode);
    if (!id) {
      setMessage(t('nest.offline'));
      return;
    }
    pendingCheck.current = { inputs, gcode, plan, purpose };
    checkRef.current = id;
    setChecking(true);
    setMessage(null);
  };

  usePendingWsCommandResult(checkRef, {
    onResult: (result) => {
      checkRef.current = null;
      const pending = pendingCheck.current;
      pendingCheck.current = null;
      setChecking(false);
      if (!pending) return;
      const { inputs, gcode, plan } = pending;
      if (!result.ok) {
        const reason = result.error?.message ?? result.error?.code ?? '';
        setAttempt({ inputs, gcode, toolpath: null, reasons: [t('nest.interpreterError', { message: reason })] });
        return;
      }
      const toolpath = result.result as unknown as PlasmaToolpath;
      const verdict = verifyToolpath(plan, inputs.settings, toolpath);
      setAttempt({ inputs, gcode, toolpath, reasons: verdict.ok ? [] : verdict.reasons });
      if (verdict.ok && pending.purpose === 'send') transmit({ name: inputs.name, gcode, inputs }, false);
    },
  });

  usePendingWsCommandResult(sendRef, {
    onResult: (result) => {
      sendRef.current = null;
      const pending = pendingSend.current;
      pendingSend.current = null;
      setSending(false);
      if (!pending) return;
      if (result.ok) {
        const path = String(result.result?.path ?? '');
        // A new program: nothing of the previous one's run-from-line may carry over to Cycle Start.
        setProgramEditor({
          content: pending.gcode,
          filePath: path || null,
          pendingAutoRunStartLine: 0,
          currentLineIndex: null,
          runFromLineInput: '',
          openError: null,
          writeError: null,
        });
        setOverwrite(null);
        setMessage(t('nest.sent', { path }));
      } else if (result.error?.code === 'file_exists') {
        setOverwrite(pending);
      } else {
        setOverwrite(null);
        const code = result.error?.code ?? '';
        const known = own.call(SEND_ERROR_KEYS, code) ? SEND_ERROR_KEYS[code] : null;
        setMessage(known ? t(known) : result.error?.message ?? (code || null));
      }
    },
  });

  /** Sends the checked program when it is still current; otherwise checks first, then sends. */
  const sendAs = (programName: string) => {
    if (verified && verified.inputs.name === programName && verified.gcode) {
      transmit({ name: programName, gcode: verified.gcode, inputs: verified.inputs }, false);
    } else {
      check('send', programName);
    }
  };

  const busy = checking || sending;

  const send = () => {
    if (busy || machineBlock) return;
    if (!isValidProgramName(name)) {
      setNameDraft(name);
      return;
    }
    sendAs(name);
  };

  const confirmName = () => {
    const draft = (nameDraft ?? '').trim();
    if (!isValidProgramName(draft) || busy || machineBlock) return;
    setNameDraft(null);
    setEnteredName(draft);
    sendAs(draft);
  };

  const checkLatest = useRef(check);
  checkLatest.current = check;

  // In Preview, keep the shown program in step with the layout. A failed check stays shown
  // (no retry loop) until the layout changes or the operator asks to check again.
  const stale = !currentAttempt;
  useEffect(() => {
    if (autoCheck && stale && !busy && !machineBlock) checkLatest.current('preview', name);
  }, [autoCheck, stale, busy, machineBlock, parts, instances, settings, material, name]);

  return {
    /** The interpreted toolpath of the current layout's program, when it has been checked. */
    toolpath: currentAttempt?.toolpath ?? null,
    /** Why the current layout's program can't be sent; empty when it passed or wasn't checked yet. */
    reasons: machineBlock ? [machineBlock] : currentAttempt?.reasons ?? [],
    checking,
    sending,
    /** True when the current layout's program passed the check and can be sent as is. */
    verified: !machineBlock && !!verified,
    /** True when the current layout's program was checked and failed. */
    blocked: !!machineBlock || (!!currentAttempt && currentAttempt.reasons.length > 0),
    message,
    send,
    recheck: () => {
      if (!busy) check('preview', name);
    },
    nameDraft,
    setNameDraft,
    confirmName,
    overwrite: overwrite ? overwrite.name : null,
    confirmOverwrite: () => {
      if (!overwrite || busy || machineBlock) return;
      setOverwrite(null);
      transmit(overwrite, true);
    },
    cancelOverwrite: () => setOverwrite(null),
  };
}
