import type { Instance, NestSettings, PartDef, Pt } from '../types';
import { intersectionArea, pointInPolygon, polygonArea } from '../geometry/clipper';
import { edgeSetDistance, edgesOf, liesInside } from '../geometry/polyline';
import { bounds } from '../geometry/transform';
import { buildCutPlan, MISSING_PART } from '../toolpath/plan';
import type { Cut, PlanProblem } from '../toolpath/plan';
import { instanceOutline } from './nestStore';
import { travelProblems, type MachineTravel } from './travel';

export type Material = { number: number; name: string; kerfWidth: number } | null;
/**
 * `warnings` (see CutPlan) are shown but never make the layout invalid. `cuts` is the cut plan, so the screen
 * can show where each contour pierces; empty without a material.
 */
export type Validation = { ok: boolean; problems: PlanProblem[]; warnings: PlanProblem[]; cuts: Cut[] };

export const NO_MATERIAL = 'select a material on the MATERIAL tab';
export const OFF_SHEET = 'part is off the sheet or inside the part gap from its edge';
export const OVERLAP = 'part overlaps another part';
export const TOO_CLOSE = 'part is closer than the part gap to another part';
export const KERF_CLOSE = 'part is closer than the kerf width to another part';
export const NOTHING_TO_CUT = 'every part is disabled: nothing to cut';

/** Float slack for placements that sit exactly on a limit (e.g. a part placed at x = partGap). */
const EPS_MM = 1e-6;
/** Overlap below this (mm^2) is rounding, not overlap. */
const OVERLAP_EPS_MM2 = 1e-3;

type Placed = {
  inst: Instance;
  part: PartDef;
  contours: Pt[][];
  outer: Pt[];
  box: { minX: number; minY: number; maxX: number; maxY: number };
};

function outerIndex(part: PartDef): number {
  const i = part.contours.findIndex((c) => c.closed && c.depth === 0);
  if (i >= 0) return i;
  let best = 0;
  part.contours.forEach((c, j) => {
    if (c.closed && Math.abs(polygonArea(c.pts)) > Math.abs(polygonArea(part.contours[best].pts))) best = j;
  });
  return best;
}

/** True when `inner`'s outline lies in a hole of `host` (the innermost host contour around it is a hole). */
function inHoleOf(inner: Placed, host: Placed): boolean {
  let best = -1;
  let bestArea = Infinity;
  host.part.contours.forEach((c, j) => {
    if (!c.closed) return;
    const area = Math.abs(polygonArea(host.contours[j]));
    if (area < bestArea && liesInside(inner.outer, host.contours[j])) {
      best = j;
      bestArea = area;
    }
  });
  return best >= 0 && host.part.contours[best].role === 'hole';
}

/**
 * Every reason the layout can't be sent. Part gap is measured between drawn outlines; a part sitting in
 * another's hole is measured against that part's contours instead. Kerf-dependent checks (narrow holes,
 * lead-ins) come from buildCutPlan and need a material. With `travel` (the machine's soft limits and work
 * offset), contours the torch can't reach are refused too. Disabled instances (already cut) are only
 * obstacles: enabled parts keep their gap from them, but nothing about the disabled ones themselves is checked.
 */
export function validateLayout(
  parts: PartDef[],
  instances: Instance[],
  settings: NestSettings,
  material: Material,
  travel: MachineTravel | null = null,
): Validation {
  const problems: PlanProblem[] = [];
  const seen = new Set<string>();
  const add = (p: PlanProblem) => {
    const key = `${p.instanceId}|${p.contourIndex}|${p.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    problems.push(p);
  };
  const kerf = material && material.kerfWidth > 0 ? material.kerfWidth : null;
  if (kerf === null) add({ instanceId: '', contourIndex: null, message: NO_MATERIAL });
  if (instances.length > 0 && instances.every((i) => i.disabled)) {
    add({ instanceId: '', contourIndex: null, message: NOTHING_TO_CUT });
  }

  const gap = settings.partGap;
  const placed: Placed[] = [];
  for (const inst of instances) {
    const part = parts.find((p) => p.id === inst.partId);
    if (!part) {
      // buildCutPlan reports this when it runs
      if (kerf === null) add({ instanceId: inst.id, contourIndex: null, message: MISSING_PART });
      continue;
    }
    const contours = instanceOutline(part, inst);
    const outer = contours[outerIndex(part)];
    const box = bounds(contours.flat());
    placed.push({ inst, part, contours, outer, box });
    if (inst.disabled) continue;
    if (
      box.minX < gap - EPS_MM ||
      box.minY < gap - EPS_MM ||
      box.maxX > settings.sheetWidth - gap + EPS_MM ||
      box.maxY > settings.sheetHeight - gap + EPS_MM
    ) {
      add({ instanceId: inst.id, contourIndex: null, message: OFF_SHEET });
    }
  }

  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      // two cut parts: whatever their spacing, it's already on the table
      if (a.inst.disabled && b.inst.disabled) continue;
      const need = Math.max(gap, kerf ?? 0);
      if (
        a.box.maxX + need <= b.box.minX ||
        b.box.maxX + need <= a.box.minX ||
        a.box.maxY + need <= b.box.minY ||
        b.box.maxY + need <= a.box.minY
      ) {
        continue;
      }
      let message: string | null = null;
      const nested = inHoleOf(b, a) ? [b, a] : inHoleOf(a, b) ? [a, b] : null;
      let d: number;
      if (nested) {
        const [inner, host] = nested;
        const hostEdges = host.part.contours.flatMap((c, k) => edgesOf(host.contours[k], c.closed));
        d = edgeSetDistance(edgesOf(inner.outer, true), hostEdges);
        // Clear of every host edge can still mean a host contour (an island in the hole) lies wholly under
        // the inner part, where it would be cut straight through it.
        if (d === 0 || host.contours.some((pts) => pts.some((p) => pointInPolygon(p, inner.outer) !== 0))) {
          message = OVERLAP;
        }
      } else {
        d = edgeSetDistance(edgesOf(a.outer, true), edgesOf(b.outer, true));
        if (d === 0 || intersectionArea([a.outer], [b.outer]) > OVERLAP_EPS_MM2) message = OVERLAP;
      }
      if (!message && d < gap - EPS_MM) message = TOO_CLOSE;
      if (!message && kerf !== null && d < kerf - EPS_MM) message = KERF_CLOSE;
      if (message) {
        if (!a.inst.disabled) add({ instanceId: a.inst.id, contourIndex: null, message });
        if (!b.inst.disabled) add({ instanceId: b.inst.id, contourIndex: null, message });
      }
    }
  }

  let warnings: PlanProblem[] = [];
  let cuts: Cut[] = [];
  if (kerf !== null) {
    const plan = buildCutPlan(parts, instances, settings, kerf);
    for (const p of plan.problems) add(p);
    warnings = plan.warnings;
    cuts = plan.cuts;
  }
  if (travel) {
    const outlines = placed
      .filter((p) => !p.inst.disabled)
      .map((p) => ({ instanceId: p.inst.id, contours: p.contours }));
    for (const p of travelProblems(cuts, outlines, settings, travel)) add(p);
  }

  return { ok: problems.length === 0, problems, warnings, cuts };
}
