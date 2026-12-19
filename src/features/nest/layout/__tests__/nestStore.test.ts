import { beforeEach, describe, expect, it } from 'vitest';
import { instanceOutline, useNestStore } from '../nestStore';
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

  it('instanceOutline rotates about the bbox centre', () => {
    const part = square();
    const out = instanceOutline(part, { id: 'i', partId: 'p1', x: 100, y: 50, rot: 90, locked: false });
    // centre (110,55); (0,0)->(100,50) rotates to (115,45)
    expect(out[0][0].x).toBeCloseTo(115);
    expect(out[0][0].y).toBeCloseTo(45);
  });
});
