import type { ClassifiedContour, Contour, PartDef, Pt } from '../types';
import { pointInPolygon, polygonArea } from './clipper';

export type ClassifyResult = { ok: true; contours: ClassifiedContour[] } | { ok: false; error: string };

/** True when `inner` lies strictly inside `outer`. Vertices on the edge are skipped; all on edge = not contained. */
function isInside(inner: Pt[], outer: Pt[]): boolean {
  for (const p of inner) {
    const r = pointInPolygon(p, outer);
    if (r !== -1) return r === 1;
  }
  return false;
}

export function classifyContours(contours: Contour[]): ClassifyResult {
  const closed = contours.filter((c) => c.closed);
  const depths = contours.map((c) => {
    let d = 0;
    for (const o of closed) if (o !== c && isInside(c.pts, o.pts)) d++;
    return d;
  });

  const outers = contours.filter((c, i) => c.closed && depths[i] === 0).length;
  if (outers !== 1) {
    return {
      ok: false,
      error: outers === 0 ? 'DXF has no closed outer profile' : `DXF has ${outers} outer profiles; one part per file`,
    };
  }
  if (contours.some((c, i) => !c.closed && depths[i] === 0)) {
    return { ok: false, error: 'DXF has an open contour outside the outer profile' };
  }

  const out = contours.map((c, i): ClassifiedContour => {
    const depth = depths[i];
    if (!c.closed) return { ...c, depth, role: 'open', defaultPierce: 'line' };
    const outline = depth % 2 === 0;
    const ccw = polygonArea(c.pts) > 0;
    const pts = ccw === outline ? c.pts : c.pts.slice().reverse();
    return {
      pts,
      closed: true,
      depth,
      role: outline ? 'outline' : 'hole',
      defaultPierce: outline ? 'outside' : 'inside',
    };
  });
  return { ok: true, contours: out };
}

let partSeq = 0;
function newPartId(): string {
  partSeq += 1;
  return `part-${Date.now().toString(36)}-${partSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

export function buildPartDef(
  name: string,
  contours: Contour[],
): { ok: true; part: PartDef } | { ok: false; error: string } {
  const res = classifyContours(contours);
  if (!res.ok) return res;
  const outer = res.contours.find((c) => c.closed && c.depth === 0);
  let minX = Infinity;
  let minY = Infinity;
  for (const p of outer ? outer.pts : []) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
  }
  const moved = res.contours.map((c) => ({ ...c, pts: c.pts.map((p) => ({ x: p.x - minX, y: p.y - minY })) }));
  return { ok: true, part: { id: newPartId(), name, contours: moved, pierce: null, contourPierce: {} } };
}
