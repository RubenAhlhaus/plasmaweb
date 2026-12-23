import type { NestSettings, Pt } from '../types';
import type { Cut, PlanProblem } from '../toolpath/plan';
import { originOffset } from '../toolpath/gcode';

/**
 * The machine's X/Y soft limits and the active work offset (G5x), all in mm. The nest program starts with
 * G92.1, so G92 offsets don't apply; XY rotation (G10 L2 R) isn't in the status snapshot and is taken as 0.
 */
export type MachineTravel = { minX: number; maxX: number; minY: number; maxY: number; offsetX: number; offsetY: number };

export const OUT_OF_TRAVEL = 'goes past the machine soft limits at the current work zero';

/** Float slack, mm: a cut that ends exactly on a limit is fine. */
const EPS_MM = 1e-6;
const MM_PER_INCH = 25.4;

type AxisLimits = { min_position_limit?: unknown; max_position_limit?: unknown } | null | undefined;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Travel from the LinuxCNC status: `axes` is linuxcnc.stat.axis (index 0 = X, 1 = Y), `g5xOffset` is
 * stat.g5x_offset, both in machine units; `linearUnits` is the INI [TRAJ] LINEAR_UNITS. Null when anything
 * is missing (not connected yet), so the check is skipped rather than guessed.
 */
export function travelFromStatus(
  axes: readonly AxisLimits[] | undefined,
  g5xOffset: readonly unknown[] | undefined,
  linearUnits: string | null | undefined,
): MachineTravel | null {
  const x = axes?.[0];
  const y = axes?.[1];
  const ox = g5xOffset?.[0];
  const oy = g5xOffset?.[1];
  const values = [x?.min_position_limit, x?.max_position_limit, y?.min_position_limit, y?.max_position_limit, ox, oy];
  if (!values.every(finite)) return null;
  const [minX, maxX, minY, maxY, offsetX, offsetY] = values as number[];
  if (!(maxX > minX) || !(maxY > minY)) return null;
  const unit = /^\s*(inch|inches|in|imperial)\s*$/i.test(linearUnits ?? '') ? MM_PER_INCH : 1;
  return {
    minX: minX * unit,
    maxX: maxX * unit,
    minY: minY * unit,
    maxY: maxY * unit,
    offsetX: offsetX * unit,
    offsetY: offsetY * unit,
  };
}

/**
 * The part of the sheet the torch can reach at the current work zero, in sheet coordinates (may extend past
 * the sheet or miss it). Program = sheet - origin corner, machine = program + work offset.
 */
export function reachableArea(settings: NestSettings, travel: MachineTravel) {
  const o = originOffset(settings);
  return {
    minX: travel.minX - travel.offsetX + o.x,
    maxX: travel.maxX - travel.offsetX + o.x,
    minY: travel.minY - travel.offsetY + o.y,
    maxY: travel.maxY - travel.offsetY + o.y,
  };
}

/** One problem per contour whose cut (pierce, lead-in and path) or drawn outline leaves the reachable area. */
export function travelProblems(
  cuts: readonly Cut[],
  outlines: readonly { instanceId: string; contours: Pt[][] }[],
  settings: NestSettings,
  travel: MachineTravel,
): PlanProblem[] {
  const area = reachableArea(settings, travel);
  const outside = (p: Pt) =>
    p.x < area.minX - EPS_MM || p.x > area.maxX + EPS_MM || p.y < area.minY - EPS_MM || p.y > area.maxY + EPS_MM;
  const out: PlanProblem[] = [];
  const seen = new Set<string>();
  const add = (instanceId: string, contourIndex: number) => {
    const key = `${instanceId}|${contourIndex}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ instanceId, contourIndex, message: OUT_OF_TRAVEL });
  };
  for (const cut of cuts) {
    if (outside(cut.pierce) || cut.path.some(outside)) add(cut.instanceId, cut.contourIndex);
  }
  for (const o of outlines) {
    o.contours.forEach((pts, i) => {
      if (pts.some(outside)) add(o.instanceId, i);
    });
  }
  return out;
}
