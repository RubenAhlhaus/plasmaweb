import { beforeEach, describe, expect, it } from 'vitest';
import { instanceOutline, instancePoint, partLocalPoint, useNestStore } from '../nestStore';
import type { PartDef } from '../../types';

const square = (id = 'p1'): PartDef => ({
  id,
  name: 'sq',
  contours: [
    {
      pts: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 0, y: 10 },
      ],
      closed: true,
      depth: 0,
      role: 'outline',
      defaultPierce: 'outside',
    },
  ],
  pierce: null,
  contourPierce: {},
});

describe('nestStore', () => {
  beforeEach(() => useNestStore.getState().reset());

  it('addPart places the instance at partGap', () => {
    const id = useNestStore.getState().addPart(square());
    const i = useNestStore.getState().instances.find((x) => x.id === id);
    expect([i?.x, i?.y]).toEqual([5, 5]);
  });

  it('rotate snaps to 5 degree steps', () => {
    const s = useNestStore.getState();
    const id = s.addPart(square());
    s.rotate(id, 7);
    expect(useNestStore.getState().instances[0].rot).toBe(5);
  });

  it('rotates a quarter turn in one step, twice for 180 degrees', () => {
    const s = useNestStore.getState();
    const id = s.addPart(square());
    s.rotate(id, -90);
    expect(useNestStore.getState().instances[0].rot).toBe(270);
    s.rotate(id, -90);
    expect(useNestStore.getState().instances[0].rot).toBe(180);
  });

  it('setPartScale scales every copy about its bottom-left corner, relative to the DXF', () => {
    const s = useNestStore.getState();
    const a = s.addPart(square());
    s.duplicate(a);
    s.setPartScale('p1', 1.5);
    let st = useNestStore.getState();
    expect(st.parts[0].scale).toBe(1.5);
    expect(st.parts[0].contours[0].pts[2]).toEqual({ x: 30, y: 15 });
    for (const inst of st.instances) {
      const out = instanceOutline(st.parts[0], inst)[0];
      expect(out[0]).toEqual({ x: inst.x, y: inst.y });
    }
    // relative to the DXF, not compounding: 50% of the drawing is 10 x 5
    s.setPartScale('p1', 0.5);
    st = useNestStore.getState();
    expect(st.parts[0].contours[0].pts[2].x).toBeCloseTo(10);
    expect(st.parts[0].contours[0].pts[2].y).toBeCloseTo(5);
    expect(st.dirty).toBe(true);
  });

  it('setPartScale ignores nonsense and clamps to the limits', () => {
    const s = useNestStore.getState();
    s.addPart(square());
    s.setPartScale('p1', Number.NaN);
    expect(useNestStore.getState().parts[0].scale).toBeUndefined();
    s.setPartScale('p1', 1000);
    expect(useNestStore.getState().parts[0].scale).toBe(100);
  });

  it('pierce points are set, cleared and reset per part, and scale with it', () => {
    const s = useNestStore.getState();
    s.addPart(square());
    s.setPiercePoint('p1', 0, { x: 10, y: 0 });
    expect(useNestStore.getState().parts[0].pierceAt).toEqual({ 0: { x: 10, y: 0 } });
    s.setPartScale('p1', 2);
    expect(useNestStore.getState().parts[0].pierceAt).toEqual({ 0: { x: 20, y: 0 } });
    s.setPiercePoint('p1', 0, null);
    expect(useNestStore.getState().parts[0].pierceAt).toEqual({});
    s.setPiercePoint('p1', 0, { x: 5, y: 0 });
    s.clearPiercePoints('p1');
    expect(useNestStore.getState().parts[0].pierceAt).toEqual({});
  });

  it('partLocalPoint undoes instancePoint at any rotation', () => {
    const p = square();
    for (const rot of [0, 35, 90, 270]) {
      const inst = { id: 'i', partId: 'p1', x: 100, y: 50, rot, locked: false };
      const back = partLocalPoint(p, inst, instancePoint(p, inst, { x: 7, y: 3 }));
      expect(back.x).toBeCloseTo(7);
      expect(back.y).toBeCloseTo(3);
    }
  });

  it('duplicate creates a new instance of the same part', () => {
    const s = useNestStore.getState();
    const id = s.addPart(square());
    const id2 = s.duplicate(id);
    const { instances } = useNestStore.getState();
    expect(instances).toHaveLength(2);
    expect(id2).not.toBe(id);
    expect(instances[1].partId).toBe('p1');
    expect(instances[1].x).toBe(5 + 5 + 20);
  });

  it('removing the last instance keeps the part definition until reset', () => {
    const s = useNestStore.getState();
    const id = s.addPart(square());
    s.remove(id);
    expect(useNestStore.getState().instances).toHaveLength(0);
    expect(useNestStore.getState().parts).toHaveLength(1);
    s.reset();
    expect(useNestStore.getState().parts).toHaveLength(0);
  });

  it('every layout edit marks the layout dirty; selecting, load and reset do not', () => {
    const s = useNestStore.getState();
    expect(useNestStore.getState().dirty).toBe(false);
    const edits: Array<(id: string) => void> = [
      (id) => s.duplicate(id),
      (id) => s.rotate(id, 5),
      (id) => s.setRotation(id, 10),
      (id) => s.move(id, 50, 50),
      (id) => s.toggleLock(id),
      () => s.setPartPierce('p1', 'line'),
      () => s.setContourPierce('p1', 0, 'inside'),
      (id) => s.applyArrangement([{ id, x: 20, y: 20, rot: 0 }]),
      (id) => s.remove(id),
    ];
    for (const edit of edits) {
      s.reset();
      const id = s.addPart(square());
      expect(useNestStore.getState().dirty).toBe(true);
      useNestStore.setState({ dirty: false });
      edit(id);
      expect(useNestStore.getState().dirty, edit.toString()).toBe(true);
    }
    useNestStore.setState({ dirty: false });
    s.select(null);
    expect(useNestStore.getState().dirty).toBe(false);
    s.addPart(square());
    s.load({ version: 1, name: 'x', settings: s.settings, parts: [square()], instances: [] });
    expect(useNestStore.getState().dirty).toBe(false);
    s.addPart(square());
    s.reset();
    expect(useNestStore.getState().dirty).toBe(false);
  });

  it('instanceOutline rotates about the bbox centre', () => {
    const part = square();
    const out = instanceOutline(part, { id: 'i', partId: 'p1', x: 100, y: 50, rot: 90, locked: false });
    // centre (110,55); (0,0)->(100,50) rotates to (115,45)
    expect(out[0][0].x).toBeCloseTo(115);
    expect(out[0][0].y).toBeCloseTo(45);
  });
});
