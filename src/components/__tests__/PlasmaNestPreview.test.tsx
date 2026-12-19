import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { NestPreview } from '@/components/nest/NestPreview';
import plateDxf from '@/features/nest/__fixtures__/plate.dxf?raw';
import { useNestStore } from '@/features/nest/layout/nestStore';
import { buildCutPlan } from '@/features/nest/toolpath/plan';
import { PlasmaNestScreen } from '@/screens/PlasmaNestScreen';
import { useAppStore } from '@/store';
import type { PlasmaMaterial, PlasmaToolpath } from '@/store/types';

// jsdom has no 2D canvas; expose the torch position the preview hands the canvas instead.
vi.mock('@/components/plasma/ToolpathCanvas', () => ({
  ToolpathCanvas: ({
    torch,
    markers,
  }: {
    torch?: { x: number; y: number } | null;
    markers?: { x: number; y: number; label: string; reached: boolean }[];
  }) => (
    <div
      data-e2e="toolpath-canvas"
      data-torch={torch ? `${torch.x.toFixed(3)},${torch.y.toFixed(3)}` : ''}
      data-markers={(markers ?? []).map((m) => `${m.label}@${m.x},${m.y}:${m.reached ? 'reached' : 'ahead'}`).join(' ')}
    />
  ),
}));

function e2e(name: string): HTMLElement {
  const element = document.querySelector(`[data-e2e="${name}"]`);
  if (!element) throw new Error(`no element with data-e2e="${name}"`);
  return element as HTMLElement;
}

const KERF = 1.5;
const METRIC_PARAMETERS = { values: {}, defaults: {}, enables: {}, unitsPerMm: 1, path: '' };

function material(overrides: Partial<PlasmaMaterial> = {}): PlasmaMaterial {
  return {
    number: 7,
    name: 'Mild 3mm',
    temporary: false,
    kerfWidth: KERF,
    pierceHeight: 3,
    pierceDelay: 0.5,
    puddleJumpHeight: 0,
    puddleJumpDelay: 0,
    cutHeight: 1.5,
    cutSpeed: 2000,
    cutAmps: 45,
    cutVolts: 120,
    pauseAtEnd: 0,
    gasPressure: 0,
    cutMode: 1,
    thickness: 3,
    ...overrides,
  };
}

type Envelope = { commandId: string; action: string; params: Record<string, unknown> };

function mockSocket() {
  const sent: Envelope[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    send: (text: string) => sent.push(JSON.parse(text) as Envelope),
  };
  useAppStore.setState({ backendWebSocket: socket as unknown as WebSocket });
  return sent;
}

function respond(commandId: string, ok: boolean, payload: { result?: Record<string, unknown>; error?: { code: string; message: string } }) {
  act(() => {
    useAppStore.getState().setLastWsCommandResult({ commandId, ok, ...payload });
  });
}

/** What LinuxCNC's interpreter would report for the current layout's plan (bottom-left origin). */
function interpretedToolpath({ dropLastCut = false } = {}): PlasmaToolpath {
  const { parts, instances, settings } = useNestStore.getState();
  const plan = buildCutPlan(parts, instances, settings, KERF);
  const cuts = dropLastCut ? plan.cuts.slice(0, -1) : plan.cuts;
  const segments: PlasmaToolpath['segments'] = [];
  const pierces: NonNullable<PlasmaToolpath['pierces']> = [];
  let last = [0, 0, 0];
  let line = 1;
  for (const cut of cuts) {
    const pierce = [cut.pierce.x, cut.pierce.y, 0];
    segments.push({ kind: 'rapid', line: line++, torch: false, pts: [last, pierce] });
    pierces.push({ line: line++, at: pierce });
    let prev = pierce;
    for (const p of cut.path) {
      const next = [p.x, p.y, 0];
      segments.push({ kind: 'feed', line: line++, torch: true, pts: [prev, next] });
      prev = next;
    }
    last = prev;
  }
  return { path: '', segments, extents: null, pierces, points: 0, truncated: false, units: 'mm' };
}

async function importPlate() {
  await userEvent.upload(e2e('nest-import'), new File([plateDxf], 'plate.dxf', { type: 'application/dxf' }));
  await waitFor(() => expect(useNestStore.getState().instances).toHaveLength(1));
}

function lastSent(sent: Envelope[], action: string): Envelope {
  const found = sent.filter((e) => e.action === action);
  if (!found.length) throw new Error(`no ${action} command sent`);
  return found[found.length - 1];
}

describe('NEST preview and send', () => {
  beforeEach(() => {
    useAppStore.getState().resetPlasma();
    useAppStore.setState({ backendWebSocket: null, commandResultHistory: [], lastWsCommandResult: null });
    useAppStore.getState().resetProgramEditor();
    useAppStore.getState().setPlasmaMaterials({ materials: [material()], selected: 7, default: 7, path: '' });
    useAppStore.getState().setPlasmaParameters(METRIC_PARAMETERS);
    useNestStore.getState().reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preview shows verification failure and keeps send disabled', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    expect(e2e('nest-send')).toBeEnabled();

    await userEvent.click(e2e('nest-mode-preview'));
    const check = lastSent(sent, 'toolpath');
    expect(String(check.params.gcode)).toContain('M3 $0 S1');

    respond(check.commandId, true, { result: interpretedToolpath({ dropLastCut: true }) as unknown as Record<string, unknown> });

    await waitFor(() => expect(e2e('nest-verify-reasons')).toHaveTextContent('program has 0 cuts, layout has 1'));
    expect(e2e('nest-send')).toBeDisabled();
    expect(document.querySelector('[data-e2e="nest-verify-ok"]')).toBeNull();
    expect(sent.some((e) => e.action === 'nest_send')).toBe(false);
  });

  it('preview says so when the program passed the check', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();

    await userEvent.click(e2e('nest-mode-preview'));
    expect(e2e('nest-verifying')).toBeInTheDocument();
    expect(document.querySelector('[data-e2e="nest-verify-ok"]')).toBeNull();
    respond(lastSent(sent, 'toolpath').commandId, true, {
      result: interpretedToolpath() as unknown as Record<string, unknown>,
    });

    await waitFor(() =>
      expect(e2e('nest-verify-ok')).toHaveTextContent('Checked with LinuxCNC: the program matches the layout.'),
    );
    expect(document.querySelector('[data-e2e="nest-verify-reasons"]')).toBeNull();
    expect(e2e('nest-send')).toBeEnabled();
  });

  it.each([
    ['machine_not_on', 'Machine must be ON (task state ON) for this command.', 'Turn the machine on, then send again.'],
    ['program_running', 'A program is running.', 'A program is running; wait for it to finish before sending a new one.'],
    ['invalid_name', 'bad name', 'The program name is not allowed.'],
    ['payload_too_large', 'too big', 'The program is too large to send.'],
    ['no_program_directory', 'no dir', 'The machine has no writable programs folder'],
    ['write_failed', 'Permission denied: /nc_files/job1.ngc', 'Permission denied: /nc_files/job1.ngc'],
  ])('send error %s is explained in the panel', async (code, backendMessage, shown) => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    act(() => useNestStore.setState({ name: 'job1' }));

    await userEvent.click(e2e('nest-send'));
    respond(lastSent(sent, 'toolpath').commandId, true, {
      result: interpretedToolpath() as unknown as Record<string, unknown>,
    });
    await waitFor(() => expect(sent.some((e) => e.action === 'nest_send')).toBe(true));
    respond(lastSent(sent, 'nest_send').commandId, false, { error: { code, message: backendMessage } });

    await waitFor(() => expect(e2e('nest-send-message')).toHaveTextContent(shown));
    expect(useAppStore.getState().programEditor.filePath).toBeNull();
    expect(e2e('nest-send')).toBeEnabled();
  });

  it('play advances the slider and moves the torch dot', async () => {
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const frame = (ts: number) =>
      act(() => {
        const due = frames;
        frames = [];
        due.forEach((cb) => cb(ts));
      });

    useAppStore.setState({
      iniRuntimeConfig: { ...useAppStore.getState().iniRuntimeConfig, max_linear_velocity: 100 },
      plasmaParameters: { values: {}, defaults: {}, enables: {}, unitsPerMm: 1, path: '' },
      plasmaPins: { plasmac: { 'cut-feed-rate': 600 }, qtplasmac: {} },
    });
    // 100 mm rapid at 100 mm/s (1 s), pierce delay 0.5 s + probe 3 s, then 100 mm at 600 mm/min (10 s).
    const toolpath: PlasmaToolpath = {
      path: '',
      segments: [
        { kind: 'rapid', line: 1, torch: false, pts: [[0, 0, 0], [100, 0, 0]] },
        { kind: 'feed', line: 3, torch: true, pts: [[100, 0, 0], [100, 100, 0]] },
      ],
      extents: { min: [0, 0, 0], max: [100, 100, 0] },
      pierces: [{ line: 2, at: [100, 0, 0] }],
      points: 3,
      truncated: false,
      units: 'mm',
    };
    render(<NestPreview toolpath={toolpath} verifying={false} reasons={[]} onRetry={() => undefined} />);

    const slider = e2e('nest-time') as HTMLInputElement;
    expect(Number(slider.max)).toBeCloseTo(14.5, 6);
    expect(e2e('nest-time-readout')).toHaveTextContent('00:00 / 00:14');
    expect(e2e('toolpath-canvas').dataset.torch).toBe('0.000,0.000');

    await userEvent.click(e2e('nest-play'));
    frame(1000);
    frame(1500);
    expect(Number(slider.value)).toBeCloseTo(0.5, 6);
    expect(e2e('toolpath-canvas').dataset.torch).toBe('50.000,0.000');

    frame(60000);
    expect(Number(slider.value)).toBeCloseTo(14.5, 6);
    expect(e2e('toolpath-canvas').dataset.torch).toBe('100.000,100.000');
    expect(e2e('nest-time-readout')).toHaveTextContent('00:14 / 00:14');
    expect(e2e('nest-play')).toHaveAttribute('aria-pressed', 'false');
    expect(frames).toHaveLength(0);
  });

  it('pierce markers are numbered in cut order and fill in as playback reaches them', async () => {
    let frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    const frame = (ts: number) =>
      act(() => {
        const due = frames;
        frames = [];
        due.forEach((cb) => cb(ts));
      });
    useAppStore.setState({
      iniRuntimeConfig: { ...useAppStore.getState().iniRuntimeConfig, max_linear_velocity: 100 },
      plasmaParameters: { values: {}, defaults: {}, enables: {}, unitsPerMm: 1, path: '' },
      plasmaPins: { plasmac: { 'cut-feed-rate': 600 }, qtplasmac: {} },
    });
    // Pierce 1 at 1 s (after a 100 mm rapid); its cut ends at 1 + 3.5 + 1 = 5.5 s;
    // the 100 mm rapid to pierce 2 takes 1 s, so pierce 2 fires at 6.5 s.
    const toolpath: PlasmaToolpath = {
      path: '',
      segments: [
        { kind: 'rapid', line: 1, torch: false, pts: [[0, 0, 0], [100, 0, 0]] },
        { kind: 'feed', line: 3, torch: true, pts: [[100, 0, 0], [110, 0, 0]] },
        { kind: 'rapid', line: 5, torch: false, pts: [[110, 0, 0], [210, 0, 0]] },
        { kind: 'feed', line: 7, torch: true, pts: [[210, 0, 0], [220, 0, 0]] },
      ],
      extents: { min: [0, 0, 0], max: [220, 0, 0] },
      pierces: [
        { line: 2, at: [100, 0, 0] },
        { line: 6, at: [210, 0, 0] },
      ],
      points: 6,
      truncated: false,
      units: 'mm',
    };
    render(<NestPreview toolpath={toolpath} verifying={false} reasons={[]} onRetry={() => undefined} />);
    const markers = () => e2e('toolpath-canvas').dataset.markers;
    expect(markers()).toBe('1@100,0:ahead 2@210,0:ahead');

    await userEvent.click(e2e('nest-play'));
    frame(0);
    frame(1200);
    expect(markers()).toBe('1@100,0:reached 2@210,0:ahead');
    frame(6000);
    expect(markers()).toBe('1@100,0:reached 2@210,0:ahead');
    frame(6600);
    expect(markers()).toBe('1@100,0:reached 2@210,0:reached');
  });

  it('send with file_exists asks before overwriting', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    act(() => useNestStore.setState({ name: 'job1' }));

    await userEvent.click(e2e('nest-send'));
    const check = lastSent(sent, 'toolpath');
    respond(check.commandId, true, { result: interpretedToolpath() as unknown as Record<string, unknown> });

    await waitFor(() => expect(sent.filter((e) => e.action === 'nest_send')).toHaveLength(1));
    const first = lastSent(sent, 'nest_send');
    expect(first.params).toEqual({ name: 'job1', gcode: check.params.gcode, overwrite: false });

    respond(first.commandId, false, { error: { code: 'file_exists', message: 'job1.ngc already exists.' } });
    const dialog = await waitFor(() => e2e('nest-send-overwrite-dialog'));
    expect(dialog).toHaveTextContent('job1.ngc already exists in the programs folder. Sending replaces it.');
    expect(sent.filter((e) => e.action === 'nest_send')).toHaveLength(1);

    await userEvent.click(e2e('nest-send-overwrite-confirm'));
    const second = lastSent(sent, 'nest_send');
    expect(second.params).toEqual({ name: 'job1', gcode: check.params.gcode, overwrite: true });
  });

  it('successful send loads the program into the editor store', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    act(() => useNestStore.setState({ name: '' }));

    await userEvent.click(e2e('nest-send'));
    // No layout name yet: the operator has to give one.
    const nameInput = await waitFor(() => e2e('nest-send-name') as HTMLInputElement);
    expect(sent.some((e) => e.action === 'toolpath')).toBe(false);
    await userEvent.type(nameInput, '.bad');
    expect(e2e('nest-send-name-confirm')).toBeDisabled();
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'plate job');
    await userEvent.click(e2e('nest-send-name-confirm'));

    const check = lastSent(sent, 'toolpath');
    expect(String(check.params.gcode)).toContain('(plasmaweb nest: plate job)');
    respond(check.commandId, true, { result: interpretedToolpath() as unknown as Record<string, unknown> });

    await waitFor(() => expect(sent.some((e) => e.action === 'nest_send')).toBe(true));
    const send = lastSent(sent, 'nest_send');
    expect(send.params).toEqual({ name: 'plate job', gcode: check.params.gcode, overwrite: false });

    // A run-from-line left over from the previous program must not carry over to this one.
    act(() => useAppStore.getState().setProgramEditor({ pendingAutoRunStartLine: 42, currentLineIndex: 41, runFromLineInput: '42' }));
    respond(send.commandId, true, { result: { path: '/home/cnc/linuxcnc/nc_files/plate job.ngc', loaded: true } });
    await waitFor(() =>
      expect(useAppStore.getState().programEditor.filePath).toBe('/home/cnc/linuxcnc/nc_files/plate job.ngc'),
    );
    expect(useAppStore.getState().programEditor.content).toBe(check.params.gcode);
    expect(useAppStore.getState().programEditor).toMatchObject({
      pendingAutoRunStartLine: 0,
      currentLineIndex: null,
      runFromLineInput: '',
      openError: null,
      writeError: null,
    });
    expect(screen.getByText(/plate job\.ngc/)).toBeInTheDocument();
  });

  it('a layout still called Untitled layout asks for a program name before sending', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    expect(useNestStore.getState().name).toBe('Untitled layout');

    await userEvent.click(e2e('nest-send'));
    const nameInput = await waitFor(() => e2e('nest-send-name') as HTMLInputElement);
    expect(nameInput.value).toBe('');
    expect(sent.some((e) => e.action === 'toolpath' || e.action === 'nest_send')).toBe(false);

    await userEvent.type(nameInput, 'bracket');
    await userEvent.click(e2e('nest-send-name-confirm'));
    const check = lastSent(sent, 'toolpath');
    respond(check.commandId, true, { result: interpretedToolpath() as unknown as Record<string, unknown> });
    await waitFor(() => expect(sent.some((e) => e.action === 'nest_send')).toBe(true));
    expect(lastSent(sent, 'nest_send').params).toMatchObject({ name: 'bracket', overwrite: false });
  });
  it('check and send wait for the machine settings', async () => {
    useAppStore.setState({ plasmaParameters: null });
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    expect(e2e('nest-send')).toBeDisabled();
    expect(e2e('nest-send-reasons')).toHaveTextContent('Waiting for the machine settings');

    await userEvent.click(e2e('nest-mode-preview'));
    expect(e2e('nest-verify-reasons')).toHaveTextContent('Waiting for the machine settings');
    expect(sent.some((e) => e.action === 'toolpath')).toBe(false);

    act(() => useAppStore.getState().setPlasmaParameters(METRIC_PARAMETERS));
    await waitFor(() => expect(lastSent(sent, 'toolpath')).toBeTruthy());
  });

  it('an inch machine is refused', async () => {
    useAppStore.getState().setPlasmaParameters({ ...METRIC_PARAMETERS, unitsPerMm: 0.03937 });
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importPlate();
    expect(e2e('nest-send')).toBeDisabled();
    expect(e2e('nest-send-reasons')).toHaveTextContent('metric');

    await userEvent.click(e2e('nest-mode-preview'));
    expect(e2e('nest-verify-reasons')).toHaveTextContent('metric');
    expect(sent.some((e) => e.action === 'toolpath')).toBe(false);
  });
});
