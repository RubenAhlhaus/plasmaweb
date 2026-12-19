import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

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
});
