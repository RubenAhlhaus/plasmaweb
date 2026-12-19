import { beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import flangeDxf from '@/features/nest/__fixtures__/flange.dxf?raw';
import plateDxf from '@/features/nest/__fixtures__/plate.dxf?raw';
import { useNestStore } from '@/features/nest/layout/nestStore';
import { NO_MATERIAL } from '@/features/nest/layout/validate';
import { PlasmaNestScreen } from '@/screens/PlasmaNestScreen';
import { PlasmaScreen } from '@/screens/PlasmaScreen';
import { useAppStore } from '@/store';

function e2e(name: string): HTMLElement {
  const element = document.querySelector(`[data-e2e="${name}"]`);
  if (!element) throw new Error(`no element with data-e2e="${name}"`);
  return element as HTMLElement;
}

function partRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll('[data-e2e^="nest-part-"]')) as HTMLElement[];
}

/** A closed square plus a TEXT entity, which the importer refuses. */
const TEXT_DXF = [
  '0\nSECTION\n2\nENTITIES\n',
  '0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n0\n20\n0\n10\n50\n20\n0\n10\n50\n20\n50\n10\n0\n20\n50\n',
  '0\nTEXT\n8\n0\n10\n5\n20\n5\n40\n3\n1\nHELLO\n',
  '0\nENDSEC\n0\nEOF\n',
].join('');

async function importFile(name: string, text: string) {
  await userEvent.upload(e2e('nest-import'), new File([text], name, { type: 'application/dxf' }));
}

type Envelope = { commandId: string; action: string; params: Record<string, unknown> };

function mockSocket() {
  const sent: Envelope[] = [];
  const socket = { readyState: WebSocket.OPEN, send: (text: string) => sent.push(JSON.parse(text) as Envelope) };
  useAppStore.setState({ backendWebSocket: socket as unknown as WebSocket });
  return sent;
}

function respond(commandId: string, ok: boolean, payload: { result?: Record<string, unknown>; error?: { code: string; message: string } }) {
  act(() => {
    useAppStore.getState().setLastWsCommandResult({ commandId, ok, ...payload });
  });
}

function lastSent(sent: Envelope[], action: string): Envelope {
  const found = sent.filter((e) => e.action === action);
  if (!found.length) throw new Error(`no ${action} command sent`);
  return found[found.length - 1];
}

async function saveAs(sent: Envelope[], name: string) {
  await userEvent.click(e2e('nest-save'));
  await userEvent.clear(e2e('nest-save-name'));
  await userEvent.type(e2e('nest-save-name'), name);
  await userEvent.click(e2e('nest-save-confirm'));
  return lastSent(sent, 'nest_save_layout');
}

describe('PlasmaNestScreen', () => {
  beforeEach(() => {
    useAppStore.getState().resetPlasma();
    useAppStore.setState({ backendWebSocket: null, commandResultHistory: [], lastWsCommandResult: null });
    useNestStore.getState().reset();
  });

  it('NEST tab is listed after CONVERSATIONAL', () => {
    render(<PlasmaScreen />);
    const tabs = Array.from(document.querySelectorAll('[data-e2e^="plasma-tab-"]')).map((tab) =>
      tab.getAttribute('data-e2e'),
    );
    expect(tabs.indexOf('plasma-tab-nest')).toBe(tabs.indexOf('plasma-tab-conversational') + 1);
    expect(e2e('plasma-tab-nest')).toHaveTextContent('Nest');
  });

  it('importing plate.dxf adds one part to the list', async () => {
    render(<PlasmaNestScreen />);
    expect(e2e('plasma-nest')).toBeInTheDocument();

    await importFile('plate.dxf', plateDxf);

    await waitFor(() => expect(partRows()).toHaveLength(1));
    expect(partRows()[0]).toHaveTextContent('plate');
    expect(partRows()[0]).toHaveTextContent('×1');
    expect(useNestStore.getState().instances).toHaveLength(1);
  });

  it('importing a DXF with TEXT shows the error and adds nothing', async () => {
    render(<PlasmaNestScreen />);

    await importFile('label.dxf', TEXT_DXF);

    const error = await screen.findByText(/label\.dxf/);
    expect(error).toHaveTextContent('DXF contains TEXT entities; export text as geometry');
    expect(partRows()).toHaveLength(0);
    expect(useNestStore.getState().parts).toHaveLength(0);
  });

  it('duplicate and rotate update the selected instance', async () => {
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));
    await userEvent.click(partRows()[0]);
    const first = useNestStore.getState().selectedId;
    expect(first).not.toBeNull();

    await userEvent.click(e2e('nest-duplicate'));
    const { instances, selectedId } = useNestStore.getState();
    expect(instances).toHaveLength(2);
    expect(selectedId).not.toBe(first);
    expect(partRows()[0]).toHaveTextContent('×2');

    await userEvent.click(e2e('nest-rotate-ccw'));
    const rotOf = (id: string | null) => useNestStore.getState().instances.find((i) => i.id === id)?.rot;
    expect(rotOf(selectedId)).toBe(5);
    expect(e2e('nest-rotation')).toHaveTextContent('5°');

    await userEvent.click(e2e('nest-rotate-cw'));
    await userEvent.click(e2e('nest-rotate-cw'));
    expect(rotOf(selectedId)).toBe(355);
    expect(e2e('nest-rotation')).toHaveTextContent('355°');
    expect(rotOf(first)).toBe(0);
  });

  it('send is disabled and lists problems when no material is selected', async () => {
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));

    expect(e2e('nest-send')).toBeDisabled();
    expect(e2e('nest-problems')).toHaveTextContent(NO_MATERIAL);
  });
  it('save as writes the new name into the file and keeps it', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));

    const cmd = await saveAs(sent, 'Bracket');
    expect(cmd.params.name).toBe('Bracket');
    expect(JSON.parse(String(cmd.params.content)).name).toBe('Bracket');
    respond(cmd.commandId, true, { result: { name: 'Bracket' } });
    await waitFor(() => expect(useNestStore.getState().name).toBe('Bracket'));
    expect(useNestStore.getState().dirty).toBe(false);
  });

  it('open names the layout after the file it was opened from', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await userEvent.click(e2e('nest-open'));
    respond(lastSent(sent, 'nest_list_layouts').commandId, true, { result: { layouts: [{ name: 'Bracket', modified: 0 }] } });
    await userEvent.click(await waitFor(() => e2e('nest-layout-Bracket')));
    const { parts, instances, settings } = useNestStore.getState();
    const content = JSON.stringify({ version: 1, name: 'Untitled layout', settings, parts, instances });
    respond(lastSent(sent, 'nest_read_layout').commandId, true, { result: { content } });
    await waitFor(() => expect(useNestStore.getState().name).toBe('Bracket'));
    expect(e2e('nest-file-message')).toHaveTextContent('Opened Bracket');
  });

  it('open asks before discarding unsaved changes', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));

    await userEvent.click(e2e('nest-open'));
    expect(e2e('nest-discard-dialog')).toBeInTheDocument();
    expect(sent.some((e) => e.action === 'nest_list_layouts')).toBe(false);
    await userEvent.click(e2e('nest-discard-cancel'));
    expect(document.querySelector('[data-e2e="nest-discard-dialog"]')).toBeNull();
    expect(sent.some((e) => e.action === 'nest_list_layouts')).toBe(false);

    await userEvent.click(e2e('nest-open'));
    await userEvent.click(e2e('nest-discard-confirm'));
    expect(lastSent(sent, 'nest_list_layouts')).toBeTruthy();
    expect(e2e('nest-open-dialog')).toBeInTheDocument();
  });

  it('open does not ask once the layout is saved', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));
    const cmd = await saveAs(sent, 'Plate');
    respond(cmd.commandId, true, { result: { name: 'Plate' } });
    await waitFor(() => expect(useNestStore.getState().dirty).toBe(false));

    await userEvent.click(e2e('nest-open'));
    expect(document.querySelector('[data-e2e="nest-discard-dialog"]')).toBeNull();
    expect(lastSent(sent, 'nest_list_layouts')).toBeTruthy();
  });

  it('a layout edited while saving stays dirty', async () => {
    const sent = mockSocket();
    render(<PlasmaNestScreen />);
    await importFile('plate.dxf', plateDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));
    const cmd = await saveAs(sent, 'Plate');
    act(() => {
      const id = useNestStore.getState().instances[0].id;
      useNestStore.getState().move(id, 40, 40);
    });
    respond(cmd.commandId, true, { result: { name: 'Plate' } });
    await waitFor(() => expect(useNestStore.getState().name).toBe('Plate'));
    expect(useNestStore.getState().dirty).toBe(true);
  });
  it('pierce overrides that move the kerf onto the part ask first and are marked', async () => {
    render(<PlasmaNestScreen />);
    await importFile('flange.dxf', flangeDxf);
    await waitFor(() => expect(partRows()).toHaveLength(1));
    const partOf = () => useNestStore.getState().parts[0];
    expect(document.querySelector('[data-e2e="nest-mark-legend"]')).toBeNull();

    // outside for the whole part grows every hole into the part
    await userEvent.click(e2e('nest-pierce-outside'));
    expect(e2e('nest-partside-dialog')).toHaveTextContent('kerf width oversize');
    await userEvent.click(e2e('nest-partside-cancel'));
    expect(partOf().pierce).toBeNull();

    await userEvent.click(e2e('nest-pierce-outside'));
    await userEvent.click(e2e('nest-partside-confirm'));
    expect(partOf().pierce).toBe('outside');
    expect(partRows()[0]).toHaveTextContent('kerf on part side');
    expect(e2e('nest-mark-legend')).toBeInTheDocument();

    // on the line needs no confirmation, but is marked
    await userEvent.click(e2e('nest-pierce-line'));
    expect(document.querySelector('[data-e2e="nest-partside-dialog"]')).toBeNull();
    expect(partOf().pierce).toBe('line');
    expect(partRows()[0]).toHaveTextContent('cut on line');
    await userEvent.click(e2e('nest-contours-toggle'));
    expect(e2e('nest-contours')).toHaveTextContent('cut on line');

    await userEvent.click(e2e('nest-pierce-default'));
    expect(partRows()[0]).not.toHaveTextContent('cut on line');
    expect(document.querySelector('[data-e2e="nest-mark-legend"]')).toBeNull();
  });
});
