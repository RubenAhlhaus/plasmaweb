import { describe, expect, it } from 'vitest';
import { bounds, rotatePts, translatePts } from '../transform';

describe('transform', () => {
  it('rotatePts +90 maps (1,0) to (0,1) about origin', () => {
    const [p] = rotatePts([{ x: 1, y: 0 }], 90, { x: 0, y: 0 });
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(1, 9);
  });

  it('rotatePts rotates about a given centre', () => {
    const [p] = rotatePts([{ x: 2, y: 1 }], 180, { x: 1, y: 1 });
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(1, 9);
  });

  it('translatePts and bounds', () => {
    const pts = translatePts([{ x: 0, y: 0 }, { x: 2, y: 3 }], 1, -1);
    expect(bounds(pts)).toEqual({ minX: 1, minY: -1, maxX: 3, maxY: 2 });
  });
});
