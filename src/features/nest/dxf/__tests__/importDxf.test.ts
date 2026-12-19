import { describe, expect, it } from 'vitest';
import type { Contour } from '../../types';
import { bounds } from '../../geometry/transform';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import lineDxf from '../../__fixtures__/line.dxf?raw';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import slotDxf from '../../__fixtures__/slot.dxf?raw';
import textDxf from '../../__fixtures__/text.dxf?raw';
import washerDxf from '../../__fixtures__/washer.dxf?raw';
import { importDxf } from '../importDxf';

const FIXTURES: Record<string, string> = {
  'flange.dxf': flangeDxf,
  'line.dxf': lineDxf,
  'plate.dxf': plateDxf,
  'slot.dxf': slotDxf,
  'text.dxf': textDxf,
  'washer.dxf': washerDxf,
};
const fixture = (name: string) => FIXTURES[name];

/** Minimal DXF: header vars + entity body (group-code lines). */
function dxf(entities: string[], opts: { units?: number; blocks?: string[] } = {}): string {
  const units = opts.units === undefined ? '' : `9\n$INSUNITS\n70\n${opts.units}\n`;
  const blocks = opts.blocks ? `0\nSECTION\n2\nBLOCKS\n${opts.blocks.join('')}0\nENDSEC\n` : '';
  return `0\nSECTION\n2\nHEADER\n${units}0\nENDSEC\n${blocks}0\nSECTION\n2\nENTITIES\n${entities.join('')}0\nENDSEC\n0\nEOF\n`;
}
const line = (x1: number, y1: number, x2: number, y2: number) =>
  `0\nLINE\n8\n0\n10\n${x1}\n20\n${y1}\n11\n${x2}\n21\n${y2}\n`;
const arc = (cx: number, cy: number, r: number, a0: number, a1: number) =>
  `0\nARC\n8\n0\n10\n${cx}\n20\n${cy}\n40\n${r}\n50\n${a0}\n51\n${a1}\n`;
const circle = (cx: number, cy: number, r: number) =>
  `0\nCIRCLE\n8\n0\n10\n${cx}\n20\n${cy}\n40\n${r}\n`;
const lwpoly = (pts: Array<[number, number, number?]>, closed: boolean) =>
  `0\nLWPOLYLINE\n8\n0\n90\n${pts.length}\n70\n${closed ? 1 : 0}\n` +
  pts.map(([x, y, b]) => `10\n${x}\n20\n${y}\n${b ? `42\n${b}\n` : ''}`).join('');

function ok(text: string): { contours: Contour[]; warnings: string[] } {
  const r = importDxf(text);
  if (!r.ok) throw new Error(`import failed: ${r.error}`);
  return r;
}
function bbox(contours: Contour[]) {
  return bounds(contours.flatMap((c) => c.pts));
}

describe('importDxf', () => {
  it('importDxf reads plate.dxf as one closed contour with bbox 200x100', () => {
    const { contours } = ok(fixture('plate.dxf'));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    expect(contours[0].pts).toHaveLength(4);
    const b = bbox(contours);
    expect(b.minX).toBeCloseTo(0, 9);
    expect(b.minY).toBeCloseTo(0, 9);
    expect(b.maxX).toBeCloseTo(200, 9);
    expect(b.maxY).toBeCloseTo(100, 9);
  });

  it('importDxf converts inch units', () => {
    const { contours } = ok(
      dxf([lwpoly([[0, 0], [1, 0], [1, 1], [0, 1]], true)], { units: 1 }),
    );
    const b = bbox(contours);
    expect(b.maxX).toBeCloseTo(25.4, 9);
    expect(b.maxY).toBeCloseTo(25.4, 9);
  });

  it('importDxf treats missing and 0 units as mm and 4 as mm', () => {
    for (const units of [undefined, 0, 4]) {
      const { contours } = ok(dxf([lwpoly([[0, 0], [10, 0], [10, 5], [0, 5]], true)], { units }));
      expect(bbox(contours).maxX).toBeCloseTo(10, 9);
    }
  });

  it('importDxf refuses other units and names them', () => {
    const r = importDxf(dxf([line(0, 0, 1, 1)], { units: 6 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/\$INSUNITS 6/);
  });

  it('importDxf chains endpoints within tolerance', () => {
    // two half circles whose ends miss by 0.005 mm
    const { contours } = ok(
      dxf([arc(0, 0, 10, 0, 180), arc(0.005, 0, 10, 180, 360)]),
    );
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
  });

  it('importDxf does not chain endpoints beyond tolerance', () => {
    const { contours } = ok(dxf([line(0, 0, 10, 0), line(10.05, 0, 20, 0)]));
    expect(contours).toHaveLength(2);
    expect(contours.every((c) => !c.closed)).toBe(true);
  });

  it('importDxf flattens a circle within 0.01mm chord error', () => {
    const r = 37.5;
    const { contours } = ok(dxf([circle(100, 100, r)]));
    expect(contours).toHaveLength(1);
    const c = contours[0];
    expect(c.closed).toBe(true);
    // vertices are evenly spaced on the circle, so their mean is its centre
    const cx = c.pts.reduce((s, p) => s + p.x, 0) / c.pts.length;
    const cy = c.pts.reduce((s, p) => s + p.y, 0) / c.pts.length;
    for (const p of c.pts) {
      expect(Math.abs(Math.hypot(p.x - cx, p.y - cy) - r)).toBeLessThanOrEqual(0.01);
    }
    // sagitta of every chord (incl. closing chord) <= 0.01
    for (let i = 0; i < c.pts.length; i++) {
      const a = c.pts[i];
      const d = c.pts[(i + 1) % c.pts.length];
      const mid = { x: (a.x + d.x) / 2, y: (a.y + d.y) / 2 };
      expect(r - Math.hypot(mid.x - cx, mid.y - cy)).toBeLessThanOrEqual(0.01 + 1e-9);
    }
    // first point not repeated at the end
    const first = c.pts[0];
    const last = c.pts[c.pts.length - 1];
    expect(Math.hypot(first.x - last.x, first.y - last.y)).toBeGreaterThan(0.01);
  });

  it('importDxf refuses TEXT entities', () => {
    const r = importDxf(fixtureWithText());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('DXF contains TEXT entities; export text as geometry');
  });

  it('importDxf refuses MTEXT, DIMENSION and HATCH (HATCH is unknown to the parser)', () => {
    for (const type of ['MTEXT', 'DIMENSION', 'HATCH']) {
      const r = importDxf(dxf([line(0, 0, 5, 0), `0\n${type}\n8\n0\n`]));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain(`DXF contains ${type} entities`);
    }
  });

  it('importDxf keeps an open LINE open', () => {
    const { contours } = ok(fixture('line.dxf'));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(false);
    expect(contours[0].pts).toHaveLength(2);
  });

  it('importDxf chains slot.dxf lines and arcs into one closed contour', () => {
    const { contours } = ok(fixture('slot.dxf'));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    const b = bbox(contours);
    expect(b.maxX).toBeCloseTo(30, 1); // arc extremes sit within the 0.01mm chord error
    expect(b.maxY).toBeCloseTo(10, 6);
  });

  it('importDxf reads flange, washer and text fixtures', () => {
    expect(ok(fixture('flange.dxf')).contours).toHaveLength(6);
    expect(ok(fixture('washer.dxf')).contours).toHaveLength(2);
    const t = ok(fixture('text.dxf'));
    expect(t.contours).toHaveLength(3);
    expect(t.contours.every((c) => c.closed)).toBe(true);
  });

  it('importDxf honours LWPOLYLINE bulges (semicircle)', () => {
    // bulge 1 = semicircle of diameter 20 from (0,0) to (20,0), bulging to the right of travel
    const { contours } = ok(dxf([lwpoly([[0, 0, 1], [20, 0]], true)]));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    const b = bbox(contours);
    expect(b.maxX - b.minX).toBeCloseTo(20, 6);
    expect(b.maxY - b.minY).toBeCloseTo(10, 2);
  });

  it('importDxf flattens an ellipse within tolerance', () => {
    const e = `0\nELLIPSE\n8\n0\n10\n0\n20\n0\n11\n30\n21\n0\n40\n0.25\n41\n0\n42\n${2 * Math.PI}\n`;
    const { contours } = ok(dxf([e]));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    const b = bbox(contours);
    expect(b.maxX - b.minX).toBeCloseTo(60, 1);
    expect(b.maxY - b.minY).toBeCloseTo(15, 1);
    for (const p of contours[0].pts) {
      const cx = b.minX + 30;
      const cy = b.minY + 7.5;
      expect(Math.abs(((p.x - cx) / 30) ** 2 + ((p.y - cy) / 7.5) ** 2 - 1)).toBeLessThan(1e-6);
    }
  });

  it('importDxf samples a clamped spline and chains it closed with a line', () => {
    // quadratic Bezier (0,0)-(10,20)-(20,0), closed by a LINE
    const s =
      `0\nSPLINE\n8\n0\n70\n8\n71\n2\n72\n6\n73\n3\n` +
      [0, 0, 0, 1, 1, 1].map((k) => `40\n${k}\n`).join('') +
      [[0, 0], [10, 20], [20, 0]].map(([x, y]) => `10\n${x}\n20\n${y}\n30\n0\n`).join('');
    const { contours } = ok(dxf([s, line(20, 0, 0, 0)]));
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
    const b = bbox(contours);
    expect(b.maxY).toBeCloseTo(10, 6); // apex of the Bezier is y = 10
  });

  it('importDxf refuses a SPLINE that has only fit points', () => {
    const s =
      `0\nSPLINE\n8\n0\n70\n8\n71\n3\n72\n0\n73\n0\n74\n3\n` +
      [[0, 0], [10, 5], [20, 0]].map(([x, y]) => `11\n${x}\n21\n${y}\n31\n0\n`).join('');
    const r = importDxf(dxf([s]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('SPLINE');
  });

  it('importDxf expands INSERT with translation, rotation and scale', () => {
    const block =
      `0\nBLOCK\n8\n0\n2\nSQ\n70\n0\n10\n0\n20\n0\n${lwpoly([[0, 0], [10, 0], [10, 5], [0, 5]], true)}0\nENDBLK\n`;
    const ins = (x: number, y: number, rot: number, sx: number) =>
      `0\nINSERT\n8\n0\n2\nSQ\n10\n${x}\n20\n${y}\n41\n${sx}\n42\n${sx}\n50\n${rot}\n`;
    const r = ok(dxf([ins(100, 100, 90, 2)], { blocks: [block] }));
    expect(r.contours).toHaveLength(1);
    const b = bbox(r.contours);
    // 10x5 scaled x2 = 20x10, rotated 90 deg = 10 wide x 20 tall
    expect(b.maxX - b.minX).toBeCloseTo(10, 6);
    expect(b.maxY - b.minY).toBeCloseTo(20, 6);
  });

  it('importDxf refuses TEXT inside an inserted block', () => {
    const block = `0\nBLOCK\n8\n0\n2\nB\n70\n0\n10\n0\n20\n0\n${line(0, 0, 1, 1)}0\nTEXT\n8\n0\n0\nENDBLK\n`;
    const r = importDxf(dxf([`0\nINSERT\n8\n0\n2\nB\n10\n0\n20\n0\n`], { blocks: [block] }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('TEXT');
  });

  it('importDxf mirrors an ARC whose extrusion direction is -Z', () => {
    // quarter arc 0..90 about (10,0): (15,0)->(10,5); mirrored in X by extrusion -Z: (-15,0)->(-10,5)
    const a = `0\nARC\n8\n0\n10\n10\n20\n0\n40\n5\n50\n0\n51\n90\n210\n0\n220\n0\n230\n-1\n`;
    const { contours } = ok(dxf([a, line(-10, 5, -10, 0), line(-10, 0, -15, 0)]));
    // only closes if the arc really was mirrored
    expect(contours).toHaveLength(1);
    expect(contours[0].closed).toBe(true);
  });

  it('importDxf mirrors a CIRCLE whose extrusion direction is -Z', () => {
    const c = (z: number) => `0\nCIRCLE\n8\n0\n10\n50\n20\n0\n40\n5\n230\n${z}\n`;
    // plate square spans x 0..10 in output; the circle at x=50 (+Z) or x=-50 (-Z) sits 40 apart
    const plain = ok(dxf([c(1), lwpoly([[0, 0], [10, 0], [10, 10], [0, 10]], true)]));
    const flipped = ok(dxf([c(-1), lwpoly([[0, 0], [10, 0], [10, 10], [0, 10]], true)]));
    const cx = (r: { contours: Contour[] }) => {
      const circ = r.contours.find((k) => k.pts.length > 4) as Contour;
      const sq = r.contours.find((k) => k.pts.length === 4) as Contour;
      const b = bounds(circ.pts);
      const q = bounds(sq.pts);
      return (b.minX + b.maxX) / 2 - (q.minX + q.maxX) / 2;
    };
    expect(cx(plain)).toBeCloseTo(45, 1);
    expect(cx(flipped)).toBeCloseTo(-55, 1);
  });

  it('importDxf refuses a CIRCLE on a tilted plane', () => {
    const r = importDxf(dxf([`0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n5\n210\n1\n220\n0\n230\n0\n`]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('CIRCLE');
  });

  it('importDxf mirrors an INSERT whose extrusion direction is -Z', () => {
    const block = `0\nBLOCK\n8\n0\n2\nSQ\n70\n0\n10\n0\n20\n0\n${lwpoly([[0, 0], [10, 0], [10, 5], [0, 5]], true)}0\nENDBLK\n`;
    const ins = (z: number) => `0\nINSERT\n8\n0\n2\nSQ\n10\n30\n20\n0\n230\n${z}\n`;
    const marker = lwpoly([[0, 0], [1, 0], [1, 1], [0, 1]], true);
    const at = (z: number) => {
      const r = ok(dxf([marker, ins(z)], { blocks: [block] }));
      const sq = r.contours.find((k) => bounds(k.pts).maxX - bounds(k.pts).minX > 5) as Contour;
      return bounds(sq.pts).minX;
    };
    // +Z: square spans 30..40, marker 0..1 => square starts 30 from the bbox min
    expect(at(1)).toBeCloseTo(30, 6);
    // -Z: square spans -40..-30, so after normalising it is the left-most shape
    expect(at(-1)).toBeCloseTo(0, 6);
  });

  it('importDxf flattens a rational quarter-circle SPLINE within 0.01mm', () => {
    const r = 25;
    const w = Math.SQRT1_2;
    const s =
      `0\nSPLINE\n8\n0\n70\n12\n71\n2\n72\n6\n73\n3\n` +
      [0, 0, 0, 1, 1, 1].map((k) => `40\n${k}\n`).join('') +
      [1, w, 1].map((x) => `41\n${x}\n`).join('') +
      [[r, 0], [r, r], [0, r]].map(([x, y]) => `10\n${x}\n20\n${y}\n30\n0\n`).join('');
    const { contours } = ok(dxf([s]));
    expect(contours).toHaveLength(1);
    // arc (r,0)->(0,r) about the origin: bbox min is already (0,0), so normalising is a no-op
    const b = bbox(contours);
    expect(b.maxX).toBeCloseTo(r, 6);
    expect(b.maxY).toBeCloseTo(r, 6);
    for (const p of contours[0].pts) {
      expect(Math.abs(Math.hypot(p.x, p.y) - r)).toBeLessThanOrEqual(0.01);
    }
    expect(contours[0].pts.length).toBeGreaterThan(8);
  });

  it('importDxf errors on a file with no geometry', () => {
    const r = importDxf(dxf([]));
    expect(r.ok).toBe(false);
  });

  it('importDxf errors on garbage input', () => {
    expect(importDxf('this is not a dxf').ok).toBe(false);
  });
});

function fixtureWithText(): string {
  return dxf([line(0, 0, 10, 0), `0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n5\n1\nHELLO\n`]);
}
