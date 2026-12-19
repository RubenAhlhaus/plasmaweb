import type { NestSettings } from '../types';
import type { NestItem } from './place';
import { runSearch } from './search';
import type { SearchProgress } from './search';
import type { WorkerReply, WorkerRequest } from './nest.worker';

export type NestRun = { stop(): void; done: Promise<SearchProgress> };

/**
 * Starts an auto-arrange on every spare core (one worker per core, each with its own seed), or on a single
 * in-thread search where Workers don't exist. `onProgress` fires with the best layout across all workers each
 * time it improves. `stop()` ends the search and resolves `done` with the best layout so far.
 */
export function startNest(
  items: NestItem[],
  settings: NestSettings,
  onProgress: (p: SearchProgress) => void,
): NestRun {
  const deadlineMs = settings.timeLimitS * 1000;
  let best: SearchProgress | null = null;
  let finish: (p: SearchProgress) => void = () => undefined;
  const done = new Promise<SearchProgress>((resolve) => {
    finish = resolve;
  });
  /** Nothing reported yet: every movable part is unplaced. */
  const empty = (): SearchProgress => ({
    best: { placements: [], unplaced: items.filter((it) => !it.locked).map((it) => it.id), score: Infinity },
    iterations: 0,
    elapsedMs: 0,
  });
  const offer = (p: SearchProgress) => {
    if (best === null || p.best.score < best.best.score) {
      best = p;
      onProgress(p);
    }
  };

  if (typeof Worker === 'undefined') {
    let stopped = false;
    setTimeout(() => {
      const final = runSearch(items, settings, {
        seed: 1,
        deadlineMs,
        now: () => Date.now(),
        onImprove: offer,
        shouldStop: () => stopped,
      });
      offer(final);
      finish(best || final);
    }, 0);
    return {
      stop() {
        stopped = true;
      },
      done,
    };
  }

  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  const count = Math.max(1, cores - 1);
  const workers: Worker[] = [];
  let remaining = count;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    workers.forEach((w) => w.terminate());
    finish(best || empty());
  };

  for (let i = 0; i < count; i++) {
    const worker = new Worker(new URL('./nest.worker.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = (e: MessageEvent<WorkerReply>) => {
      if (ended) return;
      offer(e.data.progress);
      if (e.data.type === 'done' && --remaining === 0) end();
    };
    worker.onerror = () => {
      if (ended) return;
      if (--remaining === 0) end();
    };
    const request: WorkerRequest = { items, settings, seed: i + 1, deadlineMs };
    worker.postMessage(request);
  }

  return { stop: end, done };
}
