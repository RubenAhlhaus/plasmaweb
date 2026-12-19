import { describe, expect, it } from 'vitest';
import type { PlasmaToolpath } from '../../../../store/types';
import { buildTimeline } from '../timeline';

// rapid (0,0)->(30,40) = 50 mm; a 10 mm square cut = 40 mm
const tp: PlasmaToolpath = {
  path: 'x.ngc',
  segments: [
    { kind: 'rapid', line: 1, torch: false, pts: [[0, 0, 0], [30, 40, 0]] },
    { kind: 'feed', line: 3, torch: true, pts: [[30, 40, 0], [40, 40, 0]] },
    { kind: 'feed', line: 4, torch: true, pts: [[40, 40, 0], [40, 50, 0]] },
    { kind: 'feed', line: 5, torch: true, pts: [[40, 50, 0], [30, 50, 0]] },
    { kind: 'feed', line: 6, torch: true, pts: [[30, 50, 0], [30, 40, 0]] },
  ],
  extents: null,
  points: 0,
  truncated: false,
  units: 'mm',
};
// rapid 50/50 = 1 s, cut 40/10 = 4 s, pierce 1 + 2 = 3 s
const opts = { rapidMmPerS: 50, cutMmPerMin: 600, pierceDelayS: 1, probeS: 2 };

describe('buildTimeline', () => {
  it('timeline total = rapid + cut + pierce time', () => {
    expect(buildTimeline(tp, opts).totalS).toBeCloseTo(8, 9);
  });

  it('timeline holds position during pierce', () => {
    const tl = buildTimeline(tp, opts);
    for (const t of [1.0, 2.0, 3.9]) {
      const s = tl.at(t);
      expect(s.x).toBeCloseTo(30);
      expect(s.y).toBeCloseTo(40);
      expect(s.torch).toBe(true);
      expect(s.cutIndex).toBe(0);
    }
    expect(tl.at(0.5)).toMatchObject({ x: 15, y: 20, torch: false, cutIndex: null });
    expect(tl.at(4 + 2.5)).toMatchObject({ x: 35, y: 50, torch: true });
  });

  it('timeline clamps to the program', () => {
    const tl = buildTimeline(tp, opts);
    expect(tl.at(-5)).toMatchObject({ x: 0, y: 0 });
    expect(tl.at(1e6)).toMatchObject({ x: 30, y: 40 });
  });

  it('timeline defaults the probe time to 3 s', () => {
    expect(buildTimeline(tp, { rapidMmPerS: 50, cutMmPerMin: 600, pierceDelayS: 1 }).totalS).toBeCloseTo(9, 9);
  });

  it('timeline of an empty toolpath is zero long', () => {
    const tl = buildTimeline({ ...tp, segments: [] }, opts);
    expect(tl.totalS).toBe(0);
    expect(tl.at(1)).toMatchObject({ torch: false, cutIndex: null });
  });
});
