import { describe, expect, it } from 'vitest';
import type { Instance, NestSettings, PartDef, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { buildPartDef } from '../../geometry/classify';
import { polygonArea } from '../../geometry/clipper';
import { buildCutPlan } from '../plan';
import { generateGcode, originOffset } from '../gcode';

const KERF = 1.5;
const MATERIAL = { number: 3, name: 'Mild steel (6mm)', kerfWidth: KERF };
const base: NestSettings = { ...DEFAULT_NEST_SETTINGS, leadIn: 4 };

function part(name: string, w: number, h: number): PartDef {
  const r = buildPartDef(name, [
    {
      pts: [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ],
      closed: true,
    },
  ]);
  if (!r.ok) throw new Error(r.error);
  return r.part;
}
const inst = (p: PartDef, x: number, y: number, rot = 0, id = 'a'): Instance => ({
  id,
  partId: p.id,
  x,
  y,
  rot,
  locked: false,
});
const gen = (parts: PartDef[], insts: Instance[], s: NestSettings) =>
  generateGcode(buildCutPlan(parts, insts, s, KERF), s, MATERIAL, 'My (test) layout');
const feedPts = (g: string): Pt[] =>
  g
    .split('\n')
    .filter((l) => l.startsWith('G1 '))
    .map((l) => {
      const m = /X(\S+) Y(\S+)/.exec(l);
      return { x: Number(m![1]), y: Number(m![2]) };
    });

describe('generateGcode', () => {
  const p = part('bar', 100, 20);

  it('never contains M190 or G41', () => {
    const g = gen([p], [inst(p, 50, 50)], base);
    expect(g).not.toMatch(/M190/);
    expect(g).not.toMatch(/G4[12]/);
  });

  it('starts with the preamble and ends with M2', () => {
    const lines = gen([p], [inst(p, 50, 50)], base).trimEnd().split('\n');
    expect(lines[0]).toBe('(plasmaweb nest: My [test] layout)');
    expect(lines[1]).toBe('(material 3 Mild steel [6mm] kerf 1.500 mm, origin bottom-left)');
    expect(lines[2]).toBe('G21 G40 G49 G80 G90 G92.1 G94 G97 G64 P0.05');
    expect(lines[3]).toBe('F#<_hal[plasmac.cut-feed-rate]>');
    expect(lines.slice(-2)).toEqual(['G0 X0 Y0', 'M2']);
  });

  it('one M3/M5 pair per cut', () => {
    const insts = [inst(p, 50, 50, 0, 'a'), inst(p, 50, 100, 0, 'b')];
    const plan = buildCutPlan([p], insts, base, KERF);
    const lines = generateGcode(plan, base, MATERIAL, 'x').split('\n');
    expect(plan.cuts.length).toBe(2);
    expect(lines.filter((l) => l === 'M3 $0 S1').length).toBe(plan.cuts.length);
    expect(lines.filter((l) => l === 'M5 $0').length).toBe(plan.cuts.length);
  });

  it('gcode for a rotated rectangle matches the rotated outline', () => {
    const pts = feedPts(gen([p], [inst(p, 50, 50, 90)], base));
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    expect(Math.abs(w - (20 + KERF))).toBeLessThan(0.1);
    expect(Math.abs(h - (100 + KERF))).toBeLessThan(0.1);
  });

  it('top-right origin shifts without mirroring', () => {
    const tr: NestSettings = { ...base, originCorner: 'top-right' };
    expect(originOffset(tr)).toEqual({ x: 1200, y: 1200 });
    const g = gen([p], [inst(p, 50, 50)], tr);
    const pts = feedPts(g);
    expect(pts.every((q) => q.x <= 0 && q.y <= 0)).toBe(true);
    expect(g).not.toMatch(/-0\.000/);
    const bl = feedPts(gen([p], [inst(p, 50, 50)], base));
    const sign = (a: Pt[]) => Math.sign(polygonArea(a));
    expect(sign(pts)).not.toBe(0);
    expect(sign(pts)).toBe(sign(bl));
    expect(pts.length).toBe(bl.length);
    pts.forEach((q, i) => {
      expect(Math.abs(q.x - (bl[i].x - 1200))).toBeLessThan(1e-9);
      expect(Math.abs(q.y - (bl[i].y - 1200))).toBeLessThan(1e-9);
    });
  });

  it('origin offsets for the other corners', () => {
    expect(originOffset({ ...base, originCorner: 'bottom-left' })).toEqual({ x: 0, y: 0 });
    expect(originOffset({ ...base, originCorner: 'bottom-right' })).toEqual({ x: 1200, y: 0 });
    expect(originOffset({ ...base, originCorner: 'top-left' })).toEqual({ x: 0, y: 1200 });
  });

  it('layoutName cannot inject lines', () => {
    const plan = buildCutPlan([p], [inst(p, 50, 50)], base, KERF);
    const clean = generateGcode(plan, base, MATERIAL, 'x').split('\n').length;
    const g = generateGcode(plan, base, MATERIAL, 'a)\nG0 X0\r\u0000b');
    expect(g.split('\n').length).toBe(clean);
    expect(g.split('\n')[0]).toBe('(plasmaweb nest: a] G0 X0 b)');
  });

  it('rejects an invalid origin corner', () => {
    const bad = { ...base, originCorner: 'x)\nG0 X0' as never };
    expect(() => gen([p], [inst(p, 50, 50)], bad)).toThrow();
    expect(() => originOffset(bad)).toThrow();
  });

  it('rejects a non-integer material number', () => {
    const plan = buildCutPlan([p], [inst(p, 50, 50)], base, KERF);
    for (const n of [1.5, NaN, Infinity, '3)\nG0' as never]) {
      expect(() => generateGcode(plan, base, { ...MATERIAL, number: n }, 'x')).toThrow();
    }
  });

  it('prints a value that rounds to -0.000 as 0.000', () => {
    const plan = {
      kerf: KERF,
      problems: [],
    warnings: [],
      cuts: [{ instanceId: 'a', contourIndex: 0, pierce: { x: -0.0001, y: 0 }, path: [{ x: 0, y: -0.0004 }], leadInLength: 1, shortened: false }],
    };
    const g = generateGcode(plan, base, MATERIAL, 'x');
    expect(g).toContain('G0 X0.000 Y0.000');
    expect(g).toContain('G1 X0.000 Y0.000');
    expect(g).not.toMatch(/-0\.000/);
  });
});
