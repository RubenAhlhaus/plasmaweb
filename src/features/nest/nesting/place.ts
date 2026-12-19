import type { NestSettings, PartDef, Pt } from '../types';
import { differencePolygons, intersectionArea, pointInPolygon, polygonArea } from '../geometry/clipper';
import { translatePts } from '../geometry/transform';
import { CANDIDATE_MARGIN, CHECK_MARGIN, dilInnerFitPolygons, dilNoFitPolygon, innerFitPolygons, islandNoFitPolygons, noFitPolygon, shapesFor } from './candidates';
import type { Box, Shapes } from './candidates';

export type NestItem = { id: string; part: PartDef; locked: boolean; x: number; y: number; rot: number };
export type Placement = { id: string; x: number; y: number; rot: number };

/** Score weight per unplaced part: any layout that places more parts wins. */
export const UNPLACED_PENALTY = 1e12;
/** Leftover after subtracting the host hole (mm^2) that still counts as "wholly inside" (clipper rounding). */
const INSIDE_EPS_MM2 = 1e-6;
/** Candidates are rounded to this grid (mm) and deduplicated. */
const CANDIDATE_GRID = 0.01;

type Placed = { shapes: Shapes; t: Pt };

const round = (v: number) => Math.round(v / CANDIDATE_GRID) * CANDIDATE_GRID;
const shift = (b: Box, t: Pt): Box => ({ minX: b.minX + t.x, minY: b.minY + t.y, maxX: b.maxX + t.x, maxY: b.maxY + t.y });
const disjoint = (a: Box, b: Box) => a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY;
const within = (a: Box, b: Box) => a.minX >= b.minX && a.minY >= b.minY && a.maxX <= b.maxX && a.maxY <= b.maxY;
const unionBox = (a: Box | null, b: Box): Box =>
  a
    ? { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }
    : b;
const boxArea = (b: Box | null) => (b ? (b.maxX - b.minX) * (b.maxY - b.minY) : 0);

/** Range of translations that keep `s` at least partGap + margin inside the sheet. */
function sheetFit(s: Shapes, settings: NestSettings, margin: number): Box {
  const lo = settings.partGap + margin;
  return {
    minX: lo - s.box.minX,
    minY: lo - s.box.minY,
    maxX: settings.sheetWidth - lo - s.box.maxX,
    maxY: settings.sheetHeight - lo - s.box.maxY,
  };
}

/** Where `ring`'s edges cross the lines bounding `fit` (positions that touch both an obstacle and the sheet edge). */
function edgeHits(ring: Pt[], fit: Box, out: Pt[]): void {
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (const x of [fit.minX, fit.maxX]) {
      if ((a.x - x) * (b.x - x) <= 0 && a.x !== b.x) out.push({ x, y: a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y) });
    }
    for (const y of [fit.minY, fit.maxY]) {
      if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) out.push({ x: a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x), y });
    }
  }
}

function candidatesFor(s: Shapes, placed: Placed[], settings: NestSettings, fit: Box): Pt[] {
  const raw: Pt[] = [
    { x: fit.minX, y: fit.minY },
    { x: fit.maxX, y: fit.minY },
    { x: fit.minX, y: fit.maxY },
    { x: fit.maxX, y: fit.maxY },
  ];
  for (const p of placed) {
    for (const ring of noFitPolygon(p.shapes, s)) {
      const moved = translatePts(ring, p.t.x, p.t.y);
      raw.push(...moved);
      edgeHits(moved, fit, raw);
    }
    if (settings.partInPart) {
      for (const ring of innerFitPolygons(p.shapes, s)) raw.push(...translatePts(ring, p.t.x, p.t.y));
      for (const ring of islandNoFitPolygons(p.shapes, s)) raw.push(...translatePts(ring, p.t.x, p.t.y));
    }
  }
  return raw;
}

/**
 * Exact test: inside the sheet, clear of every placed part, or wholly inside one of its holes and clear of
 * every contour inside that hole.
 */
function feasible(s: Shapes, t: Pt, placed: Placed[], settings: NestSettings, exactFit: Box): boolean {
  if (t.x < exactFit.minX || t.y < exactFit.minY || t.x > exactFit.maxX || t.y > exactFit.maxY) return false;
  const box = shift(s.dilBox, t);
  const near = placed.filter((p) => !disjoint(box, shift(p.shapes.dilBox, p.t)));
  // Cheap early reject from the exact convex no-fit / inner-fit polygons: strictly inside a part's no-fit
  // polygon and strictly outside every hole it could sit in is an overlap. Acceptance stays with clipper.
  for (const p of near) {
    const nfp = dilNoFitPolygon(p.shapes, s);
    const local = { x: t.x - p.t.x, y: t.y - p.t.y };
    if (!nfp || pointInPolygon(local, nfp) !== 1) continue;
    if (!settings.partInPart || p.shapes.holes.length === 0) return false;
    const fits = dilInnerFitPolygons(p.shapes, s);
    if (fits && fits.every((f) => pointInPolygon(local, f) === 0)) return false;
  }
  let dil: Pt[] | null = null;
  for (const p of near) {
    if (!dil) dil = translatePts(s.dil, t.x, t.y);
    if (intersectionArea([dil], [translatePts(p.shapes.dil, p.t.x, p.t.y)]) <= 0) continue;
    if (!settings.partInPart) return false;
    const inHole = p.shapes.holes.some((h) => {
      if (!within(box, shift(h.box, p.t))) return false;
      const d = dil as Pt[];
      const left = differencePolygons([d], [translatePts(h.pts, p.t.x, p.t.y)]);
      if (left.reduce((a, r) => a + Math.abs(polygonArea(r)), 0) >= INSIDE_EPS_MM2) return false;
      // islands and open contours inside the hole are obstacles too
      return h.inner.every(
        (q) => disjoint(box, shift(q.box, p.t)) || intersectionArea([d], [translatePts(q.pts, p.t.x, p.t.y)]) <= 0,
      );
    });
    if (!inHole) return false;
  }
  return true;
}

/**
 * Places the unlocked items one by one in `order` at `rotations`, around the locked ones. Each goes to the
 * feasible candidate that keeps the bounding box of everything placed smallest (ties: lower y, then lower x).
 */
export function placeSequence(
  items: NestItem[],
  order: string[],
  rotations: Record<string, number>,
  settings: NestSettings,
): { placements: Placement[]; unplaced: string[]; score: number } {
  const gap = settings.partGap;
  const placed: Placed[] = [];
  let used: Box | null = null;
  for (const it of items) {
    if (!it.locked) continue;
    const s = shapesFor(it.part, it.rot, gap);
    placed.push({ shapes: s, t: { x: it.x, y: it.y } });
    used = unionBox(used, shift(s.box, { x: it.x, y: it.y }));
  }

  const byId = new Map(items.map((it) => [it.id, it]));
  const placements: Placement[] = [];
  const unplaced: string[] = [];
  for (const id of order) {
    const it = byId.get(id);
    if (!it || it.locked) continue;
    const rot = rotations[id] ?? it.rot;
    const s = shapesFor(it.part, rot, gap);
    const exactFit = sheetFit(s, settings, CHECK_MARGIN);
    const fit = sheetFit(s, settings, CANDIDATE_MARGIN);
    if (fit.minX > fit.maxX || fit.minY > fit.maxY) {
      unplaced.push(id);
      continue;
    }
    const seen = new Set<string>();
    const ranked: { t: Pt; area: number }[] = [];
    for (const c of candidatesFor(s, placed, settings, fit)) {
      const t = { x: round(c.x), y: round(c.y) };
      if (t.x < exactFit.minX || t.y < exactFit.minY || t.x > exactFit.maxX || t.y > exactFit.maxY) continue;
      const key = `${t.x.toFixed(2)},${t.y.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push({ t, area: Math.round(boxArea(unionBox(used, shift(s.box, t))) * 1e3) / 1e3 });
    }
    ranked.sort((a, b) => a.area - b.area || a.t.y - b.t.y || a.t.x - b.t.x);
    const best = ranked.find((c) => feasible(s, c.t, placed, settings, exactFit));
    if (!best) {
      unplaced.push(id);
      continue;
    }
    placed.push({ shapes: s, t: best.t });
    used = unionBox(used, shift(s.box, best.t));
    placements.push({ id, x: best.t.x, y: best.t.y, rot });
  }
  return { placements, unplaced, score: unplaced.length * UNPLACED_PENALTY + boxArea(used) };
}
