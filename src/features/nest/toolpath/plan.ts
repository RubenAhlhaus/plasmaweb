import type { Instance, NestSettings, PartDef, PierceMode, Pt } from '../types';
import { differencePolygons, offsetPolygon, polygonArea } from '../geometry/clipper';
import { edgesOf, liesInside, pointSegDistance, segmentsIntersect, segSegDistance } from '../geometry/polyline';
import { bounds } from '../geometry/transform';
import { instanceOutline } from '../layout/nestStore';

/** path starts at the end of the lead-in; closed paths repeat their first point at the end. Sheet coordinates. */
export type Cut = {
  instanceId: string;
  contourIndex: number;
  pierce: Pt;
  path: Pt[];
  leadInLength: number;
  shortened: boolean;
};
export type PlanProblem = { instanceId: string; contourIndex: number | null; message: string };
export type CutPlan = { cuts: Cut[]; kerf: number; problems: PlanProblem[] };

/** Lead-ins never get shorter than max(kerf, MIN_LEAD_IN_MM). */
const MIN_LEAD_IN_MM = 1.0;

export const MISSING_PART = 'part is missing from the layout';

/** Pierce mode the contour is actually cut with: contour override, then part override, then the default. */
export function effectivePierce(part: PartDef, index: number): PierceMode {
  const own = part.contourPierce[index];
  return own ?? part.pierce ?? part.contours[index].defaultPierce;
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
  cut: Cut | null;
  parent: Node | null;
  children: Node[];
};

const isCw = (pts: Pt[]) => polygonArea(pts) < 0;
const oriented = (pts: Pt[], cw: boolean) => (isCw(pts) === cw ? pts : pts.slice().reverse());

/** Rotate a closed ring to start (and end) at the midpoint of its longest edge. */
function startAtLongestEdge(ring: Pt[]): Pt[] {
  const n = ring.length;
  let best = 0;
  let bestLen = -1;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  const a = ring[best];
  const b = ring[(best + 1) % n];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const path = [mid];
  for (let k = 1; k <= n; k++) path.push(ring[(best + k) % n]);
  path.push(mid);
  return path;
}

export const GAP_TOO_NARROW = 'gap narrower than the kerf';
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
 */
function featureLost(drawn: Pt[], ring: Pt[], grow: number, kerf: number): boolean {
  const back = offsetPolygon(ring, -grow);
  const lost =
    grow > 0
      ? differencePolygons(back, offsetPolygon(drawn, SLIVER_EPS_MM))
      : differencePolygons(offsetPolygon(drawn, -SLIVER_EPS_MM), back);
  const signed = lost.map(polygonArea);
  // clipper winds output holes opposite to outers, so the signed sum nets them out
  const total = Math.abs(signed.reduce((a, b) => a + b, 0));
  let perimeter = 0;
  for (const [a, b] of edgesOf(drawn, true)) perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  return total > LOST_AREA_PER_MM * perimeter || signed.some((a) => Math.abs(a) > kerf * kerf);
}

/**
 * The torch path for one contour. Outside-pierced contours grow by kerf/2 and run clockwise, inside-pierced
 * ones shrink by kerf/2 and run counter-clockwise, so the scrap is always on the left of travel and the part
 * on the right. `line` mode and open contours follow the drawn line.
 */
function torchPath(
  drawn: Pt[],
  closed: boolean,
  mode: PierceMode,
  isHole: boolean,
  kerf: number,
): { path: Pt[]; leadIn: boolean } | { error: string } {
  if (!closed) return { path: drawn, leadIn: false };
  if (mode === 'line') return { path: startAtLongestEdge(oriented(drawn, !isHole)), leadIn: false };
  const grow = mode === 'outside' ? kerf / 2 : -kerf / 2;
  const pieces = offsetPolygon(drawn, grow);
  if (pieces.length === 0) {
    return { error: isHole ? 'hole or slot is narrower than the kerf' : 'contour is narrower than the kerf' };
  }
  if (pieces.length > 1) {
    // Growing leaves extra rings where a gap closes up; shrinking splits at a neck. Either loses geometry.
    return { error: mode === 'outside' ? GAP_TOO_NARROW : 'contour splits into pieces when offset by the kerf' };
  }
  if (kerf > 0 && featureLost(drawn, pieces[0], grow, kerf)) {
    return { error: mode === 'outside' ? GAP_TOO_NARROW : 'hole or slot is narrower than the kerf in places' };
  }
  return { path: startAtLongestEdge(oriented(pieces[0], mode === 'outside')), leadIn: true };
}

const overlaps = (a: Box, b: Box, pad: number) =>
  a.minX - pad <= b.maxX && b.minX - pad <= a.maxX && a.minY - pad <= b.maxY && b.minY - pad <= a.maxY;

/**
 * A lead-in from `start` to `pierce` fits when the pierce is strictly inside the sheet, the lead-in crosses
 * no cut path (its own only at the start), the pierce keeps kerf/2 from its own path, and the whole lead-in
 * keeps kerf/2 from every other path. Starting on the scrap side and crossing nothing keeps it in scrap.
 */
function leadInFits(start: Pt, pierce: Pt, self: Node, nodes: Node[], settings: NestSettings, kerf: number): boolean {
  if (!(pierce.x > 0 && pierce.x < settings.sheetWidth && pierce.y > 0 && pierce.y < settings.sheetHeight)) {
    return false;
  }
  const clear = kerf / 2;
  const own = self.edges;
  for (let i = 1; i < own.length - 1; i++) {
    if (segmentsIntersect(start, pierce, own[i][0], own[i][1])) return false;
  }
  for (const [a, b] of own) if (pointSegDistance(pierce, a, b) < clear) return false;
  const box = bounds([start, pierce]);
  for (const other of nodes) {
    if (other === self || !overlaps(box, other.box, clear)) continue;
    for (const [a, b] of other.edges) if (segSegDistance(start, pierce, a, b) < clear) return false;
  }
  return true;
}

function placeCut(node: Node, nodes: Node[], settings: NestSettings, kerf: number): { cut: Cut; fits: boolean } {
  const path = node.path as Pt[];
  const base = { instanceId: node.instanceId, contourIndex: node.contourIndex, path };
  if (!node.leadIn) return { cut: { ...base, pierce: path[0], leadInLength: 0, shortened: false }, fits: true };
  const s = path[0];
  const len = Math.hypot(path[1].x - s.x, path[1].y - s.y);
  // left of travel = scrap side
  const n = { x: -(path[1].y - s.y) / len, y: (path[1].x - s.x) / len };
  const min = Math.max(kerf, MIN_LEAD_IN_MM);
  let length = Math.max(settings.leadIn, min);
  let shortened = false;
  for (;;) {
    const pierce = { x: s.x + n.x * length, y: s.y + n.y * length };
    const fits = leadInFits(s, pierce, node, nodes, settings, kerf);
    if (fits || length <= min) return { cut: { ...base, pierce, leadInLength: length, shortened }, fits };
    length = Math.max(length / 2, min);
    shortened = true;
  }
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
  const byInstance: Node[][] = [];

  for (const inst of instances) {
    const part = parts.find((p) => p.id === inst.partId);
    if (!part) {
      problems.push({ instanceId: inst.id, contourIndex: null, message: MISSING_PART });
      continue;
    }
    // instanceOutline is index-aligned with part.contours
    const outlines = instanceOutline(part, inst);
    byInstance.push(
      part.contours.map((c, i): Node => {
        const drawn = outlines[i];
        const tp = torchPath(drawn, c.closed, effectivePierce(part, i), c.role === 'hole', kerf);
        if ('error' in tp) problems.push({ instanceId: inst.id, contourIndex: i, message: tp.error });
        const path = 'error' in tp ? null : tp.path;
        const edges = edgesOf(path || drawn, c.closed && !path);
        return {
          instanceId: inst.id,
          contourIndex: i,
          drawn,
          closed: c.closed,
          area: c.closed ? Math.abs(polygonArea(drawn)) : 0,
          path,
          leadIn: 'error' in tp ? false : tp.leadIn,
          edges,
          box: bounds(path || drawn),
          cut: null,
          parent: null,
          children: [],
        };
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

  for (const node of nodes) {
    if (!node.path) continue;
    const { cut, fits } = placeCut(node, nodes, settings, kerf);
    node.cut = cut;
    if (!fits) problems.push({ instanceId: node.instanceId, contourIndex: node.contourIndex, message: 'lead-in does not fit' });
  }

  const cuts = cutOrder(
    nodes.filter((n) => !n.parent),
    originPoint(settings),
  );
  return { cuts, kerf, problems };
}
