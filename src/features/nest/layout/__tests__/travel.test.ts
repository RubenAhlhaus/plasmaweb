import { describe, expect, it } from 'vitest';
import type { Instance, PartDef, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { buildPartDef } from '../../geometry/classify';
import { OUT_OF_TRAVEL, reachableArea, travelFromStatus, travelProblems, type MachineTravel } from '../travel';
import { validateLayout } from '../validate';

const settings = DEFAULT_NEST_SETTINGS; // 1200 x 1200, origin bottom-left
const MATERIAL = { number: 1, name: '3mm mild steel', kerfWidth: 1.5 };
// The plasma table: X 8..1225.85, Y 0..1247.95
const limits = { minX: 8, maxX: 1225.85, minY: 0, maxY: 1247.95 };
const at = (offsetX: number, offsetY: number): MachineTravel => ({ ...limits, offsetX, offsetY });

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
function square(size: number): PartDef {
  const r = buildPartDef('square', [{ pts: rect(0, 0, size, size), closed: true }]);
  if (!r.ok) throw new Error(r.error);
  return r.part;
}
const inst = (id: string, p: PartDef, x: number, y: number): Instance => ({ id, partId: p.id, x, y, rot: 0, locked: false });

describe('travelFromStatus', () => {
  const axes = [
    { min_position_limit: 8, max_position_limit: 1225.85 },
    { min_position_limit: 0, max_position_limit: 1247.95 },
  ];
  it('reads X/Y limits and the G5x offset', () => {
    expect(travelFromStatus(axes, [10, 20, -5], 'mm')).toEqual(at(10, 20));
  });
  it('converts inch machines to mm', () => {
    const t = travelFromStatus([{ min_position_limit: 0, max_position_limit: 40 }, axes[1]], [1, 0], 'inch');
    expect(t?.maxX).toBeCloseTo(1016);
    expect(t?.offsetX).toBeCloseTo(25.4);
  });
  it('is null until LinuxCNC has reported limits and offsets', () => {
    expect(travelFromStatus([], [0, 0], 'mm')).toBeNull();
    expect(travelFromStatus(axes, [], 'mm')).toBeNull();
    expect(travelFromStatus([{}, {}], [0, 0], 'mm')).toBeNull();
    expect(travelFromStatus([{ min_position_limit: 0, max_position_limit: 0 }, axes[1]], [0, 0], 'mm')).toBeNull();
  });
});

describe('reachableArea', () => {
  it('maps the soft limits into sheet coordinates through the work offset', () => {
    expect(reachableArea(settings, at(6, 20))).toEqual({ minX: 2, maxX: 1219.85, minY: -20, maxY: 1227.95 });
    // top-right origin: program = sheet - (1200, 1200)
    const tr = reachableArea({ ...settings, originCorner: 'top-right' }, at(1220, 1240));
    expect(tr.maxX).toBeCloseTo(1205.85);
    expect(tr.minY).toBeCloseTo(-40);
  });
});

describe('travel check', () => {
  const sq = square(100);
  // top-right corner of the sheet: x 1090..1190, y 1090..1190
  const layout = [inst('tr', sq, 1090, 1090)];

  it('accepts a top-right part when work zero is at the sheet corner near home', () => {
    const v = validateLayout([sq], layout, settings, MATERIAL, at(6, 20));
    expect(v.ok).toBe(true);
  });

  it('refuses a top-right part when work zero is set far from home', () => {
    // work zero at machine X 60: sheet X 1190 is machine 1250, past 1225.85
    const v = validateLayout([sq], layout, settings, MATERIAL, at(60, 20));
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ instanceId: 'tr', contourIndex: 0, message: OUT_OF_TRAVEL });
    // a part well inside the reach is not flagged
    const both = validateLayout([sq], [...layout, inst('bl', sq, 100, 100)], settings, MATERIAL, at(60, 20));
    expect(both.problems.filter((p) => p.message === OUT_OF_TRAVEL).map((p) => p.instanceId)).toEqual(['tr']);
  });

  it('flags a part left of the minimum X limit', () => {
    // work zero at machine X 6, below MIN_LIMIT 8: a part at sheet x 1 starts at machine 7
    const v = validateLayout([sq], [inst('l', sq, 1, 500)], { ...settings, partGap: 0 }, MATERIAL, at(6, 20));
    expect(v.problems).toContainEqual({ instanceId: 'l', contourIndex: 0, message: OUT_OF_TRAVEL });
  });

  it('counts the lead-in, not just the drawn outline', () => {
    const cuts = [{ instanceId: 'a', contourIndex: 0, pierce: { x: 1221, y: 50 }, path: [{ x: 1218, y: 50 }], leadInLength: 3, shortened: false }];
    expect(travelProblems(cuts, [], settings, at(0, 0))).toEqual([]);
    expect(travelProblems(cuts, [], settings, at(5, 0))).toEqual([{ instanceId: 'a', contourIndex: 0, message: OUT_OF_TRAVEL }]);
  });

  it('skips the check without travel data', () => {
    expect(validateLayout([sq], layout, settings, MATERIAL).ok).toBe(true);
  });
});
