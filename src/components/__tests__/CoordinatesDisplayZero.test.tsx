import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { CoordinatesDisplay } from '@/components/CoordinatesDisplay';

describe('CoordinatesDisplay zero buttons', () => {
  it('has no zero buttons unless asked for', () => {
    render(<CoordinatesDisplay />);
    expect(screen.queryByRole('button', { name: 'Set X to 0' })).toBeNull();
  });

  it('zeroes one axis without opening the coordinates dialog', () => {
    const onZeroAxis = vi.fn();
    const onClick = vi.fn();
    render(<CoordinatesDisplay onClick={onClick} onZeroAxis={onZeroAxis} />);

    fireEvent.click(screen.getByRole('button', { name: 'Set Y to 0' }));

    expect(onZeroAxis).toHaveBeenCalledWith('y');
    expect(onClick).not.toHaveBeenCalled();
  });
});
