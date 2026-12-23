import { describe, expect, it } from 'vitest';
import type { Contour, Instance, NestSettings, PartDef, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { importDxf } from '../../dxf/importDxf';
import { buildPartDef } from '../../geometry/classify';
import { pointInPolygon, polygonArea } from '../../geometry/clipper';
import { bounds } from '../../geometry/transform';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import washerDxf from '../../__fixtures__/washer.dxf?raw';
import { instanceOutline, instancePoint } from '../../layout/nestStore';
import { buildCutPlan, pierceMark } from '../plan';
import type { Cut, CutPlan, PlanProblem } from '../plan';

/** Problems without their highlight regions, for exact matches on what was reported. */
const bare = (problems: PlanProblem[]) =>
  problems.map((p) => ({ instanceId: p.instanceId, contourIndex: p.contourIndex, message: p.message }));

const KERF = 1.5;
const diag = (pts: Pt[]) => {
  const b = bounds(pts);
  return Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
};
const settings: NestSettings = { ...DEFAULT_NEST_SETTINGS, leadIn: 4 };

function contoursOf(text: string): Contour[] {
  const r = importDxf(text);
  if (!r.ok) throw new Error(r.error);
  return r.contours;
}
function part(name: string, contours: Contour[]): PartDef {
  const r = buildPartDef(name, contours);
  if (!r.ok) throw new Error(r.error);
  return r.part;
}
const inst = (id: string, p: PartDef, x: number, y: number, rot = 0): Instance => ({
  id,
  partId: p.id,
  x,
  y,
  rot,
  locked: false,
});
function circle(cx: number, cy: number, r: number, n = 180): Pt[] {
  return Array.from({ length: n }, (_, i) => ({
    x: cx + r * Math.cos((2 * Math.PI * i) / n),
    y: cy + r * Math.sin((2 * Math.PI * i) / n),
  }));
}
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
/** Square plate with one round hole of the given diameter at its centre. */
const plateWithHole = (d: number) =>
  part(`hole-${d}`, [
    { pts: rect(0, 0, 40, 40), closed: true },
    { pts: circle(20, 20, d / 2), closed: true },
  ]);
const cutOf = (plan: CutPlan, id: string, ci: number): Cut => {
  const c = plan.cuts.find((x) => x.instanceId === id && x.contourIndex === ci);
  if (!c) throw new Error(`no cut ${id}#${ci}`);
  return c;
};
const indexOf = (plan: CutPlan, id: string, ci: number) =>
  plan.cuts.findIndex((x) => x.instanceId === id && x.contourIndex === ci);
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** Closed path without its repeated last point. */
const ring = (c: Cut) => c.path.slice(0, -1);

describe('buildCutPlan', () => {
  it('plate outline is offset outward by kerf/2', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const plan = buildCutPlan([plate], [inst('a', plate, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const b = bounds(cutOf(plan, 'a', 0).path);
    expect(b.maxX - b.minX).toBeCloseTo(200 + KERF, 2);
    expect(b.maxY - b.minY).toBeCloseTo(100 + KERF, 2);
    expect(b.minX).toBeCloseTo(10 - KERF / 2, 2);
    expect(b.minY).toBeCloseTo(10 - KERF / 2, 2);
  });

  it('closed paths start at the midpoint of their longest edge and end where they start', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const plan = buildCutPlan([plate], [inst('a', plate, 10, 10)], settings, KERF);
    const c = cutOf(plan, 'a', 0);
    expect(c.path[c.path.length - 1]).toEqual(c.path[0]);
    // longest edges are the 200 mm sides, offset to y = 10 - kerf/2 or 110 + kerf/2
    expect(c.path[0].x).toBeCloseTo(110, 2);
    expect([10 - KERF / 2, 110 + KERF / 2].some((y) => Math.abs(c.path[0].y - y) < 0.01)).toBe(true);
    // the lead-in is perpendicular, nominal length, on the outside
    expect(c.leadInLength).toBe(4);
    expect(c.shortened).toBe(false);
    expect(c.pierce.x).toBeCloseTo(110, 6);
    expect(dist(c.pierce, c.path[0])).toBeCloseTo(4, 6);
    expect(pointInPolygon(c.pierce, ring(c))).toBe(0);
  });

  it('flange cuts every hole before the outline', () => {
    const flange = part('flange', contoursOf(flangeDxf));
    const plan = buildCutPlan([flange], [inst('f', flange, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(plan.cuts).toHaveLength(flange.contours.length);
    const outline = flange.contours.findIndex((c) => c.role === 'outline');
    expect(indexOf(plan, 'f', outline)).toBe(plan.cuts.length - 1);
    expect(plan.kerf).toBe(KERF);
  });

  it('washer placed in flange hole is cut before that hole', () => {
    // flange: outer R75, centre hole R40 at (85,85) once placed; washer R30 fits with 10 mm to spare
    const flange = part('flange', contoursOf(flangeDxf));
    const washer = part('washer', contoursOf(washerDxf));
    const plan = buildCutPlan(
      [flange, washer],
      [inst('f', flange, 10, 10), inst('w', washer, 55, 55)],
      settings,
      KERF,
    );
    expect(bare(plan.problems)).toEqual([]);
    const centreHole = flange.contours.findIndex(
      (c) => c.role === 'hole' && Math.abs(bounds(c.pts).maxX - bounds(c.pts).minX - 80) < 0.1,
    );
    const flangeOutline = flange.contours.findIndex((c) => c.role === 'outline');
    const washerHole = washer.contours.findIndex((c) => c.role === 'hole');
    const washerOutline = washer.contours.findIndex((c) => c.role === 'outline');
    expect(indexOf(plan, 'w', washerHole)).toBeLessThan(indexOf(plan, 'w', washerOutline));
    expect(indexOf(plan, 'w', washerOutline)).toBeLessThan(indexOf(plan, 'f', centreHole));
    expect(indexOf(plan, 'f', centreHole)).toBeLessThan(indexOf(plan, 'f', flangeOutline));
    expect(indexOf(plan, 'f', flangeOutline)).toBe(plan.cuts.length - 1);
    // washer outline pierces in the ring of scrap between washer and host hole
    const r = dist(cutOf(plan, 'w', washerOutline).pierce, { x: 85, y: 85 });
    expect(r).toBeGreaterThan(30 + KERF);
    expect(r).toBeLessThan(40 - KERF);
    // host hole lead-in keeps clear of the washer's cut path
    const hostPierce = cutOf(plan, 'f', centreHole).pierce;
    expect(dist(hostPierce, { x: 85, y: 85 })).toBeGreaterThan(30 + KERF);
  });

  it('nested parts work through more than one level', () => {
    const big = part('big', [
      { pts: rect(0, 0, 340, 340), closed: true },
      { pts: rect(50, 50, 290, 290), closed: true },
    ]);
    const mid = part('mid', [
      { pts: rect(0, 0, 220, 220), closed: true },
      { pts: rect(30, 30, 190, 190), closed: true },
    ]);
    const washer = part('washer', contoursOf(washerDxf));
    const plan = buildCutPlan(
      [big, mid, washer],
      [inst('w', washer, 110, 110), inst('b', big, 10, 10), inst('m', mid, 70, 70)],
      settings,
      KERF,
    );
    expect(bare(plan.problems)).toEqual([]);
    const order = plan.cuts.map((c) => `${c.instanceId}${c.contourIndex}`);
    expect(order).toEqual(['w1', 'w0', 'm1', 'm0', 'b1', 'b0']);
  });

  it('outline runs clockwise, hole counter-clockwise', () => {
    const flange = part('flange', contoursOf(flangeDxf));
    const plan = buildCutPlan([flange], [inst('f', flange, 10, 10, 35)], settings, KERF);
    for (const c of plan.cuts) {
      const role = flange.contours[c.contourIndex].role;
      const a = polygonArea(ring(c));
      if (role === 'outline') expect(a).toBeLessThan(0);
      else expect(a).toBeGreaterThan(0);
    }
  });

  it('lead-in shortens to fit a 6mm hole', () => {
    const p = plateWithHole(6);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const c = cutOf(plan, 'a', 1);
    expect(c.shortened).toBe(true);
    expect(c.leadInLength).toBeLessThan(4);
    expect(c.leadInLength).toBeGreaterThanOrEqual(1.5);
    expect(dist(c.pierce, c.path[0])).toBeCloseTo(c.leadInLength, 6);
    expect(pointInPolygon(c.pierce, ring(c))).toBe(1);
  });

  it('a hole too small for any lead-in pierces on its cut line, with a warning', () => {
    const p = plateWithHole(2);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(bare(plan.warnings)).toEqual([
      { instanceId: 'a', contourIndex: 1, message: 'too small for a lead-in: pierces on the cut line' },
    ]);
    const hole = plan.cuts.find((c) => c.contourIndex === 1) as Cut;
    expect(hole.leadInLength).toBe(0);
    expect(hole.pierce).toEqual(hole.path[0]);
    // the outline still gets its full lead-in, and no warning
    expect((plan.cuts.find((c) => c.contourIndex === 0) as Cut).leadInLength).toBe(settings.leadIn);
  });

  /** Distance from a point to the nearest sheet edge. */
  const edgeClearance = (p: Pt, w: number, h: number) => Math.min(p.x, p.y, w - p.x, h - p.y);

  it('pierce keeps clear of the sheet edge by taking another edge at full length', () => {
    // 200 x 100 plate at the part gap from the bottom-left corner: a lead-in off the bottom edge would
    // pierce 0.25 mm from the sheet edge
    const plate = part('plate', [{ pts: rect(0, 0, 200, 100), closed: true }]);
    const plan = buildCutPlan([plate], [inst('a', plate, 5, 5)], DEFAULT_NEST_SETTINGS, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const c = cutOf(plan, 'a', 0);
    const margin = Math.max(DEFAULT_NEST_SETTINGS.partGap / 2, 2 * KERF);
    expect(edgeClearance(c.pierce, 1200, 1200)).toBeGreaterThanOrEqual(margin);
    expect(c.shortened).toBe(false);
    expect(c.leadInLength).toBe(DEFAULT_NEST_SETTINGS.leadIn);
    expect(dist(c.pierce, c.path[0])).toBeCloseTo(DEFAULT_NEST_SETTINGS.leadIn, 6);
    expect(pointInPolygon(c.pierce, ring(c))).toBe(0);
  });

  it('pierce keeps clear of the sheet edge in every corner', () => {
    const plate = part('plate', [{ pts: rect(0, 0, 200, 100), closed: true }]);
    const s = DEFAULT_NEST_SETTINGS;
    const margin = Math.max(s.partGap / 2, 2 * KERF);
    for (const [x, y] of [
      [5, 5],
      [995, 5],
      [5, 1095],
      [995, 1095],
    ]) {
      const plan = buildCutPlan([plate], [inst('a', plate, x, y)], s, KERF);
      expect(bare(plan.problems), `${x},${y}`).toEqual([]);
      expect(edgeClearance(cutOf(plan, 'a', 0).pierce, 1200, 1200), `${x},${y}`).toBeGreaterThanOrEqual(margin);
    }
  });

  it('outline lead-in shortens instead of leaving the sheet', () => {
    const plate = part('plate', contoursOf(plateDxf));
    // every edge close to the sheet edge: only the right edge takes a lead-in, and only a halved one
    const s = { ...settings, sheetWidth: 208, sheetHeight: 108 };
    const plan = buildCutPlan([plate], [inst('a', plate, 2, 4)], s, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const c = cutOf(plan, 'a', 0);
    expect(c.shortened).toBe(true);
    expect(c.leadInLength).toBe(2);
    expect(edgeClearance(c.pierce, 208, 108)).toBeGreaterThanOrEqual(Math.max(s.partGap / 2, 2 * KERF));
  });

  it('a lead-in that cannot keep clear of the sheet edge is a problem', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const s = { ...settings, sheetWidth: 205, sheetHeight: 105 };
    const plan = buildCutPlan([plate], [inst('a', plate, 2.5, 2.5)], s, KERF);
    expect(bare(plan.problems)).toEqual([{ instanceId: 'a', contourIndex: 0, message: 'lead-in does not fit' }]);
  });

  it('a notch narrower than the kerf is cut with kerf compensation, its narrow spot missed and warned', () => {
    // 50 x 30 plate with a 1 mm wide, 20 mm deep notch in its right edge
    const p = part('c-plate', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 14.5 },
          { x: 30, y: 14.5 },
          { x: 30, y: 15.5 },
          { x: 50, y: 15.5 },
          { x: 50, y: 30 },
          { x: 0, y: 30 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(bare(plan.warnings)).toEqual([
      { instanceId: 'a', contourIndex: 0, message: 'narrower than the kerf in places: those spots are not cut fully' },
    ]);
    // cut on the drawn line, but the lead-in still goes into the scrap where the outline is wide
    expect(plan.cuts.map((c) => c.leadInLength)).toEqual([settings.leadIn]);
  });

  it('a notch wider than the kerf is cut', () => {
    const p = part('c-plate', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 14 },
          { x: 30, y: 14 },
          { x: 30, y: 16 },
          { x: 50, y: 16 },
          { x: 50, y: 30 },
          { x: 0, y: 30 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(plan.cuts).toHaveLength(1);
  });

  it('a closed-in pocket behind a narrow mouth is cut with kerf compensation, its narrow spot missed and warned', () => {
    // 1 mm mouth on the right edge opening into a 10 x 10 pocket: growing by kerf/2 leaves a separate ring
    const p = part('keyhole', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 14.5 },
          { x: 40, y: 14.5 },
          { x: 40, y: 10 },
          { x: 30, y: 10 },
          { x: 30, y: 20 },
          { x: 40, y: 20 },
          { x: 40, y: 15.5 },
          { x: 50, y: 15.5 },
          { x: 50, y: 30 },
          { x: 0, y: 30 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(bare(plan.warnings)).toEqual([
      { instanceId: 'a', contourIndex: 0, message: 'narrower than the kerf in places: those spots are not cut fully' },
    ]);
    // cut on the drawn line, but the lead-in still goes into the scrap where the outline is wide
    expect(plan.cuts.map((c) => c.leadInLength)).toEqual([settings.leadIn]);
  });

  it('a hole with an arm narrower than the kerf is cut with kerf compensation, its narrow spot missed and warned', () => {
    // 20 x 10 slot with a 1 mm wide, 8 mm long arm the torch can't reach into
    const p = part('t-hole', [
      { pts: rect(0, 0, 60, 40), closed: true },
      {
        pts: [
          { x: 20, y: 10 },
          { x: 40, y: 10 },
          { x: 40, y: 20 },
          { x: 30.5, y: 20 },
          { x: 30.5, y: 28 },
          { x: 29.5, y: 28 },
          { x: 29.5, y: 20 },
          { x: 20, y: 20 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.warnings)).toEqual([
      { instanceId: 'a', contourIndex: 1, message: 'narrower than the kerf in places: those spots are not cut fully' },
    ]);
    // the wide part of the hole takes the full lead-in, and the cut keeps its kerf compensation: the hole's
    // bottom edge (y = 20 on the sheet) is cut kerf/2 inside it
    const holeCut = plan.cuts.find((c) => c.contourIndex === 1) as Cut;
    expect(holeCut.leadInLength).toBe(settings.leadIn);
    expect(Math.min(...holeCut.path.map((q) => q.y))).toBeCloseTo(20 + KERF / 2, 3);

    // the highlight sits on the arm, not on the whole hole
    const arm = bounds(instanceOutline(p, inst('a', p, 10, 10))[1].slice(3, 7));
    const regions = plan.warnings[0].regions ?? [];
    expect(regions.length).toBeGreaterThan(0);
    for (const r of regions) {
      const b = bounds(r);
      expect(b.minX).toBeGreaterThanOrEqual(arm.minX - KERF);
      expect(b.maxX).toBeLessThanOrEqual(arm.maxX + KERF);
      expect(b.minY).toBeGreaterThanOrEqual(arm.minY - KERF);
      expect(b.maxY).toBeLessThanOrEqual(arm.maxY + KERF);
    }
  });

  it('a hole that splits at a narrow neck cuts each lobe and highlights the neck', () => {
    // two 10 x 10 holes joined by a 1 mm wide, 6 mm long channel
    const p = part('dumbbell', [
      { pts: rect(0, 0, 60, 40), closed: true },
      {
        pts: [
          { x: 10, y: 15 },
          { x: 20, y: 15 },
          { x: 20, y: 19.5 },
          { x: 26, y: 19.5 },
          { x: 26, y: 15 },
          { x: 36, y: 15 },
          { x: 36, y: 25 },
          { x: 26, y: 25 },
          { x: 26, y: 20.5 },
          { x: 20, y: 20.5 },
          { x: 20, y: 25 },
          { x: 10, y: 25 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.warnings)).toEqual([{ instanceId: 'a', contourIndex: 1, message: 'narrower than the kerf in places: those spots are not cut fully' }]);
    // each lobe is its own kerf-compensated loop, 0.75 mm inside the 10 x 10 drawn square: 8.5 x 8.5
    const lobes = plan.cuts.filter((c) => c.contourIndex === 1);
    expect(lobes).toHaveLength(2);
    for (const lobe of lobes) {
      const b = bounds(lobe.path);
      expect(b.maxY - b.minY).toBeCloseTo(10 - KERF, 3);
      expect(lobe.leadInLength).toBeGreaterThan(0);
    }
    const neck = bounds(instanceOutline(p, inst('a', p, 10, 10))[1].slice(2, 4).concat(
      instanceOutline(p, inst('a', p, 10, 10))[1].slice(8, 10),
    ));
    const regions = plan.warnings[0].regions ?? [];
    expect(regions.length).toBeGreaterThan(0);
    for (const r of regions) {
      const b = bounds(r);
      expect(b.minX).toBeGreaterThanOrEqual(neck.minX - KERF);
      expect(b.maxX).toBeLessThanOrEqual(neck.maxX + KERF);
      expect(b.minY).toBeGreaterThanOrEqual(neck.minY - KERF);
      expect(b.maxY).toBeLessThanOrEqual(neck.maxY + KERF);
    }
  });

  it('corner rounding never trips the narrow-feature check, at any rotation', () => {
    const squareHole = part('square-hole', [
      { pts: rect(0, 0, 40, 40), closed: true },
      { pts: rect(12.5, 12.5, 27.5, 27.5), closed: true },
    ]);
    const plate = part('plate', contoursOf(plateDxf));
    for (let rot = 0; rot < 360; rot += 5) {
      const plan = buildCutPlan(
        [squareHole, plate],
        [inst('sq', squareHole, 100, 100, rot), inst('pl', plate, 300, 300, rot)],
        settings,
        KERF,
      );
      expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
    }
  });

  it('features narrower than the kerf are caught at 0 and 45 degrees', () => {
    const notched = part('c-plate', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 14.5 },
          { x: 30, y: 14.5 },
          { x: 30, y: 15.5 },
          { x: 50, y: 15.5 },
          { x: 50, y: 30 },
          { x: 0, y: 30 },
        ],
        closed: true,
      },
    ]);
    const slot = part('slot-1mm', [
      { pts: rect(0, 0, 60, 40), closed: true },
      { pts: rect(10, 19.5, 50, 20.5), closed: true },
    ]);
    const arm = part('t-hole', [
      { pts: rect(0, 0, 60, 40), closed: true },
      {
        pts: [
          { x: 20, y: 10 },
          { x: 40, y: 10 },
          { x: 40, y: 20 },
          { x: 30.5, y: 20 },
          { x: 30.5, y: 28 },
          { x: 29.5, y: 28 },
          { x: 29.5, y: 20 },
          { x: 20, y: 20 },
        ],
        closed: true,
      },
    ]);
    for (const rot of [0, 45]) {
      const plan = buildCutPlan(
        [notched, slot, arm],
        [inst('n', notched, 100, 100, rot), inst('s', slot, 300, 100, rot), inst('a', arm, 500, 100, rot)],
        settings,
        KERF,
      );
      const line = 'narrower than the kerf in places: those spots are not cut fully';
      expect(
        bare(plan.warnings),
        `rotation ${rot}`,
      ).toEqual([
        { instanceId: 'n', contourIndex: 0, message: line },
        { instanceId: 's', contourIndex: 1, message: 'narrower than the kerf: not cut' },
        { instanceId: 'a', contourIndex: 1, message: line },
      ]);
      // the 1 mm slot has no kerf-compensated path at all, so it is not cut
      expect(plan.cuts.some((c) => c.instanceId === 's' && c.contourIndex === 1), `rotation ${rot}`).toBe(false);
      expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
    }
  });

  it('a notch narrower than the kerf is refused by size, not area', () => {
    // 1 mm wide, 2 mm deep notch: 2 mm^2 is under kerf^2 but the notch is still lost
    const notched = part('notch-1x2', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 50.5, y: 100 },
          { x: 50.5, y: 98 },
          { x: 49.5, y: 98 },
          { x: 49.5, y: 100 },
          { x: 0, y: 100 },
        ],
        closed: true,
      },
    ]);
    for (const rot of [0, 45, 90, 135]) {
      const plan = buildCutPlan([notched], [inst('n', notched, 200, 200, rot)], settings, KERF);
      expect(bare(plan.warnings), `rotation ${rot}`).toEqual([
        { instanceId: 'n', contourIndex: 0, message: 'narrower than the kerf in places: those spots are not cut fully' },
      ]);
    }
    // the same short arm on a hole
    const arm = part('arm-1x2', [
      { pts: rect(0, 0, 60, 40), closed: true },
      {
        pts: [
          { x: 20, y: 10 },
          { x: 40, y: 10 },
          { x: 40, y: 20 },
          { x: 30.5, y: 20 },
          { x: 30.5, y: 22 },
          { x: 29.5, y: 22 },
          { x: 29.5, y: 20 },
          { x: 20, y: 20 },
        ],
        closed: true,
      },
    ]);
    const plan = buildCutPlan([arm], [inst('a', arm, 200, 200)], settings, KERF);
    expect(bare(plan.warnings)).toEqual([
      { instanceId: 'a', contourIndex: 1, message: 'narrower than the kerf in places: those spots are not cut fully' },
    ]);
  });

  describe('features the cut erases completely (missed, warned)', () => {
    // 100 x 100 outline with a notch in the middle of its top edge; notch points run right wall to left wall
    const withNotch = (notch: Pt[]): Pt[] => [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      ...notch,
      { x: 0, y: 100 },
    ];
    const taper = (mouth: number, bottom: number, depth: number) =>
      withNotch([
        { x: 50 + mouth / 2, y: 100 },
        { x: 50 + bottom / 2, y: 100 - depth },
        { x: 50 - bottom / 2, y: 100 - depth },
        { x: 50 - mouth / 2, y: 100 },
      ]);
    const half = (angle: number, depth: number) => depth * Math.tan(((angle / 2) * Math.PI) / 180);
    const vNotch = (angle: number, depth: number) =>
      withNotch([
        { x: 50 + half(angle, depth), y: 100 },
        { x: 50, y: 100 - depth },
        { x: 50 - half(angle, depth), y: 100 },
      ]);
    const spikeHole = (angle: number, depth: number): Pt[] => [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 50 - half(angle, depth) },
      { x: 60 + depth, y: 50 },
      { x: 60, y: 50 + half(angle, depth) },
      { x: 60, y: 60 },
      { x: 40, y: 60 },
    ];
    const outline = (pts: Pt[]) => [{ pts, closed: true }];
    const withHole = (pts: Pt[]) => [
      { pts: rect(0, 0, 100, 100), closed: true },
      { pts, closed: true },
    ];
    const LINE = 'narrower than the kerf in places: those spots are not cut fully';
    const refused: Array<[string, Contour[], number, string]> = [
      ['taper 1.4 to 0.4 by 2', outline(taper(1.4, 0.4, 2)), 0, LINE],
      ['taper 1.2 to 0.6 by 1.5', outline(taper(1.2, 0.6, 1.5)), 0, LINE],
      ['taper 1.4 to 0.2 by 3', outline(taper(1.4, 0.2, 3)), 0, LINE],
      ['V 10 degrees by 4', outline(vNotch(10, 4)), 0, LINE],
      ['V 15 degrees by 3', outline(vNotch(15, 3)), 0, LINE],
      ['V 20 degrees by 2.5', outline(vNotch(20, 2.5)), 0, LINE],
      ['V 25 degrees by 2.5', outline(vNotch(25, 2.5)), 0, LINE],
      ['V 30 degrees by 2', outline(vNotch(30, 2)), 0, LINE],
      ['V 40 degrees by 1.4', outline(vNotch(40, 1.4)), 0, LINE],
      ['hole spike 15 degrees by 3', withHole(spikeHole(15, 3)), 1, LINE],
      ['hole spike 30 degrees by 2', withHole(spikeHole(30, 2)), 1, LINE],
    ];
    for (const [name, contours, index, message] of refused) {
      it(`misses ${name}, keeping kerf compensation`, () => {
        const p = part(name, contours);
        for (const rot of [0, 33, 90]) {
          const plan = buildCutPlan([p], [inst('a', p, 200, 200, rot)], settings, KERF);
          expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
          expect(bare(plan.warnings), `rotation ${rot}`).toEqual([
            { instanceId: 'a', contourIndex: index, message },
          ]);
          // the highlight is the erased feature (all of these are under 5 mm), not the whole contour
          const regions = plan.warnings[0].regions ?? [];
          expect(regions.length, `rotation ${rot}`).toBeGreaterThan(0);
          for (const r of regions) expect(diag(r), `rotation ${rot}`).toBeLessThan(8);
        }
      });
    }

    it('passes a letter crotch whose mouth is far wider than the kerf', () => {
      const p = part('crotch', outline(vNotch(40, 10)));
      for (let rot = 0; rot < 360; rot += 15) {
        const plan = buildCutPlan([p], [inst('a', p, 200, 200, rot)], settings, KERF);
        expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
      }
    });

    it('passes a 15 x 15 square hole at every rotation', () => {
      const p = part('square-15', withHole(rect(42.5, 42.5, 57.5, 57.5)));
      for (let rot = 0; rot < 360; rot += 5) {
        const plan = buildCutPlan([p], [inst('a', p, 200, 200, rot)], settings, KERF);
        expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
      }
    });
  });

  it('a sharp tip only rounds off and is not refused', () => {
    // letter-like hole with a 30 degree tip and an outline with a 30 degree V: every torch rounds these
    const tip = (x: number, y: number): Pt[] => [
      { x, y },
      { x: x + 5.359, y: y + 20 },
      { x: x - 5.359, y: y + 20 },
    ];
    const p = part('tips', [
      {
        pts: [
          { x: 0, y: 0 },
          { x: 60, y: 0 },
          { x: 60, y: 40 },
          { x: 45.359, y: 40 },
          { x: 40, y: 20 },
          { x: 34.641, y: 40 },
          { x: 0, y: 40 },
        ],
        closed: true,
      },
      { pts: tip(15, 10), closed: true },
    ]);
    for (const rot of [0, 45]) {
      const plan = buildCutPlan([p], [inst('a', p, 200, 200, rot)], settings, KERF);
      expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
    }
  });

  it('a slit touching the outline pierces at its free end', () => {
    const p = part('slit', [
      { pts: rect(0, 0, 100, 50), closed: true },
      { pts: [{ x: 0, y: 25 }, { x: 40, y: 25 }], closed: false },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const c = cutOf(plan, 'a', 1);
    expect(c.pierce).toEqual({ x: 50, y: 35 });
    expect(c.path).toEqual([{ x: 50, y: 35 }, { x: 10, y: 35 }]);
  });

  it('a slit with both ends on contours keeps its drawn start', () => {
    const p = part('slit', [
      { pts: rect(0, 0, 100, 50), closed: true },
      { pts: rect(60, 15, 80, 35), closed: true },
      { pts: [{ x: 0, y: 25 }, { x: 60, y: 25 }], closed: false },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(cutOf(plan, 'a', 2).pierce).toEqual({ x: 10, y: 35 });
  });

  it('pierceMark flags closed contours cut on the line or with the kerf on the part side', () => {
    const p = part('marks', [
      { pts: rect(0, 0, 100, 50), closed: true },
      { pts: rect(10, 10, 20, 20), closed: true },
      { pts: [{ x: 30, y: 25 }, { x: 60, y: 25 }], closed: false },
    ]);
    const marks = (q: PartDef) => q.contours.map((_, i) => pierceMark(q, i));
    expect(marks(p)).toEqual([null, null, null]);
    expect(marks({ ...p, pierce: 'line' })).toEqual(['line', 'line', null]);
    expect(marks({ ...p, pierce: 'inside' })).toEqual(['partSide', null, null]);
    expect(marks({ ...p, pierce: 'outside' })).toEqual([null, 'partSide', null]);
    expect(marks({ ...p, pierce: 'outside', contourPierce: { 1: 'inside' } })).toEqual([null, null, null]);
  });

  it('open line pierces on the line', () => {
    const p = part('marked', [
      { pts: rect(0, 0, 100, 50), closed: true },
      { pts: [{ x: 10, y: 25 }, { x: 60, y: 25 }, { x: 60, y: 40 }], closed: false },
    ]);
    const plan = buildCutPlan([p], [inst('a', p, 10, 10)], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const c = cutOf(plan, 'a', 1);
    expect(c.leadInLength).toBe(0);
    expect(c.shortened).toBe(false);
    expect(c.pierce).toEqual({ x: 20, y: 35 });
    expect(c.path).toEqual([{ x: 20, y: 35 }, { x: 70, y: 35 }, { x: 70, y: 50 }]);
    expect(indexOf(plan, 'a', 1)).toBeLessThan(indexOf(plan, 'a', 0));
  });

  it('a closed contour forced to line is cut on the drawn line', () => {
    const p = plateWithHole(10);
    const plan = buildCutPlan(
      [{ ...p, contourPierce: { 1: 'line' } }],
      [inst('a', p, 10, 10)],
      settings,
      KERF,
    );
    const c = cutOf(plan, 'a', 1);
    expect(c.leadInLength).toBe(0);
    expect(c.pierce).toEqual(c.path[0]);
    const b = bounds(c.path);
    expect(b.maxX - b.minX).toBeCloseTo(10, 2);
  });

  it('every pierce lands in scrap on a rotated, mixed layout', () => {
    const flange = part('flange', contoursOf(flangeDxf));
    const washer = part('washer', contoursOf(washerDxf));
    const plate = part('plate', contoursOf(plateDxf));
    const parts = [flange, washer, plate];
    const instances: Instance[] = [];
    let k = 0;
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 4; col++) {
        const p = parts[k % 3];
        instances.push(inst(`i${k}`, p, 80 + col * 230, 80 + row * 230, (k * 37) % 360));
        k++;
      }
    }
    const partOf = (id: string) => {
      const i = instances.find((x) => x.id === id);
      const p = i && parts.find((x) => x.id === i.partId);
      if (!i || !p) throw new Error(`no instance ${id}`);
      return { i, p };
    };
    const plan = buildCutPlan(parts, instances, settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    expect(plan.cuts).toHaveLength(instances.reduce((n, i) => n + partOf(i.id).p.contours.length, 0));
    const drawn = new Map(instances.map((i) => [i.id, instanceOutline(partOf(i.id).p, i)]));
    for (const c of plan.cuts) {
      // material parity: a pierce inside an odd number of an instance's closed contours is on a part
      drawn.forEach((contours, id) => {
        const inside = contours.filter((poly) => pointInPolygon(c.pierce, poly) !== 0).length;
        expect(inside % 2, `${c.instanceId}#${c.contourIndex} pierce on ${id}`).toBe(0);
      });
      if (partOf(c.instanceId).p.contours[c.contourIndex].role === 'hole') {
        const own = drawn.get(c.instanceId) || [];
        expect(pointInPolygon(c.pierce, own[c.contourIndex])).toBe(1);
      }
    }
  });

  it('roots are ordered nearest-neighbour from the origin corner', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const s = { ...settings, originCorner: 'top-right' as const };
    const plan = buildCutPlan(
      [plate],
      [inst('low', plate, 10, 10), inst('high', plate, 10, 500)],
      s,
      KERF,
    );
    expect(plan.cuts.map((c) => c.instanceId)).toEqual(['high', 'low']);
  });
});

describe('chosen pierce points', () => {
  // 100 x 50 plate; the outline pierces outside, so its torch path runs kerf/2 outside the drawn line
  const plate = () => part('plate-100x50', [{ pts: rect(0, 0, 100, 50), closed: true }]);

  it('starts the cut at the chosen spot, with the lead-in square to the path there, at every rotation', () => {
    for (const rot of [0, 90, 135]) {
      const p = { ...plate(), pierceAt: { 0: { x: 30, y: 0 } } };
      const i = inst('a', p, 200, 200, rot);
      const plan = buildCutPlan([p], [i], settings, KERF);
      expect(bare(plan.problems), `rotation ${rot}`).toEqual([]);
      const cut = cutOf(plan, 'a', 0);
      const spot = instancePoint(p, i, { x: 30, y: 0 });
      // on the torch path: kerf/2 out from the drawn spot
      expect(dist(cut.path[0], spot), `rotation ${rot}`).toBeCloseTo(KERF / 2, 2);
      expect(dist(cut.pierce, cut.path[0]), `rotation ${rot}`).toBeCloseTo(settings.leadIn, 6);
      expect(dist(cut.pierce, spot), `rotation ${rot}`).toBeCloseTo(KERF / 2 + settings.leadIn, 2);
    }
  });

  it('without a chosen spot the cut still starts on the longest edge', () => {
    const p = plate();
    const plan = buildCutPlan([p], [inst('a', p, 200, 200)], settings, KERF);
    expect(cutOf(plan, 'a', 0).path[0].x).toBeCloseTo(250, 6);
  });

  it('a chosen spot where no lead-in fits is a problem, not moved elsewhere', () => {
    // the spot faces the sheet edge: the part sits at the part gap from the bottom-left corner
    const p = { ...plate(), pierceAt: { 0: { x: 30, y: 0 } } };
    const plan = buildCutPlan([p], [inst('a', p, settings.partGap, settings.partGap)], settings, KERF);
    expect(bare(plan.problems)).toEqual([
      { instanceId: 'a', contourIndex: 0, message: 'lead-in does not fit at the chosen pierce point' },
    ]);
  });

  it('a hole pierces at its chosen spot too', () => {
    const p = { ...plateWithHole(20), pierceAt: { 1: { x: 30, y: 20 } } };
    const i = inst('a', p, 200, 200);
    const plan = buildCutPlan([p], [i], settings, KERF);
    expect(bare(plan.problems)).toEqual([]);
    const spot = instancePoint(p, i, { x: 30, y: 20 });
    expect(dist(cutOf(plan, 'a', 1).path[0], spot)).toBeLessThan(KERF);
  });

  it('a contour cut on the line starts at its chosen spot, with no lead-in', () => {
    const p = { ...plate(), pierce: 'line' as const, pierceAt: { 0: { x: 100, y: 20 } } };
    const i = inst('a', p, 200, 200);
    const cut = cutOf(buildCutPlan([p], [i], settings, KERF), 'a', 0);
    expect(cut.leadInLength).toBe(0);
    expect(dist(cut.pierce, instancePoint(p, i, { x: 100, y: 20 }))).toBeLessThan(1e-9);
  });
});
