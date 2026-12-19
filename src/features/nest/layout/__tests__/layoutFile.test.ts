import { describe, expect, it } from 'vitest';
import { parseLayout, serializeLayout } from '../layoutFile';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import type { PartDef } from '../../types';

const part: PartDef = {
  id: 'p1',
  name: 'sq',
  contours: [
    {
      pts: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
      ],
      closed: true,
      depth: 0,
      role: 'outline',
      defaultPierce: 'outside',
    },
  ],
  pierce: 'line',
  contourPierce: { 0: 'inside' },
};

describe('layoutFile', () => {
  it('serializeLayout/parseLayout round-trip is lossless', () => {
    const state = {
      name: 'job',
      parts: [part],
      instances: [{ id: 'i1', partId: 'p1', x: 5, y: 5, rot: 35, locked: true }],
    };
    const res = parseLayout(serializeLayout(state, DEFAULT_NEST_SETTINGS));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.file).toEqual({ version: 1, ...state, settings: DEFAULT_NEST_SETTINGS });
    }
  });

  it('parseLayout refuses version 2', () => {
    const res = parseLayout(JSON.stringify({ version: 2, name: 'x', settings: {}, parts: [], instances: [] }));
    expect(res.ok).toBe(false);
  });

  it('parseLayout refuses garbage', () => {
    expect(parseLayout('nope').ok).toBe(false);
  });
});
