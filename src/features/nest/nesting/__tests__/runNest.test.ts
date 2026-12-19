import { describe, expect, it } from 'vitest';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import type { NestSettings } from '../../types';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import { startNest } from '../runNest';
import type { SearchProgress } from '../search';
import { item, partFrom, problemsOf } from './helpers';

const plate = partFrom('plate', plateDxf);
const settings: NestSettings = { ...DEFAULT_NEST_SETTINGS, sheetWidth: 500, sheetHeight: 400, timeLimitS: 0.2 };
const items = [item('p1', plate), item('p2', plate)];

describe('startNest', () => {
  it('startNest resolves with a placement for two plates', async () => {
    const seen: SearchProgress[] = [];
    const run = startNest(items, settings, (p) => seen.push(p));
    const result = await run.done;
    expect(result.best.unplaced).toEqual([]);
    expect(result.best.placements.map((p) => p.id).sort()).toEqual(['p1', 'p2']);
    expect(problemsOf(items, result.best.placements, settings)).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1].best.score).toBe(result.best.score);
  });

  it('stop resolves done early with the best so far', async () => {
    const long: NestSettings = { ...settings, timeLimitS: 30 };
    const started = Date.now();
    const run = startNest(items, long, () => run.stop());
    const result = await run.done;
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.best.placements.length).toBe(2);
  });
});
