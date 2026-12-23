import { describe, expect, it } from 'vitest';
import type { Contour, Instance, PartDef, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { importDxf } from '../../dxf/importDxf';
import { buildPartDef } from '../../geometry/classify';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import washerDxf from '../../__fixtures__/washer.dxf?raw';
import { validateLayout } from '../validate';
import type { Material } from '../validate';

const MATERIAL: Material = { number: 1, name: '3mm mild steel', kerfWidth: 1.5 };
const settings = DEFAULT_NEST_SETTINGS;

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
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
const ids = (problems: { instanceId: string }[]) => Array.from(new Set(problems.map((p) => p.instanceId))).sort();

describe('validateLayout', () => {
  it('validateLayout accepts a valid layout', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const v = validateLayout([plate], [inst('a', plate, 5, 5), inst('b', plate, 5, 110)], settings, MATERIAL);
    expect(v).toMatchObject({ ok: true, problems: [], warnings: [] });
  });

  it('validateLayout refuses without a material', () => {
    const plate = part('plate', contoursOf(plateDxf));
    for (const m of [null, { ...MATERIAL, kerfWidth: 0 }] as Material[]) {
      const v = validateLayout([plate], [inst('a', plate, 5, 5)], settings, m);
      expect(v.ok).toBe(false);
      expect(v.problems.map((p) => p.message)).toContain('select a material on the MATERIAL tab');
    }
  });

  it('validateLayout flags overlap and off-sheet', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const v = validateLayout(
      [plate],
      [inst('a', plate, 10, 10), inst('b', plate, 100, 50), inst('off', plate, 1100, 600), inst('ok', plate, 10, 900)],
      settings,
      MATERIAL,
    );
    expect(v.ok).toBe(false);
    expect(ids(v.problems.filter((p) => /overlap/.test(p.message)))).toEqual(['a', 'b']);
    expect(ids(v.problems.filter((p) => /sheet/.test(p.message)))).toEqual(['off']);
    expect(v.problems.some((p) => p.instanceId === 'ok')).toBe(false);
  });

  it('validateLayout flags parts closer than the part gap', () => {
    const plate = part('plate', contoursOf(plateDxf));
    const v = validateLayout([plate], [inst('a', plate, 5, 5), inst('b', plate, 5, 108)], settings, MATERIAL);
    expect(ids(v.problems.filter((p) => /part gap/.test(p.message)))).toEqual(['a', 'b']);
    expect(v.problems.some((p) => /overlap/.test(p.message))).toBe(false);
  });

  it('validateLayout allows a part inside a hole when it keeps the gap to the hole', () => {
    const flange = part('flange', contoursOf(flangeDxf));
    const washer = part('washer', contoursOf(washerDxf));
    const good = validateLayout(
      [flange, washer],
      [inst('f', flange, 10, 10), inst('w', washer, 55, 55)],
      settings,
      MATERIAL,
    );
    expect(good).toMatchObject({ ok: true, problems: [], warnings: [] });
    // 3 mm from the hole edge: inside the hole, but closer than the 5 mm gap
    const tight = validateLayout(
      [flange, washer],
      [inst('f', flange, 10, 10), inst('w', washer, 62, 55)],
      settings,
      MATERIAL,
    );
    expect(ids(tight.problems.filter((p) => /part gap/.test(p.message)))).toEqual(['f', 'w']);
  });

  it('validateLayout refuses a part placed over an island in a host hole', () => {
    // host 300 x 300 with a 200 x 200 hole and a 20 x 20 island in it; a 60 x 60 square over the island
    // keeps the gap to every host edge but the island would be cut through it
    const host = part('host', [
      { pts: rect(0, 0, 300, 300), closed: true },
      { pts: rect(50, 50, 250, 250), closed: true },
      { pts: rect(140, 140, 160, 160), closed: true },
    ]);
    const sq = part('square', [{ pts: rect(0, 0, 60, 60), closed: true }]);
    const v = validateLayout([host, sq], [inst('h', host, 100, 100), inst('s', sq, 220, 220)], settings, MATERIAL);
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ instanceId: 's', contourIndex: null, message: 'part overlaps another part' });
    expect(v.problems).toContainEqual({ instanceId: 'h', contourIndex: null, message: 'part overlaps another part' });
    // beside the island, clear of it, the same square is fine
    const ok = validateLayout([host, sq], [inst('h', host, 100, 100), inst('s', sq, 160, 160)], settings, MATERIAL);
    expect(ok).toMatchObject({ ok: true, problems: [], warnings: [] });
  });

  it('validateLayout warns about a slot narrower than kerf, which is cut on the line', () => {
    const p = part('slotted', [
      { pts: rect(0, 0, 50, 30), closed: true },
      { pts: rect(10, 14.5, 40, 15.5), closed: true },
    ]);
    const v = validateLayout([p], [inst('a', p, 10, 10)], settings, MATERIAL);
    expect(v.ok).toBe(true);
    expect(v.warnings).toContainEqual({
      instanceId: 'a',
      contourIndex: 1,
      message: 'narrower than the kerf in places: cut on the line instead',
    });
  });

  it('validateLayout refuses an inside-pierced outline narrower than kerf', () => {
    const p = { ...part('sliver', [{ pts: rect(0, 0, 50, 1), closed: true }]), pierce: 'inside' as const };
    const v = validateLayout([p], [inst('a', p, 10, 10)], settings, MATERIAL);
    expect(v.ok).toBe(false);
  });

  it('validateLayout passes cut plan warnings through without failing', () => {
    const hole: Pt[] = Array.from({ length: 90 }, (_, i) => ({
      x: 20 + Math.cos((2 * Math.PI * i) / 90),
      y: 20 + Math.sin((2 * Math.PI * i) / 90),
    }));
    const p = part('tiny-hole', [
      { pts: rect(0, 0, 40, 40), closed: true },
      { pts: hole, closed: true },
    ]);
    const v = validateLayout([p], [inst('a', p, 10, 10)], settings, MATERIAL);
    // too small for a lead-in: still valid, but warned
    expect(v.ok).toBe(true);
    expect(v.warnings).toContainEqual({
      instanceId: 'a',
      contourIndex: 1,
      message: 'too small for a lead-in: pierces on the cut line',
    });
  });
});
