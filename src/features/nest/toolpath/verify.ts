import type { PlasmaToolpath } from '../../../store/types';
import { pointSegDistance } from '../geometry/polyline';
import type { NestSettings, Pt } from '../types';
import { originOffset } from './gcode';
import type { CutPlan } from './plan';

export type VerifyResult = { ok: true } | { ok: false; reasons: string[] };

/** mm, in output coordinates */
const TOLERANCE_MM = 0.05;
const MM_PER_INCH = 25.4;

/** Steps of the densified interpreted polyline, and how far back a match may slip (noise at vertices). */
const STEP_MM = TOLERANCE_MM;
const BACK_SLACK_MM = 2 * TOLERANCE_MM;

/** Where `p` falls along segment a-b, as a distance from a, and how far it is off the segment. */
function project(p: Pt, a: Pt, b: Pt): { along: number; dist: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (len * len)));
  return { along: t * len, dist: pointSegDistance(p, a, b) };
}

/** Interpreted polyline cut into steps of at most STEP_MM, so a chord cannot hide between vertices. */
function densify(line: Pt[]): Pt[] {
  const out: Pt[] = line.length ? [line[0]] : [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_MM));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/**
 * Walks the interpreted cut along the plan: every point must be on the plan at a position that
 * never goes back (beyond noise slack), and the walk must reach the plan's end, so every plan
 * vertex is visited in order. Returns the first failure, or null.
 */
function orderedMiss(actual: Pt[], plan: Pt[]): { kind: string; at: Pt } | null {
  const start: number[] = [0];
  for (let i = 1; i < plan.length; i++) {
    start.push(start[i - 1] + Math.hypot(plan[i].x - plan[i - 1].x, plan[i].y - plan[i - 1].y));
  }
  const total = start[start.length - 1] ?? 0;
  const points = densify(actual);
  let pos = 0;
  let first = 0;
  for (const q of points) {
    // segments wholly behind the allowed slack can never match again
    while (first + 1 < plan.length - 1 && start[first + 1] < pos - BACK_SLACK_MM) first++;
    let best = Infinity;
    for (let j = first; j + 1 < plan.length && start[j] <= pos + 1; j++) {
      const { along, dist } = project(q, plan[j], plan[j + 1]);
      const s = start[j] + along;
      if (dist <= TOLERANCE_MM && s >= pos - BACK_SLACK_MM && s < best) best = s;
    }
    if (best === Infinity) return { kind: 'leaves the layout path or cuts it out of order', at: q };
    pos = Math.max(pos, best);
  }
  if (!(pos >= total - TOLERANCE_MM)) {
    return { kind: 'stops short of the layout path end', at: points[points.length - 1] ?? plan[0] };
  }
  return null;
}

/**
 * The interpreted toolpath holds machine coordinates (rotate(program + g92) + g5x, in the
 * payload's units); this undoes that and returns program coordinates in mm.
 */
function programFrame(tp: PlasmaToolpath) {
  const unit = tp.units === 'inch' ? MM_PER_INCH : 1;
  const g5x = tp.offsets?.g5x ?? [0, 0, 0];
  const g92 = tp.offsets?.g92 ?? [0, 0, 0];
  const rad = (-(tp.offsets?.rotationXY ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return (at: number[]): Pt => {
    const dx = at[0] - (g5x[0] ?? 0);
    const dy = at[1] - (g5x[1] ?? 0);
    return {
      x: (dx * cos - dy * sin - (g92[0] ?? 0)) * unit,
      y: (dx * sin + dy * cos - (g92[1] ?? 0)) * unit,
    };
  };
}

/** Torch-on feeds, split wherever the torch goes off (or any other move comes between them). */
function interpretedCuts(tp: PlasmaToolpath, toProgram: (at: number[]) => Pt): Pt[][] {
  const cuts: Pt[][] = [];
  let open: Pt[] | null = null;
  for (const seg of tp.segments) {
    if (seg.kind === 'feed' && seg.torch) {
      const pts = seg.pts.map(toProgram);
      if (!open) {
        open = pts;
        cuts.push(open);
      } else {
        // a segment starts at the previous move's end; skip that repeated point
        open.push(...pts.slice(1));
      }
    } else {
      open = null;
    }
  }
  return cuts;
}

export function verifyToolpath(plan: CutPlan, settings: NestSettings, interpreted: PlasmaToolpath): VerifyResult {
  if (interpreted.truncated) return { ok: false, reasons: ['preview truncated; job too large to verify'] };

  const toProgram = programFrame(interpreted);
  const cuts = interpretedCuts(interpreted, toProgram);
  const reasons: string[] = [];
  for (const seg of interpreted.segments) {
    if (seg.kind !== 'rapid' || !seg.torch) continue;
    const pts = seg.pts.map(toProgram);
    let travel = 0;
    for (let i = 1; i < pts.length; i++) travel += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (travel > TOLERANCE_MM) reasons.push(`torch on during rapid at line ${seg.line}`);
  }
  const pierces = (interpreted.pierces ?? []).map((p) => toProgram(p.at));

  if (cuts.length !== plan.cuts.length) {
    reasons.push(`program has ${cuts.length} cuts, layout has ${plan.cuts.length}`);
    return { ok: false, reasons };
  }
  if (pierces.length !== plan.cuts.length) {
    reasons.push(`program has ${pierces.length} pierces, layout has ${plan.cuts.length}`);
    return { ok: false, reasons };
  }

  const o = originOffset(settings);
  const out = (p: Pt): Pt => ({ x: p.x - o.x, y: p.y - o.y });
  plan.cuts.forEach((cut, i) => {
    const pierce = out(cut.pierce);
    const planned = [pierce, ...cut.path.map(out)];
    const actual = cuts[i];

    const moved = Math.hypot(pierces[i].x - pierce.x, pierces[i].y - pierce.y);
    if (!(moved <= TOLERANCE_MM)) {
      reasons.push(`cut ${i + 1}: pierce is ${moved.toFixed(3)} mm from the layout`);
    }
    const miss = orderedMiss(actual, planned);
    if (miss) {
      reasons.push(
        `cut ${i + 1}: program ${miss.kind} at X${miss.at.x.toFixed(3)} Y${miss.at.y.toFixed(3)}`,
      );
    }
  });
  return reasons.length ? { ok: false, reasons } : { ok: true };
}
