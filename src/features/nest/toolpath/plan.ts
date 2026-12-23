import type { Instance, NestSettings, PartDef, PierceMode, Pt } from '../types';
import { differencePolygons, offsetPolygon, offsetPolygons, pointInPolygon, polygonArea } from '../geometry/clipper';
import { edgesOf, liesInside, pointSegDistance, segmentsIntersect, segSegDistance } from '../geometry/polyline';
import { bounds } from '../geometry/transform';
import { instanceOutline, instancePoint } from '../layout/nestStore';

/** path starts at the end of the lead-in; closed paths repeat their first point at the end. Sheet coordinates. */
export type Cut = {
  instanceId: string;
  contourIndex: number;
  pierce: Pt;
  path: Pt[];
  leadInLength: number;
  shortened: boolean;
};
/**
 * `regions`: sheet-coordinate areas the problem is about (material the kerf would lose), so the canvas can
 * point at them. Absent when the problem is the whole contour (contourIndex set) or the whole part.
 */
export type PlanProblem = { instanceId: string; contourIndex: number | null; message: string; regions?: Pt[][] };
/** `warnings` never block sending; they say where the cut is rougher than usual (NO_LEAD_IN). */
export type CutPlan = { cuts: Cut[]; kerf: number; problems: PlanProblem[]; warnings: PlanProblem[] };

/** Lead-ins never get shorter than max(kerf, MIN_LEAD_IN_MM). */
const MIN_LEAD_IN_MM = 1.0;

export const MISSING_PART = 'part is missing from the layout';
export const LEAD_IN_NO_FIT = 'lead-in does not fit';
/** No lead-in fits anywhere, so the torch pierces on the cut path itself (placeCut). */
export const NO_LEAD_IN = 'too small for a lead-in: pierces on the cut line';
/** A hole narrower than the kerf everywhere: there is no kerf-compensated path, so it is not cut (torchPath). */
export const HOLE_SKIPPED = 'narrower than the kerf: not cut';
/** Spots narrower than the kerf (tips, narrow notches) are left out; the rest keeps its kerf compensation. */
export const KERF_MISSES = 'narrower than the kerf in places: those spots are not cut fully';
/** The user chose where this contour pierces, and no lead-in fits there (placeCut). Blocks sending. */
export const PIERCE_AT_NO_FIT = 'lead-in does not fit at the chosen pierce point';
/** An outline cut inside that is narrower than the kerf everywhere: nothing of it would be left. */
export const CONTOUR_TOO_NARROW = 'contour is narrower than the kerf';

/** Pierce mode the contour is actually cut with: contour override, then part override, then the default. */
export function effectivePierce(part: PartDef, index: number): PierceMode {
  const own = part.contourPierce[index];
  return own ?? part.pierce ?? part.contours[index].defaultPierce;
}

/**
 * How a contour is cut when it is not the safe default, so the screen can mark it: `line` for a closed
 * contour cut on the drawn line (no kerf compensation, pierce on the line), `partSide` for an outline cut
 * inside or a hole cut outside (the kerf eats into the part: an outline comes out a kerf width undersize,
 * a hole a kerf width oversize, and the pierce lands on the part). Null otherwise; open contours are always
 * cut on their line.
 */
export type PierceMark = 'line' | 'partSide';
export function pierceMark(part: PartDef, index: number): PierceMark | null {
  const c = part.contours[index];
  if (!c.closed) return null;
  const mode = effectivePierce(part, index);
  if (mode === 'line') return 'line';
  return (c.role === 'hole' ? mode === 'outside' : mode === 'inside') ? 'partSide' : null;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };

type Node = {
  instanceId: string;
  contourIndex: number;
  /** drawn contour in sheet coordinates */
  drawn: Pt[];
  closed: boolean;
  area: number;
  /** what the torch follows (without lead-in); null when no path could be made */
  path: Pt[] | null;
  /** lead-in goes into the scrap side; false for open contours and `line` mode */
  leadIn: boolean;
  /** edges of `path` (or `drawn` if there is no path), for lead-in clearance checks */
  edges: [Pt, Pt][];
  box: Box;
  /** the user's chosen pierce spot in sheet coordinates (PartDef.pierceAt), or null for automatic */
  pierceAt: Pt | null;
  cut: Cut | null;
  parent: Node | null;
  children: Node[];
};

const isCw = (pts: Pt[]) => polygonArea(pts) < 0;
const oriented = (pts: Pt[], cw: boolean) => (isCw(pts) === cw ? pts : pts.slice().reverse());

/** Rotate a closed ring to start (and end) at the midpoint of edge `i` (from ring[i] to ring[i + 1]). */
function startAtEdge(ring: Pt[], i: number): Pt[] {
  const n = ring.length;
  const a = ring[i];
  const b = ring[(i + 1) % n];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const path = [mid];
  for (let k = 1; k <= n; k++) path.push(ring[(i + k) % n]);
  path.push(mid);
  return path;
}

/** The point on a closed ring nearest `p`: the edge it lies on (ring[i] to ring[i + 1]) and the point. */
function nearestOnRing(ring: Pt[], p: Pt): { edge: number; at: Pt } {
  let best = { edge: 0, at: ring[0], d: Infinity };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    const at = { x: a.x + dx * t, y: a.y + dy * t };
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d < best.d) best = { edge: i, at, d };
  }
  return { edge: best.edge, at: best.at };
}

/**
 * Rotate a closed ring to start (and end) at `at`, a point on edge `i`. Ring points that coincide with `at`
 * are dropped, so the first segment always has a direction (it sets the lead-in's).
 */
function startAtPoint(ring: Pt[], i: number, at: Pt): Pt[] {
  const n = ring.length;
  const same = (q: Pt) => Math.hypot(q.x - at.x, q.y - at.y) < 1e-9;
  const path = [at];
  for (let k = 1; k <= n; k++) {
    const q = ring[(i + k) % n];
    if (!same(q)) path.push(q);
  }
  path.push(at);
  return path;
}

/** Edge indices of a closed ring, longest first (stable, so ties keep ring order). */
function edgesByLength(ring: Pt[]): number[] {
  const n = ring.length;
  const len = (i: number) => Math.hypot(ring[(i + 1) % n].x - ring[i].x, ring[(i + 1) % n].y - ring[i].y);
  return Array.from({ length: n }, (_, i) => i)
    .filter((i) => len(i) > 1e-6)
    .sort((i, j) => len(j) - len(i) || i - j);
}

/** Rotate a closed ring to start (and end) at the midpoint of its longest edge. */
function startAtLongestEdge(ring: Pt[]): Pt[] {
  return startAtEdge(ring, edgesByLength(ring)[0] ?? 0);
}

/** Lost-area tolerance per mm of contour perimeter, mm. */
const LOST_AREA_PER_MM = 0.05;
/**
 * The drawn contour is moved this far (mm) off the comparison shape before taking the difference. Where the two
 * share an edge, clipper's integer rounding otherwise leaves zero-width slivers along it that join every corner
 * piece into one ring (a whole-contour outer ring plus a hole, seen with a square hole at 45 degrees).
 */
const SLIVER_EPS_MM = 0.01;

/**
 * True when offsetting by the kerf loses a feature: a notch or gap the kerf can't enter (outside), or an arm
 * of a hole it can't reach (inside). Offsetting the torch path back by -grow is a morphological close (or open)
 * of the drawn contour; what it changed is what the torch can't cut. Rounding of sharp inside corners by
 * kerf/2 is unavoidable (about 0.12 mm^2 per 90 degree corner at kerf 1.5) and stays well under both limits:
 * total lost area over LOST_AREA_PER_MM x perimeter, or any single lost piece over kerf^2.
 *
 * Area alone misses a short notch (1 mm wide x 2 mm deep is 2 mm^2, under kerf^2 at kerf 1.5), so a piece is
 * also lost by size: it reaches further than LOST_EXTENT_PER_KERF x kerf across, and the drawn contour turns
 * through at least SLOT_TURN_RAD toward the lost side inside it (near-parallel walls: a notch, slot or arm).
 * A corner piece never trips this: a 90 degree corner is about 0.71 x kerf across and turns 90 degrees, and a
 * sharp tip (a letter's V) only turns 180 degrees minus its angle; tips the torch merely rounds off pass.
 *
 * Converging walls (tapered notches, V-notches, spikes) turn less than that, so any feature the kerf erases
 * completely, mouth to mouth, counts as well (featureErased).
 *
 * Apart from erased features, only lost pieces reaching more than LOST_DEPTH_PER_KERF x kerf into the shape are
 * counted: a sharp tip the kerf only blunts is not a lost feature, however many tips the contour has.
 */
function featureLost(drawn: Pt[], ring: Pt[], grow: number, kerf: number): boolean {
  const back = offsetPolygon(ring, -grow);
  const all =
    grow > 0
      ? differencePolygons(back, offsetPolygon(drawn, SLIVER_EPS_MM))
      : differencePolygons(offsetPolygon(drawn, -SLIVER_EPS_MM), back);
  // a feature lost completely, however shallow, is still refused
  if (featureErased(drawn, back, grow, kerf, all)) return true;
  // the area and slot tests only look at pieces reaching deeper than LOST_DEPTH_PER_KERF x kerf, so the rounding
  // the kerf gives every sharp tip doesn't add up to a lost feature
  const backEdges = back.flatMap((b) => edgesOf(b, true));
  const lost = all.filter((piece) => reachesDeep(piece, backEdges, LOST_DEPTH_PER_KERF * kerf));
  if (lost.length === 0) return false;
  const signed = lost.map(polygonArea);
  // clipper winds output holes opposite to outers, so the signed sum nets them out
  const total = Math.abs(signed.reduce((a, b) => a + b, 0));
  let perimeter = 0;
  for (const [a, b] of edgesOf(drawn, true)) perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  if (total > LOST_AREA_PER_MM * perimeter || signed.some((a) => Math.abs(a) > kerf * kerf)) return true;
  return lost.some((piece) => slotLost(drawn, piece, grow, kerf));
}

/**
 * A lost piece counts toward a lost feature only when some part of it lies further than this x kerf from the
 * shape the torch can cut. The kerf rounds every sharp tip off by (kerf/2)(1/sin(angle/2) - 1): about 0.8 x
 * kerf at 45 degrees, 1 x kerf at 39 degrees. A slot or neck narrower than the kerf reaches its full length.
 */
const LOST_DEPTH_PER_KERF = 1.0;

/** True when some vertex of `piece` is further than `limit` from every edge of the shape the torch leaves. */
function reachesDeep(piece: Pt[], backEdges: [Pt, Pt][], limit: number): boolean {
  return piece.some((p) => {
    for (const [a, b] of backEdges) {
      if (Math.min(a.x, b.x) - limit > p.x || Math.max(a.x, b.x) + limit < p.x) continue;
      if (Math.min(a.y, b.y) - limit > p.y || Math.max(a.y, b.y) + limit < p.y) continue;
      if (pointSegDistance(p, a, b) <= limit) return false;
    }
    return true;
  });
}

/**
 * A drawn point further than this (mm) from the shape the torch can cut is covered by a lost piece. Well over
 * clipper's error at a convex corner (arc tolerance 0.01 mm, seen up to about 0.02 mm), well under any real
 * notch depth.
 */
const ERASED_EPS_MM = 0.05;
/** Turn away from the lost side, within kerf/2 of a contact vertex, from which that vertex is a feature's mouth. */
const MOUTH_TURN_RAD = (30 * Math.PI) / 180;

/**
 * True when the kerf erases a whole feature: a run of the drawn contour lies entirely in lost material, from
 * one mouth vertex to the other. `back` is the shape the torch actually leaves (the torch path offset back by
 * -grow); a drawn point is covered when it lies more than ERASED_EPS_MM from that shape's boundary. This is
 * measured on the drawn contour itself, so a needle-sharp tip counts however far it sits from the lost piece.
 *
 * A run of covered vertices is erased when, at both ends, the neighbouring vertex is uncovered and is a mouth:
 * the contour turns away from the lost side there (at least MOUTH_TURN_RAD within kerf/2), and coverage starts
 * within kerf/2 of it along the edge into the run, so nothing of the feature's walls survives. A letter crotch
 * loses only its tip: coverage starts far down the walls, so it passes. Rounded corners are separate runs
 * joined by uncovered edge middles, so they pass too.
 */
function featureErased(drawn: Pt[], back: Pt[][], grow: number, kerf: number, lost: Pt[][]): boolean {
  const n = drawn.length;
  if (n < 3 || lost.length === 0) return false;
  const backEdges = back.flatMap((b) => edgesOf(b, true));
  const boxes = lost.map(bounds);
  const near = (p: Pt) =>
    boxes.some((b) => p.x >= b.minX - kerf && p.x <= b.maxX + kerf && p.y >= b.minY - kerf && p.y <= b.maxY + kerf);
  const covered = (p: Pt) => {
    if (!near(p)) return false;
    for (const [a, b] of backEdges) {
      if (Math.min(a.x, b.x) - ERASED_EPS_MM > p.x || Math.max(a.x, b.x) + ERASED_EPS_MM < p.x) continue;
      if (Math.min(a.y, b.y) - ERASED_EPS_MM > p.y || Math.max(a.y, b.y) + ERASED_EPS_MM < p.y) continue;
      if (pointSegDistance(p, a, b) <= ERASED_EPS_MM) return false;
    }
    return true;
  };
  const at = (i: number) => drawn[((i % n) + n) % n];
  const along = (a: Pt, b: Pt, s: number) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const t = len > 0 ? Math.min(1, s / len) : 0;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const cov = drawn.map(covered);
  if (!cov.some(Boolean)) return false;
  // edge i (from vertex i to i + 1) joins a run when it is covered along its whole length
  const step = kerf / 8;
  const joined = drawn.map((a, i) => {
    if (!cov[i] || !cov[(i + 1) % n]) return false;
    const b = at(i + 1);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    for (let s = step; s < len; s += step) if (!covered(along(a, b, s))) return false;
    return true;
  });
  if (joined.every(Boolean)) return false;

  // shrinking loses convex corners, growing loses concave ones; CCW (positive area) turns left at convex ones
  const side = (polygonArea(drawn) > 0 ? 1 : -1) * (grow < 0 ? 1 : -1);
  const turn = (i: number) => {
    const a = at(i - 1);
    const p = at(i);
    const b = at(i + 1);
    const ux = p.x - a.x;
    const uy = p.y - a.y;
    const vx = b.x - p.x;
    const vy = b.y - p.y;
    return side * Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  };
  /** Turning away from the lost side at vertex i and the vertices within kerf/2 beyond it (dir -1 or +1). */
  const awayTurn = (i: number, dir: number) => {
    let total = 0;
    let dist = 0;
    for (let k = 0; k < n && dist <= kerf / 2; k++) {
      total += Math.max(0, -turn(i + dir * k));
      dist += Math.hypot(at(i + dir * (k + 1)).x - at(i + dir * k).x, at(i + dir * (k + 1)).y - at(i + dir * k).y);
    }
    return total;
  };
  /** Distance from uncovered vertex `a` along the edge to covered vertex `b` where coverage starts. */
  const coverageStart = (a: Pt, b: Pt) => {
    let lo = 0;
    let hi = Math.hypot(b.x - a.x, b.y - a.y);
    for (let k = 0; k < 20; k++) {
      const mid = (lo + hi) / 2;
      if (covered(along(a, b, mid))) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const isMouth = (mouth: number, inside: number, dir: number) =>
    !cov[((mouth % n) + n) % n] &&
    coverageStart(at(mouth), at(inside)) <= kerf / 2 &&
    awayTurn(mouth, dir) >= MOUTH_TURN_RAD;

  for (let s = 0; s < n; s++) {
    if (!cov[s] || joined[(s - 1 + n) % n]) continue;
    let e = s;
    while (joined[e % n]) e += 1;
    if (isMouth(s - 1, s, -1) && isMouth(e + 1, e, 1)) return true;
  }
  return false;
}

/** A lost piece across more than this x kerf can be a lost feature (see featureLost). */
const LOST_EXTENT_PER_KERF = 0.75;
/** Turning toward the lost side, inside one lost piece, from which its walls count as near-parallel. */
const SLOT_TURN_RAD = (160 * Math.PI) / 180;
/** A drawn vertex this close to a lost piece (mm) belongs to it; the piece sits SLIVER_EPS_MM off the drawn line. */
const NEAR_PIECE_MM = 0.05;

function slotLost(drawn: Pt[], piece: Pt[], grow: number, kerf: number): boolean {
  const limit = LOST_EXTENT_PER_KERF * kerf;
  const box = bounds(piece);
  if (Math.hypot(box.maxX - box.minX, box.maxY - box.minY) <= limit) return false;
  let across = 0;
  for (let i = 0; i < piece.length && across <= limit; i++) {
    for (let j = i + 1; j < piece.length; j++) {
      across = Math.max(across, Math.hypot(piece[i].x - piece[j].x, piece[i].y - piece[j].y));
    }
  }
  if (across <= limit) return false;
  // shrinking loses convex corners, growing loses concave ones; CCW (positive area) turns left at convex ones
  const side = (polygonArea(drawn) > 0 ? 1 : -1) * (grow < 0 ? 1 : -1);
  const edges = edgesOf(piece, true);
  const n = drawn.length;
  let turn = 0;
  for (let i = 0; i < n; i++) {
    const p = drawn[i];
    if (p.x < box.minX - NEAR_PIECE_MM || p.x > box.maxX + NEAR_PIECE_MM) continue;
    if (p.y < box.minY - NEAR_PIECE_MM || p.y > box.maxY + NEAR_PIECE_MM) continue;
    const a = drawn[(i + n - 1) % n];
    const b = drawn[(i + 1) % n];
    const ux = p.x - a.x;
    const uy = p.y - a.y;
    const vx = b.x - p.x;
    const vy = b.y - p.y;
    const t = side * Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if (t <= 0) continue;
    const near = pointInPolygon(p, piece) !== 0 || edges.some(([e, f]) => pointSegDistance(p, e, f) <= NEAR_PIECE_MM);
    if (near) turn += t;
  }
  return turn >= SLOT_TURN_RAD;
}

/** One loop the torch follows for a contour, and the area it cuts out (for the containment tree). */
type TorchLoop = { path: Pt[]; drawn: Pt[] };

/**
 * The torch paths for one contour. Outside-pierced contours grow by kerf/2 and run clockwise, inside-pierced
 * ones shrink by kerf/2 and run counter-clockwise, so the scrap is always on the left of travel and the part
 * on the right. `line` mode and open contours follow the drawn line.
 *
 * Where the kerf can't follow the drawing, the geometry is missed rather than the kerf compensation dropped:
 * a narrow tip or notch is left uncut, a hole that splits at a narrow neck is cut as one loop per lobe (the
 * neck is left), extra rings where an outside cut closes up a gap are skipped, and a hole narrower than the
 * kerf everywhere gets no loop at all. Each comes back with a warning and the areas it misses.
 */
function torchPath(
  drawn: Pt[],
  closed: boolean,
  mode: PierceMode,
  isHole: boolean,
  kerf: number,
): { loops: TorchLoop[]; leadIn: boolean; warning?: string; regions?: Pt[][] } | { error: string } {
  if (!closed) return { loops: [{ path: drawn, drawn }], leadIn: false };
  if (mode === 'line') return { loops: [{ path: startAtLongestEdge(oriented(drawn, !isHole)), drawn }], leadIn: false };
  const grow = mode === 'outside' ? kerf / 2 : -kerf / 2;
  const pieces = offsetPolygon(drawn, grow);
  const cw = mode === 'outside';
  if (pieces.length === 0) {
    if (isHole) return { loops: [], leadIn: false, warning: HOLE_SKIPPED, regions: [drawn] };
    return { error: CONTOUR_TOO_NARROW };
  }
  if (pieces.length > 1 && mode === 'inside') {
    // one loop per lobe; each lobe's own area (offset back) stands in for the drawn contour
    const loops = pieces.map((piece) => {
      const back = offsetPolygon(piece, -grow);
      const area = back.reduce((a, b) => (Math.abs(polygonArea(b)) > Math.abs(polygonArea(a)) ? b : a), back[0] ?? piece);
      return { path: startAtLongestEdge(oriented(piece, cw)), drawn: area };
    });
    return { loops, leadIn: true, warning: KERF_MISSES, regions: lostRegions(drawn, pieces, grow, kerf) };
  }
  const outer = pieces.length > 1 ? pieces.reduce((a, b) => (polygonArea(b) > polygonArea(a) ? b : a)) : pieces[0];
  const loops = [{ path: startAtLongestEdge(oriented(outer, cw)), drawn }];
  if (pieces.length > 1 || (kerf > 0 && featureLost(drawn, pieces[0], grow, kerf))) {
    return { loops, leadIn: true, warning: KERF_MISSES, regions: lostRegions(drawn, pieces, grow, kerf) };
  }
  return { loops, leadIn: true };
}

/** Distance from `p` to the nearest point of a polyline. */
function minDistance(p: Pt, pts: Pt[]): number {
  let d = Infinity;
  for (const [a, b] of edgesOf(pts, false)) d = Math.min(d, pointSegDistance(p, a, b));
  return d;
}

/** A lost piece counts as a feature, not corner rounding, above this x kerf^2 (a 90 degree corner is ~0.05). */
const REGION_AREA_PER_KERF2 = 0.25;

/**
 * Where the kerf loses a contour's geometry, for highlighting: the drawn contour against the torch path
 * offset back, as in featureLost, keeping the pieces too big to be corner rounding (else the largest one).
 */
function lostRegions(drawn: Pt[], pieces: Pt[][], grow: number, kerf: number): Pt[][] {
  const back = offsetPolygons(pieces, -grow);
  const lost =
    grow > 0
      ? differencePolygons(back, offsetPolygon(drawn, SLIVER_EPS_MM))
      : differencePolygons(offsetPolygon(drawn, -SLIVER_EPS_MM), back);
  const size = (piece: Pt[]) => {
    const b = bounds(piece);
    return Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  };
  const backEdges = back.flatMap((b) => edgesOf(b, true));
  const deep = lost.filter((piece) => reachesDeep(piece, backEdges, LOST_DEPTH_PER_KERF * kerf));
  const big = (deep.length > 0 ? deep : lost).filter(
    (piece) =>
      Math.abs(polygonArea(piece)) > REGION_AREA_PER_KERF2 * kerf * kerf || size(piece) > LOST_EXTENT_PER_KERF * kerf,
  );
  if (big.length > 0 || lost.length === 0) return big;
  return [lost.reduce((a, b) => (Math.abs(polygonArea(b)) > Math.abs(polygonArea(a)) ? b : a))];
}

/** Loops of one contour (the lobes of a split hole): the material between them is all scrap of that hole. */
const sameContour = (a: Node, b: Node) => a.instanceId === b.instanceId && a.contourIndex === b.contourIndex;

const overlaps = (a: Box, b: Box, pad: number) =>
  a.minX - pad <= b.maxX && b.minX - pad <= a.maxX && a.minY - pad <= b.maxY && b.minY - pad <= a.maxY;

/**
 * Pierce clearance from every sheet edge, mm: half the part gap, but never under two kerf widths, so the
 * pierce crater can't land on (or blow out) the sheet edge.
 */
export function sheetEdgeMargin(settings: NestSettings, kerf: number): number {
  return Math.max(settings.partGap / 2, 2 * kerf);
}

/**
 * A lead-in from `start` to `pierce` fits when the pierce keeps sheetEdgeMargin from every sheet edge, the
 * lead-in crosses no cut path (its own only at the start), the pierce keeps kerf/2 from its own path, and the
 * whole lead-in keeps kerf/2 from every other path. Starting on the scrap side and crossing nothing keeps it
 * in scrap. The lead-in is straight, so when its start is inside the margin the whole lead-in is too.
 */
function leadInFits(
  start: Pt,
  pierce: Pt,
  own: [Pt, Pt][],
  self: Node,
  nodes: Node[],
  settings: NestSettings,
  kerf: number,
): boolean {
  const m = sheetEdgeMargin(settings, kerf);
  if (!(pierce.x >= m && pierce.x <= settings.sheetWidth - m && pierce.y >= m && pierce.y <= settings.sheetHeight - m)) {
    return false;
  }
  const clear = kerf / 2;
  for (let i = 1; i < own.length - 1; i++) {
    if (segmentsIntersect(start, pierce, own[i][0], own[i][1])) return false;
  }
  for (const [a, b] of own) if (pointSegDistance(pierce, a, b) < clear) return false;
  const box = bounds([start, pierce]);
  for (const other of nodes) {
    if (other === self || sameContour(other, self) || !overlaps(box, other.box, clear)) continue;
    for (const [a, b] of other.edges) if (segSegDistance(start, pierce, a, b) < clear) return false;
  }
  return true;
}

/** Start edges tried per contour, longest first; bounds the search on finely flattened curves. */
const MAX_START_EDGES = 256;

/**
 * A pierce on the cut path itself (no lead-in) is acceptable when it keeps sheetEdgeMargin from every sheet
 * edge and kerf/2 from every other path.
 */
function pierceOnPathFits(pierce: Pt, self: Node, nodes: Node[], settings: NestSettings, kerf: number): boolean {
  const m = sheetEdgeMargin(settings, kerf);
  if (!(pierce.x >= m && pierce.x <= settings.sheetWidth - m && pierce.y >= m && pierce.y <= settings.sheetHeight - m)) {
    return false;
  }
  const clear = kerf / 2;
  const box = bounds([pierce]);
  for (const other of nodes) {
    if (other === self || sameContour(other, self) || !overlaps(box, other.box, clear)) continue;
    for (const [a, b] of other.edges) if (pointSegDistance(pierce, a, b) < clear) return false;
  }
  return true;
}

/**
 * Where the lead-in goes: the full lead-in length at the midpoint of the longest edge, else of the next
 * longest, and so on. Only when no edge takes the full length does it shorten (halving down to the minimum),
 * again trying every edge at each length. When even the minimum fits nowhere (a detail too small to pierce
 * inside), the torch pierces on the path at the first edge midpoint that passes pierceOnPathFits, with no
 * lead-in, and `onPath` is set. When that fails too, the cut keeps the longest edge and `fits` is false.
 */
function placeCut(
  node: Node,
  nodes: Node[],
  settings: NestSettings,
  kerf: number,
): { cut: Cut; fits: boolean; onPath: boolean } {
  const first = node.path as Pt[];
  const base = { instanceId: node.instanceId, contourIndex: node.contourIndex };
  const chosen = node.pierceAt;
  if (!node.leadIn) {
    let path = first;
    if (chosen && node.closed) {
      const ring = first.slice(0, -1);
      const { edge, at } = nearestOnRing(ring, chosen);
      path = startAtPoint(ring, edge, at);
    } else if (chosen && first.length > 1) {
      // an open contour pierces at an end: the one nearer the chosen spot
      const end = first[first.length - 1];
      const nearEnd = Math.hypot(end.x - chosen.x, end.y - chosen.y) < Math.hypot(first[0].x - chosen.x, first[0].y - chosen.y);
      if (nearEnd) path = first.slice().reverse();
    }
    return {
      cut: { ...base, path, pierce: path[0], leadInLength: 0, shortened: false },
      fits: true,
      onPath: false,
    };
  }
  // the path starts and ends at the midpoint of its longest edge; the points between are the ring
  const ring = first.slice(1, -1);
  const starts = edgesByLength(ring).slice(0, MAX_START_EDGES);
  const min = Math.max(kerf, MIN_LEAD_IN_MM);
  const lengths = [Math.max(settings.leadIn, min)];
  while (lengths[lengths.length - 1] > min) lengths.push(Math.max(lengths[lengths.length - 1] / 2, min));
  const attempt = (path: Pt[], length: number) => {
    const s = path[0];
    const len = Math.hypot(path[1].x - s.x, path[1].y - s.y);
    // left of travel = scrap side
    const pierce = { x: s.x - ((path[1].y - s.y) / len) * length, y: s.y + ((path[1].x - s.x) / len) * length };
    return { pierce, fits: leadInFits(s, pierce, edgesOf(path, false), node, nodes, settings, kerf) };
  };
  if (chosen) {
    // The user's spot: the lead-in meets the path at the nearest point on it, full length first, shortening
    // as for automatic spots; nothing else is tried, and when nothing fits the caller reports PIERCE_AT_NO_FIT.
    const { edge, at } = nearestOnRing(ring, chosen);
    const path = startAtPoint(ring, edge, at);
    for (let li = 0; li < lengths.length; li++) {
      const { pierce, fits } = attempt(path, lengths[li]);
      if (fits) {
        return { cut: { ...base, path, pierce, leadInLength: lengths[li], shortened: li > 0 }, fits: true, onPath: false };
      }
    }
    const { pierce } = attempt(path, min);
    return { cut: { ...base, path, pierce, leadInLength: min, shortened: true }, fits: false, onPath: false };
  }
  for (let li = 0; li < lengths.length; li++) {
    for (const e of starts) {
      const path = startAtEdge(ring, e);
      const { pierce, fits } = attempt(path, lengths[li]);
      if (fits) {
        return { cut: { ...base, path, pierce, leadInLength: lengths[li], shortened: li > 0 }, fits: true, onPath: false };
      }
    }
  }
  for (const e of starts) {
    const path = startAtEdge(ring, e);
    if (pierceOnPathFits(path[0], node, nodes, settings, kerf)) {
      return { cut: { ...base, path, pierce: path[0], leadInLength: 0, shortened: true }, fits: true, onPath: true };
    }
  }
  const length = lengths[lengths.length - 1];
  const { pierce } = attempt(first, length);
  return {
    cut: { ...base, path: first, pierce, leadInLength: length, shortened: lengths.length > 1 },
    fits: false,
    onPath: false,
  };
}

/** Innermost closed node (larger than `node`) among `candidates` that wholly contains it. */
function innermostContainer(node: Node, candidates: Node[]): Node | null {
  let best: Node | null = null;
  for (const c of candidates) {
    if (c === node || !c.closed || c.area <= node.area || (best && c.area >= best.area)) continue;
    if (overlaps(node.box, c.box, 0) && liesInside(node.drawn, c.drawn)) best = c;
  }
  return best;
}

function originPoint(settings: NestSettings): Pt {
  const right = settings.originCorner.endsWith('right');
  const top = settings.originCorner.startsWith('top');
  return { x: right ? settings.sheetWidth : 0, y: top ? settings.sheetHeight : 0 };
}

/**
 * Cut order: children (contours inside a contour, and parts sitting in a hole) are cut before their parent;
 * siblings and roots go nearest-neighbour from where the previous cut ended, starting at the origin corner.
 */
function cutOrder(roots: Node[], origin: Pt): Cut[] {
  const out: Cut[] = [];
  let pos = origin;
  const anchor = (n: Node) => (n.cut ? n.cut.pierce : n.drawn[0]);
  const visit = (siblings: Node[]) => {
    const rest = siblings.slice();
    while (rest.length > 0) {
      let pick = 0;
      let bestD = Infinity;
      rest.forEach((n, i) => {
        const a = anchor(n);
        const d = Math.hypot(a.x - pos.x, a.y - pos.y);
        if (d < bestD) {
          bestD = d;
          pick = i;
        }
      });
      const [n] = rest.splice(pick, 1);
      visit(n.children);
      if (n.cut) {
        out.push(n.cut);
        pos = n.cut.path[n.cut.path.length - 1];
      }
    }
  };
  visit(roots);
  return out;
}

export function buildCutPlan(parts: PartDef[], instances: Instance[], settings: NestSettings, kerf: number): CutPlan {
  const problems: PlanProblem[] = [];
  const warnings: PlanProblem[] = [];
  const byInstance: Node[][] = [];

  for (const inst of instances) {
    const part = parts.find((p) => p.id === inst.partId);
    if (!part) {
      problems.push({ instanceId: inst.id, contourIndex: null, message: MISSING_PART });
      continue;
    }
    // instanceOutline is index-aligned with part.contours
    const outlines = instanceOutline(part, inst);
    // A disabled instance (already cut) gets no cuts and reports nothing, but its paths stay in the plan as
    // obstacles that other lead-ins and pierces keep clear of.
    const skip = inst.disabled === true;
    byInstance.push(
      part.contours.flatMap((c, i): Node[] => {
        const drawn = outlines[i];
        const tp = torchPath(drawn, c.closed, effectivePierce(part, i), c.role === 'hole', kerf);
        if (!skip && 'error' in tp) problems.push({ instanceId: inst.id, contourIndex: i, message: tp.error });
        else if (!skip && !('error' in tp) && tp.warning) {
          warnings.push({
            instanceId: inst.id,
            contourIndex: i,
            message: tp.warning,
            ...(tp.regions && tp.regions.length > 0 ? { regions: tp.regions } : {}),
          });
        }
        const chosen = part.pierceAt?.[i] ? instancePoint(part, inst, part.pierceAt[i]) : null;
        const node = (loop: TorchLoop | null, pierceAt: Pt | null): Node => {
          const area = loop ? loop.drawn : drawn;
          return {
            instanceId: inst.id,
            contourIndex: i,
            drawn: area,
            closed: c.closed,
            area: c.closed ? Math.abs(polygonArea(area)) : 0,
            path: loop && !skip ? loop.path : null,
            leadIn: !('error' in tp) && tp.leadIn,
            edges: edgesOf(loop ? loop.path : drawn, c.closed && !loop),
            box: bounds(loop ? loop.path : drawn),
            pierceAt,
            cut: null,
            parent: null,
            children: [],
          };
        };
        // no loop (an error, or a hole not cut): one node without a path keeps it in the containment tree
        if ('error' in tp || tp.loops.length === 0) return [node(null, null)];
        // a chosen pierce spot belongs to the loop nearest it
        const nearest = chosen
          ? tp.loops.reduce((best, l, k) => (minDistance(chosen, l.path) < minDistance(chosen, tp.loops[best].path) ? k : best), 0)
          : -1;
        return tp.loops.map((loop, k) => node(loop, k === nearest ? chosen : null));
      }),
    );
  }
  const nodes = byInstance.flat();

  // Containment tree: first within the part; a part's outermost contour may sit in another instance's hole.
  for (const own of byInstance) {
    for (const node of own) node.parent = innermostContainer(node, own);
  }
  for (const own of byInstance) {
    const others = nodes.filter((n) => !own.includes(n));
    for (const node of own) if (!node.parent) node.parent = innermostContainer(node, others);
  }
  for (const node of nodes) if (node.parent) node.parent.children.push(node);

  // A slit pierces on its own line: start it from the end that is clear of every closed contour, so a slit
  // running in from the outline (or a hole) doesn't pierce on a finished edge. Both ends on contours: as drawn.
  const closedNodes = nodes.filter((n) => n.closed);
  const nearContour = (p: Pt) =>
    closedNodes.some(
      (n) =>
        p.x >= n.box.minX - kerf &&
        p.x <= n.box.maxX + kerf &&
        p.y >= n.box.minY - kerf &&
        p.y <= n.box.maxY + kerf &&
        edgesOf(n.drawn, true).some(([a, b]) => pointSegDistance(p, a, b) < kerf),
    );
  for (const node of nodes) {
    if (node.closed || !node.path || node.path.length < 2) continue;
    const path = node.path;
    if (nearContour(path[0]) && !nearContour(path[path.length - 1])) node.path = path.slice().reverse();
  }

  for (const node of nodes) {
    if (!node.path) continue;
    const { cut, fits, onPath } = placeCut(node, nodes, settings, kerf);
    node.cut = cut;
    const at = { instanceId: node.instanceId, contourIndex: node.contourIndex };
    if (!fits) problems.push({ ...at, message: node.pierceAt ? PIERCE_AT_NO_FIT : LEAD_IN_NO_FIT });
    else if (onPath) warnings.push({ ...at, message: NO_LEAD_IN });
  }

  const cuts = cutOrder(
    nodes.filter((n) => !n.parent),
    originPoint(settings),
  );
  return { cuts, kerf, problems, warnings };
}
