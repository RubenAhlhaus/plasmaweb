import type { PlasmaToolpath } from '../../../store/types';
import { pointSegDistance } from '../geometry/polyline';
import type { NestSettings, Pt } from '../types';
import { originOffset } from './gcode';
import type { CutPlan } from './plan';

export type VerifyResult = { ok: true } | { ok: false; reasons: string[] };

/** mm, in output coordinates */
const TOLERANCE_MM = 0.05;
const MM_PER_INCH = 25.4;

function distanceToPolyline(p: Pt, line: Pt[]): number {
  if (line.length === 0) return Infinity;
  if (line.length === 1) return Math.hypot(p.x - line[0].x, p.y - line[0].y);
  let best = Infinity;
  for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, pointSegDistance(p, line[i], line[i + 1]));
  return best;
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
  const pierces = (interpreted.pierces ?? []).map((p) => toProgram(p.at));
  const reasons: string[] = [];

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
    let worst = 0;
    for (const p of actual) worst = Math.max(worst, distanceToPolyline(p, planned));
    if (!(worst <= TOLERANCE_MM)) {
      reasons.push(`cut ${i + 1}: program leaves the layout path by ${worst.toFixed(3)} mm`);
    }
    worst = 0;
    for (const p of planned) worst = Math.max(worst, distanceToPolyline(p, actual));
    if (!(worst <= TOLERANCE_MM)) {
      reasons.push(`cut ${i + 1}: layout path is missed by ${worst.toFixed(3)} mm`);
    }
  });
  return reasons.length ? { ok: false, reasons } : { ok: true };
}
