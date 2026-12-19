import type { NestSettings } from '../types';
import type { NestItem } from './place';
import { runSearch } from './search';
import type { SearchProgress } from './search';

export type WorkerRequest = { items: NestItem[]; settings: NestSettings; seed: number; deadlineMs: number };
export type WorkerReply = { type: 'progress' | 'done'; progress: SearchProgress };

const ctx = self as unknown as {
  onmessage: ((e: { data: WorkerRequest }) => void) | null;
  postMessage(message: WorkerReply): void;
};

ctx.onmessage = (e) => {
  const { items, settings, seed, deadlineMs } = e.data;
  const final = runSearch(items, settings, {
    seed,
    deadlineMs,
    now: () => Date.now(),
    onImprove: (progress) => ctx.postMessage({ type: 'progress', progress }),
    shouldStop: () => false,
  });
  ctx.postMessage({ type: 'done', progress: final });
};
