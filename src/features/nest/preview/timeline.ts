import type { PlasmaToolpath } from '../../../store/types';

/** Seconds the torch height probe takes before each pierce. */
export const PROBE_S = 3;

export type Timeline = {
  totalS: number;
  /** When the torch arrives at each pierce and fires, in cut order (seconds from start). */
  pierceTimes: number[];
  at(t: number): { x: number; y: number; torch: boolean; cutIndex: number | null };
};

type Phase = {
  t0: number;
  t1: number;
  from: number[];
  to: number[];
  torch: boolean;
  cutIndex: number | null;
};

export function buildTimeline(
  tp: PlasmaToolpath,
  opts: { rapidMmPerS: number; cutMmPerMin: number; pierceDelayS: number; probeS?: number },
): Timeline {
  const probeS = opts.probeS ?? PROBE_S;
  const unit = tp.units === 'inch' ? 25.4 : 1;
  const cutMmPerS = opts.cutMmPerMin / 60;
  const phases: Phase[] = [];
  const pierceTimes: number[] = [];
  let t = 0;
  let cuts = 0;
  let cutIndex: number | null = null;
  let last: number[] = [0, 0];

  for (const seg of tp.segments) {
    const cutting = seg.kind === 'feed' && !!seg.torch;
    if (cutting && cutIndex === null) {
      cutIndex = cuts++;
      const hold = opts.pierceDelayS + probeS;
      pierceTimes.push(t);
      phases.push({ t0: t, t1: t + hold, from: last, to: last, torch: true, cutIndex });
      t += hold;
    } else if (!cutting) {
      cutIndex = null;
    }
    const speed = cutting ? cutMmPerS : opts.rapidMmPerS;
    for (const p of seg.pts) {
      const len = Math.hypot(p[0] - last[0], p[1] - last[1]) * unit;
      if (len > 0) {
        const dt = len / speed;
        phases.push({ t0: t, t1: t + dt, from: last, to: p, torch: cutting, cutIndex });
        t += dt;
      }
      last = p;
    }
  }

  const start = phases.length ? phases[0].from : [0, 0];
  return {
    totalS: t,
    pierceTimes,
    at(time: number) {
      const c = Math.min(Math.max(Number.isFinite(time) ? time : 0, 0), t);
      if (!phases.length) return { x: start[0], y: start[1], torch: false, cutIndex: null };
      // last phase that has started by c (the first one when c is 0)
      let lo = 0;
      let hi = phases.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (phases[mid].t0 <= c) lo = mid;
        else hi = mid - 1;
      }
      const ph = phases[lo];
      const f = ph.t1 > ph.t0 ? Math.min(1, (c - ph.t0) / (ph.t1 - ph.t0)) : 1;
      return {
        x: ph.from[0] + (ph.to[0] - ph.from[0]) * f,
        y: ph.from[1] + (ph.to[1] - ph.from[1]) * f,
        torch: ph.torch,
        cutIndex: ph.cutIndex,
      };
    },
  };
}
