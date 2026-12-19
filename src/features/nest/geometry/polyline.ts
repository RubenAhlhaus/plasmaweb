import type { Pt } from '../types';
import { pointInPolygon } from './clipper';
import { bounds } from './transform';

/**
 * True when every vertex of `inner` is inside or on `outer` and at least one is strictly inside.
 * Vertex-based: an edge of `inner` that bulges out between vertices is caught by the gap checks.
 */
export function liesInside(inner: Pt[], outer: Pt[]): boolean {
  const a = bounds(inner);
  const b = bounds(outer);
  if (a.minX < b.minX || a.minY < b.minY || a.maxX > b.maxX || a.maxY > b.maxY) return false;
  let strict = false;
  for (const p of inner) {
    const r = pointInPolygon(p, outer);
    if (r === 0) return false;
    if (r === 1) strict = true;
  }
  return strict;
}

/** A polyline as a list of edges; `closed` adds the edge from the last point back to the first. */
export function edgesOf(pts: Pt[], closed: boolean): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  const n = pts.length;
  for (let i = 0; i + 1 < n; i++) out.push([pts[i], pts[i + 1]]);
  if (closed && n > 2) out.push([pts[n - 1], pts[0]]);
  return out;
}

export function pointSegDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** True when segments ab and cd share at least one point (touching counts). */
export function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (p: Pt, q: Pt, r: Pt) =>
    Math.min(p.x, q.x) <= r.x && r.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= r.y && r.y <= Math.max(p.y, q.y);
  return (
    (d1 === 0 && on(c, d, a)) || (d2 === 0 && on(c, d, b)) || (d3 === 0 && on(a, b, c)) || (d4 === 0 && on(a, b, d))
  );
}

export function segSegDistance(a: Pt, b: Pt, c: Pt, d: Pt): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(pointSegDistance(a, c, d), pointSegDistance(b, c, d), pointSegDistance(c, a, b), pointSegDistance(d, a, b));
}

/** Smallest distance between two sets of edges (0 when they touch or cross). */
export function edgeSetDistance(a: [Pt, Pt][], b: [Pt, Pt][]): number {
  let best = Infinity;
  for (const [p, q] of a) {
    for (const [r, s] of b) {
      const d = segSegDistance(p, q, r, s);
      if (d < best) {
        best = d;
        if (best === 0) return 0;
      }
    }
  }
  return best;
}
