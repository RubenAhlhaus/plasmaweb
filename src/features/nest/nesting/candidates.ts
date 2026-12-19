import type { PartDef, Pt } from '../types';
import {
  differencePolygons,
  minkowskiSum,
  offsetPolygon,
  offsetPolyline,
  polygonArea,
  unionPolygons,
} from '../geometry/clipper';
import { liesInside } from '../geometry/polyline';
import { bounds, translatePts } from '../geometry/transform';
import { instanceOutline } from '../layout/nestStore';

export type Box = { minX: number; minY: number; maxX: number; maxY: number };

/**
 * Extra clearance (mm per side) on top of partGap/2 for the exact feasibility test. Outlines are grown with
 * miter joins (never inside the true offset); holes are shrunk with round joins, whose chords can cut 0.01 mm
 * toward the hole edge. Either way a feasible placement keeps at least partGap + 0.02 mm, above the 1e-6 mm
 * slack validateLayout allows.
 */
export const CHECK_MARGIN = 0.02;
/**
 * Extra clearance (mm per side) for the shapes candidates are generated from. Larger than CHECK_MARGIN so a
 * candidate that touches its boundary still passes the exact test after rounding to 0.01 mm.
 */
export const CANDIDATE_MARGIN = 0.05;
/** Candidate shapes are simplified to this tolerance (mm) and grown by it (candidates only; never the exact test). */
const SIMPLIFY_MM = 0.25;

/** One part at one rotation, at translation (0, 0); a placement at t is every shape moved by t. */
export type Shapes = {
  key: number;
  /** bbox of all contours, as validateLayout measures it against the sheet */
  box: Box;
  /** outer outline grown by partGap/2 + CHECK_MARGIN, miter joins (exact test) */
  dil: Pt[];
  dilBox: Box;
  /**
   * holes shrunk by partGap/2 + CHECK_MARGIN (exact test), with their boxes, and every contour of this part
   * inside that hole (islands, open contours) grown by the same amount: obstacles for a part in the hole
   */
  holes: { pts: Pt[]; box: Box; inner: { pts: Pt[]; box: Box }[] }[];
  /** simplified outline grown by at least partGap/2 + CANDIDATE_MARGIN (candidates) */
  coarse: Pt[];
  /** simplified holes shrunk by at least partGap/2 + CANDIDATE_MARGIN (candidates) */
  coarseHoles: Pt[][];
  /** convex hulls of the contours inside holes, grown by partGap/2 + CANDIDATE_MARGIN (candidates) */
  coarseIslands: Pt[][];
  /** no-fit polygons against this obstacle, keyed by the moving shapes' key */
  nfp: Map<number, Pt[][]>;
  /** inner-fit polygons inside this host's holes, keyed by the moving shapes' key */
  ifp: Map<number, Pt[][]>;
  /** exact no-fit polygons of the `dil` shapes when both are convex (null otherwise), keyed like `nfp` */
  dilNfp: Map<number, Pt[] | null>;
  /** exact inner-fit polygons of `dil` in each of `holes` when all are convex (null otherwise) */
  dilIfp: Map<number, Pt[][] | null>;
  /** no-fit polygons of the moving part against `coarseIslands`, keyed by the moving shapes' key */
  islandNfp: Map<number, Pt[][]>;
};

let nextKey = 1;
const cache = new WeakMap<PartDef, Map<string, Shapes>>();
/**
 * Pair results (no-fit / inner-fit polygons) cached across placements. A long search at 1° steps meets many
 * rotation pairs, so past this many entries every pair cache is dropped and rebuilt on demand.
 */
const MAX_CACHED_PAIRS = 20000;
let cachedPairs = 0;
const pairOwners = new Set<Shapes>();

function remember<T>(owner: Shapes, map: Map<number, T>, key: number, value: T): T {
  if (cachedPairs >= MAX_CACHED_PAIRS) {
    for (const s of pairOwners) {
      s.nfp.clear();
      s.ifp.clear();
      s.dilNfp.clear();
      s.dilIfp.clear();
      s.islandNfp.clear();
    }
    pairOwners.clear();
    cachedPairs = 0;
  }
  map.set(key, value);
  pairOwners.add(owner);
  cachedPairs++;
  return value;
}

export const normRot = (rot: number) => {
  const r = ((rot % 360) + 360) % 360;
  return Math.round(r * 1e6) / 1e6;
};

export function outerContourIndex(part: PartDef): number {
  const i = part.contours.findIndex((c) => c.closed && c.role === 'outline' && c.depth === 0);
  if (i >= 0) return i;
  let best = 0;
  part.contours.forEach((c, j) => {
    if (c.closed && Math.abs(polygonArea(c.pts)) > Math.abs(polygonArea(part.contours[best].pts))) best = j;
  });
  return best;
}

const largest = (rings: Pt[][]): Pt[] =>
  rings.reduce<Pt[]>((a, r) => (Math.abs(polygonArea(r)) > Math.abs(polygonArea(a)) ? r : a), []);

/** Ramer-Douglas-Peucker on a closed ring; every original vertex stays within `tol` of the result. */
export function simplifyRing(pts: Pt[], tol: number): Pt[] {
  const n = pts.length;
  if (n <= 4) return pts;
  // split at the vertex farthest from pts[0] so both halves are open chains
  let far = 0;
  let farD = -1;
  pts.forEach((p, i) => {
    const d = Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
    if (d > farD) {
      farD = d;
      far = i;
    }
  });
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = true;
  keep[far] = true;
  const chain = (a: number, b: number) => {
    // indices a..b (b may be n meaning index 0)
    const stack: [number, number][] = [[a, b]];
    while (stack.length) {
      const [i, j] = stack.pop() as [number, number];
      const p = pts[i % n];
      const q = pts[j % n];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      let worst = -1;
      let worstD = tol;
      for (let k = i + 1; k < j; k++) {
        const r = pts[k % n];
        const d = len === 0 ? Math.hypot(r.x - p.x, r.y - p.y) : Math.abs(dx * (r.y - p.y) - dy * (r.x - p.x)) / len;
        if (d > worstD) {
          worstD = d;
          worst = k;
        }
      }
      if (worst >= 0) {
        keep[worst % n] = true;
        stack.push([i, worst], [worst, j]);
      }
    }
  };
  chain(0, far);
  chain(far, n);
  const out = pts.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : pts;
}

/** Cached outlines, dilations and holes for `part` at `rot` with this part gap. */
export function shapesFor(part: PartDef, rot: number, partGap: number): Shapes {
  let perPart = cache.get(part);
  if (!perPart) {
    perPart = new Map();
    cache.set(part, perPart);
  }
  const r = normRot(rot);
  const id = `${r}|${partGap}`;
  const hit = perPart.get(id);
  if (hit) return hit;

  const contours = instanceOutline(part, { id: '', partId: part.id, x: 0, y: 0, rot: r, locked: false });
  const outer = contours[outerContourIndex(part)];
  const half = partGap / 2;
  const dil = largest(offsetPolygon(outer, half + CHECK_MARGIN, 'miter'));
  const grow = (k: number, by: number): Pt[] =>
    part.contours[k].closed ? largest(offsetPolygon(contours[k], by, 'miter')) : largest(offsetPolyline(contours[k], by));
  const holes: Shapes['holes'] = [];
  const coarseHoles: Pt[][] = [];
  const coarseIslands: Pt[][] = [];
  part.contours.forEach((c, k) => {
    if (c.role !== 'hole' || !c.closed) return;
    const insideIdx = part.contours
      .map((_, j) => j)
      .filter((j) => j !== k && liesInside(contours[j], contours[k]));
    const inner = insideIdx.map((j) => grow(j, half + CHECK_MARGIN)).filter((pts) => pts.length >= 3);
    for (const j of insideIdx) {
      const hull = convexHull(grow(j, half + CANDIDATE_MARGIN));
      if (hull.length >= 3) coarseIslands.push(hull);
    }
    for (const pts of offsetPolygon(contours[k], -(half + CHECK_MARGIN))) {
      holes.push({ pts, box: bounds(pts), inner: inner.map((q) => ({ pts: q, box: bounds(q) })) });
    }
    coarseHoles.push(...offsetPolygon(simplifyRing(contours[k], SIMPLIFY_MM), -(half + CANDIDATE_MARGIN + SIMPLIFY_MM)));
  });
  const shapes: Shapes = {
    key: nextKey++,
    box: bounds(contours.flat()),
    dil,
    dilBox: bounds(dil),
    holes,
    coarse: largest(offsetPolygon(simplifyRing(outer, SIMPLIFY_MM), half + CANDIDATE_MARGIN + SIMPLIFY_MM, 'miter')),
    coarseHoles,
    coarseIslands,
    nfp: new Map(),
    ifp: new Map(),
    dilNfp: new Map(),
    dilIfp: new Map(),
    islandNfp: new Map(),
  };
  perPart.set(id, shapes);
  return shapes;
}

const negate = (pts: Pt[]) => pts.map((p) => ({ x: -p.x, y: -p.y }));
const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function isConvex(pts: Pt[]): boolean {
  let sign = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const c = cross(pts[i], pts[(i + 1) % n], pts[(i + 2) % n]);
    if (c === 0) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/** Andrew's monotone chain; CCW, no collinear points. */
function convexHull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Pt[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Translations t where `moving` + t overlaps `obstacle` (both coarse, obstacle at 0): the boundary sweep,
 * plus the cases where one lies wholly inside the other, which the sweep alone leaves empty.
 */
export function noFitPolygon(obstacle: Shapes, moving: Shapes): Pt[][] {
  const hit = obstacle.nfp.get(moving.key);
  if (hit) return hit;
  const o = obstacle.coarse;
  const m = moving.coarse;
  let nfp: Pt[][];
  if (isConvex(o) && isConvex(m)) {
    // convex sum: the hull of every vertex difference (much cheaper than the sweep)
    nfp = [convexSum(o, m)];
  } else {
    const frame = minkowskiSum(negate(m), o, true);
    nfp = unionPolygons([...frame, translatePts(o, -m[0].x, -m[0].y), translatePts(negate(m), o[0].x, o[0].y)]);
  }
  return remember(obstacle, obstacle.nfp, moving.key, nfp);
}

/** Clips a convex polygon to the half-plane n.p >= k (Sutherland-Hodgman). */
function clipHalfPlane(poly: Pt[], n: Pt, k: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0, len = poly.length; i < len; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % len];
    const da = n.x * a.x + n.y * a.y - k;
    const db = n.x * b.x + n.y * b.y - k;
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const u = da / (da - db);
      out.push({ x: a.x + u * (b.x - a.x), y: a.y + u * (b.y - a.y) });
    }
  }
  return out;
}

/** {t : m + t inside h} for convex h and m: each edge of h, pulled in by m's extent along its normal. */
export function convexInnerFit(h: Pt[], m: Pt[]): Pt[] {
  const ring = polygonArea(h) < 0 ? [...h].reverse() : h;
  const hb = bounds(ring);
  const mb = bounds(m);
  // every t with m + t inside h lies in this box (m need not contain the origin)
  const b = { minX: hb.minX - mb.minX, minY: hb.minY - mb.minY, maxX: hb.maxX - mb.maxX, maxY: hb.maxY - mb.maxY };
  if (b.minX > b.maxX || b.minY > b.maxY) return [];
  let fit: Pt[] = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
  for (let i = 0, len = ring.length; i < len && fit.length >= 3; i++) {
    const a = ring[i];
    const c = ring[(i + 1) % len];
    const n = { x: -(c.y - a.y), y: c.x - a.x }; // inward for a CCW ring
    let support = Infinity;
    for (const v of m) support = Math.min(support, n.x * v.x + n.y * v.y);
    fit = clipHalfPlane(fit, n, n.x * a.x + n.y * a.y - support);
  }
  return fit;
}

const convexSum = (o: Pt[], m: Pt[]): Pt[] => {
  const sums: Pt[] = [];
  for (const a of o) for (const b of m) sums.push({ x: a.x - b.x, y: a.y - b.y });
  return convexHull(sums);
};

/**
 * Translations t where the exact `dil` shapes overlap, when both are convex; null when either is not.
 * Only used to reject candidates early: a point strictly inside it is an overlap.
 */
export function dilNoFitPolygon(obstacle: Shapes, moving: Shapes): Pt[] | null {
  const hit = obstacle.dilNfp.get(moving.key);
  if (hit !== undefined) return hit;
  const nfp = isConvex(obstacle.dil) && isConvex(moving.dil) ? convexSum(obstacle.dil, moving.dil) : null;
  return remember(obstacle, obstacle.dilNfp, moving.key, nfp);
}

/**
 * Translations t where the exact `dil` of `moving` fits in each of `host`'s exact holes, when all are
 * convex; null otherwise. Only used to reject candidates early: a point outside all of them fits no hole.
 */
export function dilInnerFitPolygons(host: Shapes, moving: Shapes): Pt[][] | null {
  const hit = host.dilIfp.get(moving.key);
  if (hit !== undefined) return hit;
  let out: Pt[][] | null = null;
  if (isConvex(moving.dil) && host.holes.every((h) => isConvex(h.pts))) {
    out = [];
    for (const h of host.holes) {
      const fit = convexInnerFit(h.pts, moving.dil);
      if (fit.length >= 3) out.push(fit);
    }
  }
  return remember(host, host.dilIfp, moving.key, out);
}

/** Translations t where `moving` + t lies inside one of `host`'s coarse holes (host at 0). */
export function innerFitPolygons(host: Shapes, moving: Shapes): Pt[][] {
  const hit = host.ifp.get(moving.key);
  if (hit) return hit;
  const m = moving.coarse;
  const mb = bounds(m);
  const out: Pt[][] = [];
  for (const h of host.coarseHoles) {
    const hb = bounds(h);
    if (mb.maxX - mb.minX > hb.maxX - hb.minX || mb.maxY - mb.minY > hb.maxY - hb.minY) continue;
    if (isConvex(h) && isConvex(m)) {
      const fit = convexInnerFit(h, m);
      if (fit.length >= 3) out.push(fit);
      continue;
    }
    const frame = minkowskiSum(negate(m), h, true);
    out.push(...differencePolygons([translatePts(h, -m[0].x, -m[0].y)], frame));
  }
  return remember(host, host.ifp, moving.key, out);
}

/** Translations t where `moving` + t overlaps a contour inside one of `host`'s holes (host at 0). */
export function islandNoFitPolygons(host: Shapes, moving: Shapes): Pt[][] {
  const hit = host.islandNfp.get(moving.key);
  if (hit) return hit;
  const m = convexHull(moving.coarse);
  return remember(
    host,
    host.islandNfp,
    moving.key,
    host.coarseIslands.map((o) => convexSum(o, m)),
  );
}
