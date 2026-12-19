import { describe, expect, it } from 'vitest';
import {
  intersectionArea,
  minkowskiSum,
  offsetPolygon,
  pointInPolygon,
  polygonArea,
  unionPolygons,
} from '../clipper';

const square = (x: number, y: number, s: number) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];

describe('clipper helpers', () => {
  it('offsetPolygon grows a 10x10 square by 1mm to area ≈ 144 - (4 - π)', () => {
    const out = offsetPolygon(square(0, 0, 10), 1);
    expect(out).toHaveLength(1);
    expect(polygonArea(out[0])).toBeCloseTo(144 - (4 - Math.PI), 1);
  });

  it('offsetPolygon shrinks regardless of input winding', () => {
    const cw = [...square(0, 0, 10)].reverse();
    const out = offsetPolygon(cw, -1);
    expect(polygonArea(out[0])).toBeCloseTo(64, 3);
  });

  it('polygonArea is positive for CCW', () => {
    expect(polygonArea(square(0, 0, 10))).toBe(100);
    expect(polygonArea([...square(0, 0, 10)].reverse())).toBe(-100);
  });

  it('intersectionArea of disjoint squares is 0', () => {
    expect(intersectionArea([square(0, 0, 10)], [square(20, 0, 10)])).toBe(0);
  });

  it('intersectionArea of overlapping squares', () => {
    expect(intersectionArea([square(0, 0, 10)], [square(5, 5, 10)])).toBeCloseTo(25, 6);
  });

  it('unionPolygons merges overlapping squares', () => {
    const out = unionPolygons([square(0, 0, 10), square(5, 0, 10)]);
    expect(out).toHaveLength(1);
    expect(Math.abs(polygonArea(out[0]))).toBeCloseTo(150, 6);
  });

  it('minkowskiSum sweeps the pattern along a closed path (outer 12x12 with 8x8 hole)', () => {
    const out = minkowskiSum(square(0, 0, 2), square(0, 0, 10), true);
    const areas = out.map((p) => Math.abs(polygonArea(p))).sort((x, y) => y - x);
    expect(areas[0]).toBeCloseTo(144, 6);
    expect(areas[1]).toBeCloseTo(64, 6);
  });

  it('pointInPolygon reports edge as -1', () => {
    const sq = square(0, 0, 10);
    expect(pointInPolygon({ x: 5, y: 0 }, sq)).toBe(-1);
    expect(pointInPolygon({ x: 5, y: 5 }, sq)).toBe(1);
    expect(pointInPolygon({ x: 15, y: 5 }, sq)).toBe(0);
  });
});
