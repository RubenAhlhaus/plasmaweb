import ClipperLib from 'clipper-lib';
import type { IntPoint, Path, Paths } from 'clipper-lib';
import type { Pt } from '../types';

export const CLIPPER_SCALE = 1000;
const ARC_TOLERANCE_MM = 0.01;

const toInt = (pts: Pt[]): Path =>
  pts.map((p) => ({ X: Math.round(p.x * CLIPPER_SCALE), Y: Math.round(p.y * CLIPPER_SCALE) }));
const toInts = (polys: Pt[][]): Paths => polys.map(toInt);
const fromInt = (path: Path): Pt[] =>
  path.map((p: IntPoint) => ({ x: p.X / CLIPPER_SCALE, y: p.Y / CLIPPER_SCALE }));
const fromInts = (paths: Paths): Pt[][] => paths.map(fromInt);

/** Signed area in mm^2, CCW positive (Y up). */
export function polygonArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * +delta grows, -delta shrinks. Round joins by default; miter joins (limit 2, squared beyond it) add no
 * vertices and never lie inside the round result.
 */
export function offsetPolygon(pts: Pt[], delta: number, join: 'round' | 'miter' = 'round'): Pt[][] {
  // Normalise to CCW so the sign of delta is independent of input winding.
  const ccw = polygonArea(pts) < 0 ? [...pts].reverse() : pts;
  const co = new ClipperLib.ClipperOffset(2, ARC_TOLERANCE_MM * CLIPPER_SCALE);
  const jt = join === 'miter' ? ClipperLib.JoinType.jtMiter : ClipperLib.JoinType.jtRound;
  co.AddPath(toInt(ccw), jt, ClipperLib.EndType.etClosedPolygon);
  const out: Paths = [];
  co.Execute(out, delta * CLIPPER_SCALE);
  return fromInts(out);
}

/**
 * Several rings offset together, windings kept as given (clipper's output convention: outers CCW, holes CW),
 * so holes shrink as their outer grows. Round joins.
 */
export function offsetPolygons(polys: Pt[][], delta: number): Pt[][] {
  const co = new ClipperLib.ClipperOffset(2, ARC_TOLERANCE_MM * CLIPPER_SCALE);
  co.AddPaths(toInts(polys), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out: Paths = [];
  co.Execute(out, delta * CLIPPER_SCALE);
  return fromInts(out);
}

/** An open polyline grown by `delta` on both sides, with round joins and ends. */
export function offsetPolyline(pts: Pt[], delta: number): Pt[][] {
  const co = new ClipperLib.ClipperOffset(2, ARC_TOLERANCE_MM * CLIPPER_SCALE);
  co.AddPath(toInt(pts), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenRound);
  const out: Paths = [];
  co.Execute(out, delta * CLIPPER_SCALE);
  return fromInts(out);
}

export function unionPolygons(polys: Pt[][]): Pt[][] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toInts(polys), ClipperLib.PolyType.ptSubject, true);
  const out: Paths = [];
  c.Execute(
    ClipperLib.ClipType.ctUnion,
    out,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return fromInts(out);
}

/** Polygons covered by `a` but not by `b` (non-zero fill). */
export function differencePolygons(a: Pt[][], b: Pt[][]): Pt[][] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toInts(a), ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(toInts(b), ClipperLib.PolyType.ptClip, true);
  const out: Paths = [];
  c.Execute(
    ClipperLib.ClipType.ctDifference,
    out,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return fromInts(out);
}

/** Total area (mm^2) of the intersection of two polygon sets. */
export function intersectionArea(a: Pt[][], b: Pt[][]): number {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toInts(a), ClipperLib.PolyType.ptSubject, true);
  c.AddPaths(toInts(b), ClipperLib.PolyType.ptClip, true);
  const out: Paths = [];
  c.Execute(
    ClipperLib.ClipType.ctIntersection,
    out,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  // Output holes are wound opposite to outers, so signed areas net correctly.
  return out.reduce((s, p) => s + polygonArea(fromInt(p)), 0);
}

/**
 * Clipper's Minkowski sum: the pattern swept along the path. For a closed path
 * this is the swept boundary (a frame, so a large path keeps its hole); take the
 * outer polygon when the filled sum is wanted.
 */
export function minkowskiSum(pattern: Pt[], path: Pt[], closed: boolean): Pt[][] {
  return fromInts(ClipperLib.Clipper.MinkowskiSum(toInt(pattern), toInt(path), closed));
}

/** -1 on edge, 0 outside, 1 inside. */
export function pointInPolygon(p: Pt, poly: Pt[]): -1 | 0 | 1 {
  const r = ClipperLib.Clipper.PointInPolygon(
    { X: Math.round(p.x * CLIPPER_SCALE), Y: Math.round(p.y * CLIPPER_SCALE) },
    toInt(poly),
  );
  return r === -1 ? -1 : r === 0 ? 0 : 1;
}
