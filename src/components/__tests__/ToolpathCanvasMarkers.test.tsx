import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

import { ToolpathCanvas } from '@/components/plasma/ToolpathCanvas';
import type { PlasmaToolpath } from '@/store/types';

const toolpath: PlasmaToolpath = {
  path: '',
  segments: [{ kind: 'feed', line: 2, torch: true, pts: [[0, 0, 0], [10, 10, 0]] }],
  extents: { min: [0, 0, 0], max: [10, 10, 0] },
  points: 2,
  truncated: false,
  units: 'mm',
};

/** A 2D context that records the calls the canvas makes. */
function recordingContext() {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const context = new Proxy(
    {},
    {
      get: (_target, name) => (...args: unknown[]) => {
        calls.push({ name: String(name), args });
      },
      set: () => true,
    },
  );
  return { context, calls };
}

describe('ToolpathCanvas markers', () => {
  let recorder: ReturnType<typeof recordingContext>;

  beforeEach(() => {
    recorder = recordingContext();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => recorder.context as unknown as CanvasRenderingContext2D,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws each marker label, filling only the reached ones', () => {
    render(
      <ToolpathCanvas
        toolpath={toolpath}
        markers={[
          { x: 0, y: 0, label: '1', reached: true },
          { x: 10, y: 10, label: '2', reached: false },
        ]}
      />,
    );
    const labels = recorder.calls.filter((c) => c.name === 'fillText').map((c) => c.args[0]);
    expect(labels.slice(-2)).toEqual(['1', '2']);
    // one fill for the reached ring; no torch is passed
    expect(recorder.calls.filter((c) => c.name === 'fill')).toHaveLength(1);
  });

  it('draws no markers when the prop is absent', () => {
    render(<ToolpathCanvas toolpath={toolpath} />);
    expect(recorder.calls.some((c) => c.name === 'arc' || c.name === 'fillText')).toBe(false);
    expect(recorder.calls.some((c) => c.name === 'stroke')).toBe(true);
  });
});
