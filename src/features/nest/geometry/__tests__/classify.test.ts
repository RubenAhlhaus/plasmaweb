import { describe, expect, it } from 'vitest';
import type { Contour } from '../../types';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import textDxf from '../../__fixtures__/text.dxf?raw';
import { importDxf } from '../../dxf/importDxf';
import { polygonArea } from '../clipper';
import { buildPartDef, classifyContours } from '../classify';

const rect = (x: number, y: number, w: number, h: number, ccw = true): Contour => {
  const pts = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  return { pts: ccw ? pts : pts.reverse(), closed: true };
};
const load = (text: string): Contour[] => {
  const r = importDxf(text);
  if (!r.ok) throw new Error(r.error);
  return r.contours;
};

describe('classifyContours', () => {
  it('flange: outer depth 0 outline, 5 holes depth 1', () => {
    const r = classifyContours(load(flangeDxf));
    if (!r.ok) throw new Error(r.error);
    expect(r.contours.filter((c) => c.depth === 0 && c.role === 'outline')).toHaveLength(1);
    const holes = r.contours.filter((c) => c.role === 'hole');
    expect(holes).toHaveLength(5);
    expect(holes.every((h) => h.depth === 1 && h.defaultPierce === 'inside')).toBe(true);
  });

  it('text A: letter outline depth 1 hole, counter depth 2 outline', () => {
    const r = classifyContours(load(textDxf));
    if (!r.ok) throw new Error(r.error);
    expect(r.contours.some((c) => c.depth === 1 && c.role === 'hole')).toBe(true);
    const counter = r.contours.find((c) => c.depth === 2);
    expect(counter?.role).toBe('outline');
    expect(counter?.defaultPierce).toBe('outside');
  });

  it('two outers refused', () => {
    const r = classifyContours([rect(0, 0, 10, 10), rect(20, 0, 10, 10)]);
    expect(r).toEqual({ ok: false, error: 'DXF has 2 outer profiles; one part per file' });
  });

  it('outline stored CCW, hole stored CW', () => {
    const r = classifyContours([rect(0, 0, 100, 100, false), rect(10, 10, 20, 20, true)]);
    if (!r.ok) throw new Error(r.error);
    expect(polygonArea(r.contours[0].pts)).toBeGreaterThan(0);
    expect(polygonArea(r.contours[1].pts)).toBeLessThan(0);
  });

  it('open contour inside is role open with line pierce; outside is refused', () => {
    const open: Contour = { pts: [{ x: 10, y: 10 }, { x: 50, y: 50 }], closed: false };
    const r = classifyContours([rect(0, 0, 100, 100), open]);
    if (!r.ok) throw new Error(r.error);
    expect(r.contours[1]).toMatchObject({ role: 'open', defaultPierce: 'line', depth: 1 });
    const far: Contour = { pts: [{ x: 200, y: 0 }, { x: 250, y: 0 }], closed: false };
    expect(classifyContours([rect(0, 0, 100, 100), far]).ok).toBe(false);
  });

  it('no closed contour refused', () => {
    const open: Contour = { pts: [{ x: 0, y: 0 }, { x: 5, y: 5 }], closed: false };
    expect(classifyContours([open]).ok).toBe(false);
  });
});

describe('buildPartDef', () => {
  it('builds part with unique id, null pierce and bbox min at 0,0', () => {
    const cs = [rect(50, 70, 100, 100), rect(60, 80, 10, 10)];
    const a = buildPartDef('p', cs);
    const b = buildPartDef('p', cs);
    if (!a.ok || !b.ok) throw new Error('fail');
    expect(a.part.id).not.toBe(b.part.id);
    expect(a.part.pierce).toBeNull();
    expect(a.part.contourPierce).toEqual({});
    expect(Math.min(...a.part.contours[0].pts.map((p) => p.x))).toBe(0);
    expect(Math.min(...a.part.contours[0].pts.map((p) => p.y))).toBe(0);
    expect(Math.min(...a.part.contours[1].pts.map((p) => p.x))).toBe(10);
    expect(Math.min(...a.part.contours[1].pts.map((p) => p.y))).toBe(10);
  });
  it('propagates classify error', () => {
    expect(buildPartDef('p', [rect(0, 0, 1, 1), rect(5, 5, 1, 1)]).ok).toBe(false);
  });
});
