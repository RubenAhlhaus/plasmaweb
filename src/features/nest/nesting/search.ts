import type { NestSettings } from '../types';
import { polygonArea } from '../geometry/clipper';
import { outerContourIndex } from './candidates';
import { placeSequence } from './place';
import type { NestItem, Placement } from './place';

export type SearchProgress = {
  best: { placements: Placement[]; unplaced: string[]; score: number };
  iterations: number;
  elapsedMs: number;
};

type Genome = { order: string[]; rot: Record<string, number> };
type Result = ReturnType<typeof placeSequence>;

const POPULATION = 10;
const TOURNAMENT = 3;
/** Share of the time limit spent on 90° rotations, then on 5° rotations; the rest refines the best by ±1°. */
const PHASE1_END = 0.4;
const PHASE2_END = 0.8;

/** Small seeded PRNG (mulberry32): same seed, same sequence. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const wrap = (deg: number) => ((deg % 360) + 360) % 360;
const keyOf = (g: Genome) => g.order.map((id) => `${id}@${g.rot[id]}`).join('|');

/** Order crossover: a slice of `a`'s order kept in place, the rest filled in `b`'s order. */
function crossover(a: Genome, b: Genome, rand: () => number): Genome {
  const n = a.order.length;
  let i = Math.floor(rand() * n);
  let j = Math.floor(rand() * n);
  if (i > j) [i, j] = [j, i];
  const slice = a.order.slice(i, j + 1);
  const taken = new Set(slice);
  const rest = b.order.filter((id) => !taken.has(id));
  const order = [...rest.slice(0, i), ...slice, ...rest.slice(i)];
  const rot: Record<string, number> = {};
  for (const id of order) rot[id] = rand() < 0.5 ? a.rot[id] : b.rot[id];
  return { order, rot };
}

/** Swaps two parts in the order, or gives one part a new rotation on the phase's step. */
function mutate(g: Genome, step: number, rand: () => number): Genome {
  const order = [...g.order];
  const rot = { ...g.rot };
  const n = order.length;
  if (n > 1 && rand() < 0.5) {
    const i = Math.floor(rand() * n);
    const j = (i + 1 + Math.floor(rand() * (n - 1))) % n;
    [order[i], order[j]] = [order[j], order[i]];
  } else {
    const id = order[Math.floor(rand() * n)];
    rot[id] =
      step < 90 && rand() < 0.5
        ? wrap(rot[id] + (rand() < 0.5 ? -step : step))
        : Math.floor(rand() * (360 / step)) * step;
  }
  return { order, rot };
}

/**
 * Genetic search over part order and rotation, starting from the parts by descending area at 0°. Keeps the
 * best layout found and reports each improvement. Stops after `deadlineMs` (measured with `now` from the
 * call) or when `shouldStop()` says so. Deterministic for a given seed and clock.
 */
export function runSearch(
  items: NestItem[],
  settings: NestSettings,
  opts: {
    seed: number;
    deadlineMs: number;
    now: () => number;
    onImprove: (p: SearchProgress) => void;
    shouldStop: () => boolean;
  },
): SearchProgress {
  const start = opts.now();
  const rand = mulberry32(opts.seed);
  const free = items.filter((it) => !it.locked);
  const area = new Map(
    free.map((it) => [it.id, Math.abs(polygonArea(it.part.contours[outerContourIndex(it.part)].pts))]),
  );
  const initial: Genome = {
    order: free.map((it) => it.id).sort((a, b) => (area.get(b) as number) - (area.get(a) as number)),
    rot: Object.fromEntries(free.map((it) => [it.id, 0])),
  };

  const memo = new Map<string, Result>();
  const first = placeSequence(items, initial.order, initial.rot, settings);
  memo.set(keyOf(initial), first);
  let iterations = 1;
  let elapsed = 0;
  let best = { genome: initial, result: first };
  const progress = (): SearchProgress => ({ best: best.result, iterations, elapsedMs: elapsed });
  const timeUp = () => {
    elapsed = opts.now() - start;
    return opts.shouldStop() || elapsed >= opts.deadlineMs;
  };
  const evaluate = (g: Genome): Result => {
    const key = keyOf(g);
    let r = memo.get(key);
    if (!r) {
      r = placeSequence(items, g.order, g.rot, settings);
      memo.set(key, r);
      iterations++;
      if (r.score < best.result.score) {
        best = { genome: g, result: r };
        opts.onImprove(progress());
      }
    }
    return r;
  };

  timeUp();
  opts.onImprove(progress());
  if (free.length === 0) return progress();

  let population: { genome: Genome; score: number }[] = [{ genome: initial, score: first.score }];
  while (population.length < POPULATION && !timeUp()) {
    const g = mutate(initial, 90, rand);
    population.push({ genome: g, score: evaluate(g).score });
  }
  const pick = () => {
    let winner = population[Math.floor(rand() * population.length)];
    for (let k = 1; k < TOURNAMENT; k++) {
      const c = population[Math.floor(rand() * population.length)];
      if (c.score < winner.score) winner = c;
    }
    return winner.genome;
  };

  while (!timeUp()) {
    const phase = elapsed / opts.deadlineMs;
    if (phase >= PHASE2_END) {
      const g = best.genome;
      const id = g.order[Math.floor(rand() * g.order.length)];
      evaluate({ order: g.order, rot: { ...g.rot, [id]: wrap(g.rot[id] + (rand() < 0.5 ? -1 : 1)) } });
      continue;
    }
    const step = phase < PHASE1_END ? 90 : 5;
    const ranked = [...population].sort((a, b) => a.score - b.score);
    const next = [ranked[0]];
    while (next.length < POPULATION && !timeUp()) {
      const child = mutate(crossover(pick(), pick(), rand), step, rand);
      next.push({ genome: child, score: evaluate(child).score });
    }
    population = next;
  }
  return progress();
}
