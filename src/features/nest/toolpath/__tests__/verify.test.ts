import { describe, expect, it } from 'vitest';
import type { PlasmaToolpath } from '../../../../store/types';
import type { NestSettings, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { originOffset } from '../gcode';
import type { CutPlan } from '../plan';
import { verifyToolpath } from '../verify';

const settings: NestSettings = { ...DEFAULT_NEST_SETTINGS, originCorner: 'top-right', sheetWidth: 500, sheetHeight: 400 };

const square = (x: number, y: number, s: number): Pt[] => [
  { x: x + s / 2, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
  { x, y },
  { x: x + s / 2, y },
];
function cut(i: number, x: number, y: number) {
  const path = square(x, y, 50);
  return {
    instanceId: `i${i}`,
    contourIndex: 0,
    pierce: { x: x + 25, y: y - 4 },
    path,
    leadInLength: 4,
    shortened: false,
  };
}
const plan: CutPlan = { cuts: [cut(0, 100, 100), cut(1, 200, 100)], kerf: 1.5, problems: [], warnings: [] };

type Xform = { g5x?: number[]; g92?: number[]; rot?: number };
/** What LinuxCNC's Translated canon reports for the plan: rotate(program + g92) + g5x. */
function interpretedFrom(p: CutPlan, x: Xform = {}, tweak?: (cutIdx: number, pts: number[][]) => void): PlasmaToolpath {
  const o = originOffset(settings);
  const g5x = x.g5x ?? [0, 0, 0];
  const g92 = x.g92 ?? [0, 0, 0];
  const r = ((x.rot ?? 0) * Math.PI) / 180;
  const m = (q: Pt): number[] => {
    const px = q.x - o.x + g92[0];
    const py = q.y - o.y + g92[1];
    return [px * Math.cos(r) - py * Math.sin(r) + g5x[0], px * Math.sin(r) + py * Math.cos(r) + g5x[1], 0];
  };
  const segments: PlasmaToolpath['segments'] = [];
  const pierces: { line: number; at: number[] }[] = [];
  let line = 1;
  let pos = [0, 0, 0];
  p.cuts.forEach((c, i) => {
    const pierce = m(c.pierce);
    segments.push({ kind: 'rapid', line: line++, torch: false, pts: [pos, pierce] });
    pierces.push({ line: line, at: pierce });
    const pts = [pierce, ...c.path.map(m)];
    tweak?.(i, pts);
    for (let k = 1; k < pts.length; k++) segments.push({ kind: 'feed', line: line++, torch: true, pts: [pts[k - 1], pts[k]] });
    pos = pts[pts.length - 1];
    line++;
  });
  return {
    path: 'x.ngc',
    segments,
    extents: null,
    pierces,
    points: 0,
    truncated: false,
    units: 'mm',
    offsets: x.g5x || x.g92 || x.rot ? { g5x, g92, rotationXY: x.rot ?? 0 } : undefined,
  };
}

const failing = (tp: PlasmaToolpath) => {
  const r = verifyToolpath(plan, settings, tp);
  return r.ok ? [] : r.reasons;
};

describe('verifyToolpath', () => {
  it('verify passes for a toolpath built from the plan itself', () => {
    expect(verifyToolpath(plan, settings, interpretedFrom(plan))).toEqual({ ok: true });
  });

  it('verify fails when a cut is missing', () => {
    const r = verifyToolpath({ ...plan, cuts: plan.cuts.slice(0, 1) }, settings, interpretedFrom(plan));
    expect(r).toEqual({ ok: false, reasons: ['program has 2 cuts, layout has 1'] });
    const r2 = verifyToolpath(plan, settings, interpretedFrom({ ...plan, cuts: plan.cuts.slice(0, 1) }));
    expect(r2).toEqual({ ok: false, reasons: ['program has 1 cuts, layout has 2'] });
  });

  it('verify fails when a pierce moved by 0.1mm', () => {
    const tp = interpretedFrom(plan);
    const second = (tp.pierces ?? [])[1];
    second.at = [second.at[0] + 0.1, second.at[1], 0];
    const r = verifyToolpath(plan, settings, tp);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reasons[0]).toMatch(/cut 2: pierce/);
  });

  it('verify fails when one point deviates 0.1mm', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      if (i === 0) pts[2] = [pts[2][0] + 0.1, pts[2][1] + 0.1, 0];
    });
    const r = verifyToolpath(plan, settings, tp);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reasons.join('\n')).toMatch(/cut 1/);
  });

  it('verify tolerates sub-tolerance noise', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      pts[3] = [pts[3][0] + 0.02, pts[3][1] - 0.02, 0];
    });
    expect(verifyToolpath(plan, settings, tp)).toEqual({ ok: true });
  });

  it('verify fails a truncated preview', () => {
    const tp = { ...interpretedFrom(plan), truncated: true };
    expect(verifyToolpath(plan, settings, tp)).toEqual({
      ok: false,
      reasons: ['preview truncated; job too large to verify'],
    });
  });

  it('verify undoes a G54 offset', () => {
    const tp = interpretedFrom(plan, { g5x: [300, 25, 0] });
    expect(verifyToolpath(plan, settings, tp)).toEqual({ ok: true });
  });

  it('verify undoes G92 and a 90 degree XY rotation', () => {
    const tp = interpretedFrom(plan, { g5x: [300, 25, 0], g92: [5, -3, 0], rot: 90 });
    expect(verifyToolpath(plan, settings, tp)).toEqual({ ok: true });
  });

  it('verify fails when offsets are ignored by the program but the plan expects none', () => {
    const tp = interpretedFrom(plan, { g5x: [300, 25, 0] });
    delete tp.offsets;
    expect(verifyToolpath(plan, settings, tp).ok).toBe(false);
  });

  it('verify reads inch payloads', () => {
    const tp = interpretedFrom(plan);
    const inch = (a: number[]) => a.map((v) => v / 25.4);
    const scaled: PlasmaToolpath = {
      ...tp,
      units: 'inch',
      segments: tp.segments.map((s) => ({ ...s, pts: s.pts.map(inch) })),
      pierces: (tp.pierces ?? []).map((p) => ({ ...p, at: inch(p.at) })),
    };
    expect(verifyToolpath(plan, settings, scaled)).toEqual({ ok: true });
  });

  it('verify fails when the vertices are visited in a different order', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      if (i === 0) [pts[2], pts[3]] = [pts[3], pts[2]];
    });
    expect(failing(tp).join('\n')).toMatch(/cut 1/);
  });

  it('verify fails on an extra chord between two on-path points', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      // insert a jump from the first corner straight to the third corner
      if (i === 1) pts.splice(3, 0, pts[2], pts[4], pts[3]);
    });
    expect(failing(tp).join('\n')).toMatch(/cut 2/);
  });

  it('verify fails on a reversed contour', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      if (i === 0) pts.splice(1, pts.length - 1, ...pts.slice(1).reverse());
    });
    expect(failing(tp).join('\n')).toMatch(/cut 1/);
  });

  it('verify fails when the program stops short of the path end', () => {
    const tp = interpretedFrom(plan, {}, (i, pts) => {
      if (i === 0) pts.length = pts.length - 1;
    });
    expect(failing(tp).join('\n')).toMatch(/cut 1.*short/);
  });

  it('verify fails on a rapid with the torch on', () => {
    const tp = interpretedFrom(plan);
    tp.segments.push({ kind: 'rapid', line: 99, torch: true, pts: [[10, 10, 0], [300, 200, 0]] });
    expect(failing(tp)).toContain('torch on during rapid at line 99');
  });

  it('verify ignores a zero-travel rapid with the torch on', () => {
    const tp = interpretedFrom(plan);
    tp.segments.push({ kind: 'rapid', line: 99, torch: true, pts: [[10, 10, 0], [10, 10, 0]] });
    expect(verifyToolpath(plan, settings, tp)).toEqual({ ok: true });
  });
});
