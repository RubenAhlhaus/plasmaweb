import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { VirtualButtonSidebar } from '@/components/VirtualButtonSidebar';
import { eventBus } from '@/eventBus';
import { useAppStore } from '@/store';
import { TaskState } from '@/store/types';

describe('VirtualButtonSidebar', () => {
  beforeEach(() => {
    useAppStore.setState({
      linuxCncStatus: {
        machine: { task_state: TaskState.STATE_ON },
        io: { flood: 0 },
        program: {},
        spindle: [{ direction: 0, enabled: 0, speed: 0 }],
      },
      plasmaAvailable: true,
      plasmaPins: { plasmac: {}, qtplasmac: {} },
    });
  });

  afterEach(() => {
    useAppStore.getState().setLinuxCncStatus({ machine: {}, io: {}, program: {}, spindle: [] });
    useAppStore.setState({ plasmaAvailable: false, plasmaPins: { plasmac: {}, qtplasmac: {} } });
  });

  it('shows the plasma buttons in place of spindle and flood coolant', () => {
    render(<VirtualButtonSidebar />);

    for (const name of ['Torch enable', 'THC enable', 'Torch pulse', 'Ohmic test']) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }
    expect(screen.queryByRole('button', { name: 'Flood coolant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Spindle left' })).toBeNull();
  });

  it('disables the plasma buttons on a machine without plasmac', () => {
    useAppStore.setState({ plasmaAvailable: false });
    render(<VirtualButtonSidebar />);

    expect(screen.getByRole('button', { name: 'Torch enable' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Ohmic test' })).toBeDisabled();
  });

  it('highlights torch enable and THC enable from their plasmac pins', () => {
    useAppStore.setState({
      plasmaPins: { plasmac: { 'torch-enable': true, 'thc-enabled': false }, qtplasmac: {} },
    });
    render(<VirtualButtonSidebar />);

    expect(screen.getByRole('button', { name: 'Torch enable' })).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('button', { name: 'THC enable' })).toHaveAttribute('data-active', 'false');
  });

  it('holds the ohmic test while the button is pressed', () => {
    const received: string[] = [];
    const unsub = eventBus.subscribe('ui.plasma.momentary', ({ action, phase }) => {
      received.push(`${action}:${phase}`);
    });
    render(<VirtualButtonSidebar />);

    const button = screen.getByRole('button', { name: 'Ohmic test' });
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);

    expect(received).toEqual(['ohmicTest:press', 'ohmicTest:release']);
    unsub();
  });

  it('highlights HAL softkey 14 when io.hal_softkeys reports active', () => {
    useAppStore.setState({
      linuxCncStatus: {
        machine: { task_state: TaskState.STATE_ON },
        io: { flood: 0, hal_softkeys: { '14': 1, '15': 0, '16': 0 } },
        program: {},
        spindle: [{ direction: 0, enabled: 0, speed: 0 }],
      },
    });

    render(<VirtualButtonSidebar />);

    const halButton = screen.getByRole('button', { name: '14' });
    expect(halButton).toHaveAttribute('data-active', 'true');
  });
});
