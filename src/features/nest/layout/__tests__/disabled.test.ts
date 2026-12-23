import { beforeEach, describe, expect, it } from 'vitest';
import type { Instance, PartDef, Pt } from '../../types';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import { buildPartDef } from '../../geometry/classify';
import { buildCutPlan } from '../../toolpath/plan';
import { generateGcode } from '../../toolpath/gcode';
import { parseLayout } from '../layoutFile';
import { useNestStore } from '../nestStore';
import { NOTHING_TO_CUT, OVERLAP, TOO_CLOSE, validateLayout } from '../validate';

const settings = DEFAULT_NEST_SETTINGS;
const MATERIAL = { number: 1, name: '3mm mild steel', kerfWidth: 1.5 };
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];
function plate(): PartDef {
  const r = buildPartDef('plate', [
    { pts: rect(0, 0, 100, 100), closed: true },
    { pts: rect(40, 40, 60, 60), closed: true },
  ]);
  if (!r.ok) throw new Error(r.error);
  return r.part;
}
const inst = (id: string, p: PartDef, x: number, y: number, disabled = false): Instance => ({
  id,
  partId: p.id,
  x,
  y,
  rot: 0,
  locked: false,
  disabled,
});

describe('disabled instances', () => {
  const p = plate();

  it('get no cuts, so the program only cuts the enabled parts', () => {
    const plan = buildCutPlan([p], [inst('cut', p, 10, 10, true), inst('next', p, 120, 10)], settings, 1.5);
    expect(plan.cuts.length).toBe(2);
    expect(plan.cuts.every((c) => c.instanceId === 'next')).toBe(true);
    const gcode = generateGcode(plan, settings, MATERIAL, 'next');
    expect(gcode.match(/M3 /g)?.length).toBe(2);
  });

  it("report nothing about themselves, even off the sheet or with a lead-in that doesn't fit", () => {
    const v = validateLayout([p], [inst('cut', p, -50, 10, true), inst('next', p, 120, 10)], settings, MATERIAL);
    expect(v.ok).toBe(true);
    expect(v.problems).toEqual([]);
    expect(v.warnings).toEqual([]);
  });

  it('are obstacles: an enabled part must keep its gap from them, and only it is flagged', () => {
    const over = validateLayout([p], [inst('cut', p, 10, 10, true), inst('next', p, 60, 10)], settings, MATERIAL);
    expect(over.ok).toBe(false);
    expect(over.problems).toEqual([{ instanceId: 'next', contourIndex: null, message: OVERLAP }]);
    const close = validateLayout([p], [inst('cut', p, 10, 10, true), inst('next', p, 112, 10)], settings, MATERIAL);
    expect(close.problems).toEqual([{ instanceId: 'next', contourIndex: null, message: TOO_CLOSE }]);
  });

  it('two disabled parts may sit as close as they were cut', () => {
    const v = validateLayout(
      [p],
      [inst('a', p, 10, 10, true), inst('b', p, 111, 10, true), inst('next', p, 300, 10)],
      settings,
      MATERIAL,
    );
    expect(v.ok).toBe(true);
  });

  it("an enabled part's lead-in keeps clear of a disabled part's cut", () => {
    // the enabled plate sits in the disabled frame's hole; its outline lead-in must stay off the frame's path
    const frame = buildPartDef('frame', [
      { pts: rect(0, 0, 300, 300), closed: true },
      { pts: rect(50, 50, 250, 250), closed: true },
    ]);
    if (!frame.ok) throw new Error(frame.error);
    const plan = buildCutPlan([frame.part, p], [inst('f', frame.part, 10, 10, true), inst('n', p, 110, 110)], settings, 1.5);
    expect(plan.cuts.every((c) => c.instanceId === 'n')).toBe(true);
    expect(plan.problems).toEqual([]);
  });

  it('refuse a layout where every part is disabled', () => {
    const v = validateLayout([p], [inst('a', p, 10, 10, true)], settings, MATERIAL);
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ instanceId: '', contourIndex: null, message: NOTHING_TO_CUT });
  });
});

describe('nestStore disabled instances', () => {
  beforeEach(() => useNestStore.getState().reset());

  it("can't be moved, rotated, locked, arranged or scaled", () => {
    const s = useNestStore.getState();
    const id = s.addPart(plate());
    const partId = useNestStore.getState().instances[0].partId;
    s.toggleDisabled(id);
    const before = useNestStore.getState().instances[0];
    expect(before.disabled).toBe(true);
    s.move(id, 300, 300);
    s.rotate(id, 90);
    s.setRotation(id, 45);
    s.toggleLock(id);
    s.applyArrangement([{ id, x: 500, y: 500, rot: 180 }]);
    s.setPartScale(partId, 2);
    const after = useNestStore.getState();
    expect(after.instances[0]).toEqual(before);
    expect(after.parts[0].scale ?? 1).toBe(1);
    s.toggleDisabled(id);
    s.move(id, 300, 300);
    expect(useNestStore.getState().instances[0]).toMatchObject({ x: 300, y: 300, disabled: false });
  });

  it('disables and enables every part at once; a copy of a disabled part starts enabled', () => {
    const s = useNestStore.getState();
    const a = s.addPart(plate());
    s.addPart(plate());
    s.setAllDisabled(true);
    expect(useNestStore.getState().instances.every((i) => i.disabled)).toBe(true);
    const copy = s.duplicate(a);
    expect(useNestStore.getState().instances.find((i) => i.id === copy)).toMatchObject({ disabled: false, locked: false });
    s.setAllDisabled(false);
    expect(useNestStore.getState().instances.some((i) => i.disabled)).toBe(false);
  });
});

describe('layout files', () => {
  const p = plate();
  const file = (instances: unknown[]) =>
    JSON.stringify({ version: 1, name: 'x', settings, parts: [p], instances });

  it('keep the disabled flag and accept files without it', () => {
    const on = parseLayout(file([inst('a', p, 10, 10, true)]));
    expect(on.ok && on.file.instances[0].disabled).toBe(true);
    const old = parseLayout(file([{ id: 'a', partId: p.id, x: 10, y: 10, rot: 0, locked: false }]));
    expect(old.ok).toBe(true);
  });

  it('refuse a malformed disabled flag', () => {
    expect(parseLayout(file([{ ...inst('a', p, 10, 10), disabled: 'yes' }])).ok).toBe(false);
  });
});
