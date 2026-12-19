import { describe, expect, it } from 'vitest';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import type { NestSettings } from '../../types';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import washerDxf from '../../__fixtures__/washer.dxf?raw';
import { polygonArea } from '../../geometry/clipper';
import { placeSequence } from '../place';
import { runSearch } from '../search';
import type { SearchProgress } from '../search';
import { item, partFrom, problemsOf } from './helpers';

const plate = partFrom('plate', plateDxf);
const flange = partFrom('flange', flangeDxf);
const washer = partFrom('washer', washerDxf);
const settings: NestSettings = { ...DEFAULT_NEST_SETTINGS, sheetWidth: 500, sheetHeight: 400 };
const items = [
  item('w1', washer),
  item('p1', plate),
  item('f1', flange),
  item('p2', plate),
  item('w2', washer),
  item('f2', flange),
];

/** A clock that advances `step` ms every time it is read. */
const fakeClock = (step: number) => {
  let t = 1000;
  return () => (t += step);
};
const areaOf = (id: string) => {
  const part = items.filter((i) => i.id === id)[0].part;
  return Math.abs(polygonArea(part.contours.filter((c) => c.role === 'outline')[0].pts));
};

describe('runSearch', () => {
  it('never returns a worse score than the initial order', () => {
    const order = items
      .map((i) => i.id)
      .sort((a, b) => areaOf(b) - areaOf(a));
    const initial = placeSequence(items, order, Object.fromEntries(items.map((i) => [i.id, 0])), settings);
    const improvements: SearchProgress[] = [];
    const r = runSearch(items, settings, {
      seed: 1,
      deadlineMs: 400,
      now: fakeClock(10),
      onImprove: (p) => improvements.push(p),
      shouldStop: () => false,
    });
    expect(r.best.score).toBeLessThanOrEqual(initial.score);
    expect(improvements.length).toBeGreaterThan(0);
    expect(improvements[improvements.length - 1].best.score).toBe(r.best.score);
    expect(problemsOf(items, r.best.placements, settings)).toEqual([]);
  });

  it('stops at the deadline', () => {
    const r = runSearch(items, settings, {
      seed: 3,
      deadlineMs: 200,
      now: fakeClock(10),
      onImprove: () => undefined,
      shouldStop: () => false,
    });
    expect(r.elapsedMs).toBeGreaterThanOrEqual(200);
    expect(r.elapsedMs).toBeLessThan(240);
    expect(r.iterations).toBeGreaterThan(0);
    expect(r.iterations).toBeLessThan(25);
  });

  it('stops when asked', () => {
    let calls = 0;
    const r = runSearch(items, settings, {
      seed: 3,
      deadlineMs: 1e9,
      now: fakeClock(1),
      onImprove: () => undefined,
      shouldStop: () => ++calls > 5,
    });
    expect(r.iterations).toBeLessThanOrEqual(6);
  });

  it('is deterministic for a given seed and clock', () => {
    const go = () =>
      runSearch(items, settings, {
        seed: 7,
        deadlineMs: 300,
        now: fakeClock(10),
        onImprove: () => undefined,
        shouldStop: () => false,
      });
    expect(go()).toEqual(go());
  });
});
