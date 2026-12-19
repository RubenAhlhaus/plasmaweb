import DxfParser from 'dxf-parser';
import type { Contour, Pt } from '../types';
import { bounds, translatePts } from '../geometry/transform';

export type DxfImportResult =
  | { ok: true; contours: Contour[]; warnings: string[] }
  | { ok: false; error: string };

/** Max distance between a flattened curve and the true curve, mm. */
const CHORD_ERROR_MM = 0.01;
/** Endpoints closer than this are the same point when chaining, mm. */
const CHAIN_TOL_MM = 0.01;
/** Consecutive points closer than this are duplicates, mm. */
const DUP_EPS_MM = 1e-6;
const MAX_INSERT_DEPTH = 16;
const TWO_PI = Math.PI * 2;

const SUPPORTED = new Set([
  'LINE',
  'ARC',
  'CIRCLE',
  'LWPOLYLINE',
  'POLYLINE',
  'SPLINE',
  'ELLIPSE',
  'INSERT',
  // sub-records of POLYLINE
  'VERTEX',
  'SEQEND',
]);
const TEXT_TYPES = new Set(['TEXT', 'MTEXT']);

class DxfImportError extends Error {}

// ---------------------------------------------------------------- transforms

/** x' = a*x + c*y + e ; y' = b*x + d*y + f */
type Mat = { a: number; b: number; c: number; d: number; e: number; f: number };
const IDENTITY: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Apply `inner` first, then `outer`. */
function compose(outer: Mat, inner: Mat): Mat {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}
const translation = (x: number, y: number): Mat => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
const scaling = (sx: number, sy: number): Mat => ({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });
const rotation = (deg: number): Mat => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
};
const apply = (m: Mat, x: number, y: number): Pt => ({
  x: m.a * x + m.c * y + m.e,
  y: m.b * x + m.d * y + m.f,
});
/** Largest stretch the matrix applies to any direction (upper bound on length scaling). */
const stretch = (m: Mat) => Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));

// ------------------------------------------------------------------- shapes

type Path = { pts: Pt[]; closed: boolean };

type Raw = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Flatten a CCW/CW circular arc given as centre, radius, start angle and signed sweep. */
function arcPts(cx: number, cy: number, r: number, a0: number, sweep: number, tol: number): Pt[] {
  const maxStep = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tol / r)));
  const n = Math.max(Math.ceil(Math.abs(sweep) / Math.max(maxStep, 1e-3)), Math.ceil(Math.abs(sweep) / (Math.PI / 4)), 1);
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

/** Adaptive flattening of a parametric curve until midpoint sag <= tol. */
function flattenParam(f: (t: number) => Pt, t0: number, t1: number, pieces: number, tol: number): Pt[] {
  const out: Pt[] = [f(t0)];
  const sag = (a: Pt, b: Pt, p: Pt) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
    return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
  };
  const rec = (ta: number, pa: Pt, tb: number, pb: Pt, depth: number) => {
    const probes = [0.25, 0.5, 0.75].map((u) => f(ta + (tb - ta) * u));
    const worst = Math.max(...probes.map((p) => sag(pa, pb, p)));
    if (worst <= tol || depth >= 16) {
      out.push(pb);
      return;
    }
    const tm = (ta + tb) / 2;
    const pm = probes[1];
    rec(ta, pa, tm, pm, depth + 1);
    rec(tm, pm, tb, pb, depth + 1);
  };
  let prevT = t0;
  let prevP = out[0];
  for (let i = 1; i <= pieces; i++) {
    const t = t0 + ((t1 - t0) * i) / pieces;
    const p = i === pieces ? f(t1) : f(t);
    rec(prevT, prevP, t, p, 0);
    prevT = t;
    prevP = p;
  }
  return out;
}

/** Bulge segment p0 -> p1 as points (excluding p0, including p1). */
function bulgePts(p0: Pt, p1: Pt, bulge: number, tol: number): Pt[] {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const d = Math.hypot(dx, dy);
  if (!bulge || d < 1e-12) return [p1];
  const sweep = 4 * Math.atan(bulge);
  const r = (d * (1 + bulge * bulge)) / (4 * Math.abs(bulge));
  const off = (d / 2) * ((1 - bulge * bulge) / (2 * bulge));
  const cx = (p0.x + p1.x) / 2 + (-dy / d) * off;
  const cy = (p0.y + p1.y) / 2 + (dx / d) * off;
  const a0 = Math.atan2(p0.y - cy, p0.x - cx);
  const pts = arcPts(cx, cy, r, a0, sweep, tol);
  pts[pts.length - 1] = p1; // land exactly on the vertex
  return pts.slice(1);
}

/** Points of a (LW)POLYLINE with bulges, in drawing units. */
function polylinePts(vs: Array<{ x: number; y: number; bulge?: number }>, closed: boolean, tol: number): Pt[] {
  const pts: Pt[] = [{ x: vs[0].x, y: vs[0].y }];
  const segs = closed ? vs.length : vs.length - 1;
  for (let i = 0; i < segs; i++) {
    const a = vs[i];
    const b = vs[(i + 1) % vs.length];
    pts.push(...bulgePts({ x: a.x, y: a.y }, { x: b.x, y: b.y }, a.bulge || 0, tol));
  }
  if (closed) pts.pop(); // last point is the first again
  return pts;
}

/** B-spline point via de Boor. */
function deBoor(deg: number, knots: number[], cps: Pt[], t: number, weights?: number[]): Pt {
  const n = cps.length;
  let k = deg;
  while (k < n - 1 && t >= knots[k + 1]) k++;
  if (weights) return deBoorRational(deg, knots, cps, weights, k, t);
  const d = cps.slice(k - deg, k + 1).map((p) => ({ x: p.x, y: p.y }));
  for (let r = 1; r <= deg; r++) {
    for (let j = deg; j >= r; j--) {
      const i = j + k - deg;
      const den = knots[i + deg - r + 1] - knots[i];
      const alpha = den === 0 ? 0 : (t - knots[i]) / den;
      d[j] = { x: (1 - alpha) * d[j - 1].x + alpha * d[j].x, y: (1 - alpha) * d[j - 1].y + alpha * d[j].y };
    }
  }
  return d[deg];
}

/** NURBS point: de Boor on homogeneous (w*x, w*y, w), then divide by w. */
function deBoorRational(deg: number, knots: number[], cps: Pt[], weights: number[], k: number, t: number): Pt {
  const d = cps.slice(k - deg, k + 1).map((p, j) => {
    const w = weights[k - deg + j];
    return { x: p.x * w, y: p.y * w, w };
  });
  for (let r = 1; r <= deg; r++) {
    for (let j = deg; j >= r; j--) {
      const i = j + k - deg;
      const den = knots[i + deg - r + 1] - knots[i];
      const alpha = den === 0 ? 0 : (t - knots[i]) / den;
      d[j] = {
        x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
        y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
        w: (1 - alpha) * d[j - 1].w + alpha * d[j].w,
      };
    }
  }
  return { x: d[deg].x / d[deg].w, y: d[deg].y / d[deg].w };
}

function splinePts(e: Raw, tol: number): Pt[] {
  const cps: Pt[] = (e.controlPoints || []).map((p: Pt) => ({ x: p.x, y: p.y }));
  if (cps.length === 0) {
    throw new DxfImportError(
      'DXF contains a SPLINE defined only by fit points; export it with control points or as polyline/arc geometry',
    );
  }
  let weights: number[] | undefined;
  if (e.rational) {
    weights = e.raw?.weights || [];
    if (!weights || weights.length !== cps.length || weights.some((w) => !(w > 0))) {
      throw new DxfImportError('DXF contains a rational SPLINE whose weights are missing or invalid');
    }
  }
  const deg: number = e.degreeOfSplineCurve;
  const knots: number[] = e.knotValues || [];
  if (!(deg >= 1) || cps.length <= deg || knots.length !== cps.length + deg + 1) {
    throw new DxfImportError('DXF contains a malformed SPLINE (knot vector does not match its control points)');
  }
  const t0 = knots[deg];
  const t1 = knots[cps.length];
  if (!(t1 > t0)) throw new DxfImportError('DXF contains a malformed SPLINE (empty parameter range)');
  // split at every distinct knot so the sag test cannot straddle a knot break
  const breaks = Array.from(new Set(knots.filter((k) => k >= t0 && k <= t1))).sort((a, b) => a - b);
  const f = (t: number) => deBoor(deg, knots, cps, Math.min(t, t1 - 1e-12), weights);
  const out: Pt[] = [];
  for (let i = 0; i + 1 < breaks.length; i++) {
    const seg = flattenParam(f, breaks[i], breaks[i + 1], 4, tol);
    out.push(...(i === 0 ? seg : seg.slice(1)));
  }
  // exact final point (de Boor at the open end is clamped above)
  out[out.length - 1] = deBoor(deg, knots, cps, t1 - 1e-12 * (t1 - t0), weights);
  return out;
}

function ellipsePts(e: Raw, tol: number): Pt[] {
  const c = e.center;
  const mx = e.majorAxisEndPoint.x;
  const my = e.majorAxisEndPoint.y;
  const ratio = e.axisRatio;
  // centre and major axis are WCS; a -Z normal makes the sweep run clockwise seen from +Z
  const ext = e.raw?.ext || {};
  const flip = ocsMirror('ELLIPSE', ext.x, ext.y, ext.z).a < 0 ? -1 : 1;
  const nx = -my * ratio * flip;
  const ny = mx * ratio * flip;
  const t0 = typeof e.startAngle === 'number' ? e.startAngle : 0;
  let t1 = typeof e.endAngle === 'number' ? e.endAngle : TWO_PI;
  while (t1 <= t0) t1 += TWO_PI;
  const f = (t: number): Pt => ({
    x: c.x + Math.cos(t) * mx + Math.sin(t) * nx,
    y: c.y + Math.cos(t) * my + Math.sin(t) * ny,
  });
  return flattenParam(f, t0, t1, 16, tol);
}

/** OCS extrusion: only (0,0,+-1) is supported; -1 mirrors X. Returns the mirror matrix. */
function ocsMirror(type: string, x: unknown, y: unknown, z: unknown): Mat {
  const nx = typeof x === 'number' ? x : 0;
  const ny = typeof y === 'number' ? y : 0;
  const nz = typeof z === 'number' ? z : 1;
  if (Math.abs(nx) > 1e-9 || Math.abs(ny) > 1e-9) {
    throw new DxfImportError(`DXF contains a ${type} on a tilted plane; only flat (XY) drawings are supported`);
  }
  return nz < 0 ? scaling(-1, 1) : IDENTITY;
}

// ------------------------------------------------------------------- import

type Ctx = {
  blocks: Record<string, Raw>;
  blockTypes: Map<string, Set<string>>;
  paths: Path[];
  warnings: string[];
};

function unsupportedError(type: string): DxfImportError {
  return new DxfImportError(
    TEXT_TYPES.has(type)
      ? `DXF contains ${type} entities; export text as geometry`
      : `DXF contains ${type} entities, which cannot be imported; remove them or export plain geometry`,
  );
}

function checkTypes(types: Iterable<string>): void {
  for (const t of types) if (!SUPPORTED.has(t)) throw unsupportedError(t);
}

/**
 * Raw group-code scan: the parser silently skips entity types it does not know
 * (e.g. HATCH), so unsupported entities are detected here instead.
 */
type RawRecord = { type: string; ext: { x?: number; y?: number; z?: number }; weights: number[] };

function scanEntityTypes(text: string): {
  entityTypes: Set<string>;
  blockTypes: Map<string, Set<string>>;
  records: Map<string, RawRecord[]>;
} {
  const lines = text.split(/\r\n|\r|\n/);
  const entityTypes = new Set<string>();
  const blockTypes = new Map<string, Set<string>>();
  /** Raw entity records in file order; key '' = ENTITIES, else block name. */
  const records = new Map<string, RawRecord[]>();
  let cur: RawRecord | null = null;
  let section: string | null = null;
  let block: string | null = null;
  let expectSection = false;
  let expectBlockName = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    const val = lines[i + 1].trim();
    if (code === 0) {
      expectSection = false;
      expectBlockName = false;
      cur = null;
      if (val === 'SECTION') expectSection = true;
      else if (val === 'ENDSEC') section = block = null;
      else if (section === 'BLOCKS' && val === 'BLOCK') expectBlockName = true;
      else if (section === 'BLOCKS' && val === 'ENDBLK') block = null;
      else if (section === 'ENTITIES') {
        entityTypes.add(val);
        cur = { type: val, ext: {}, weights: [] };
        if (!records.has('')) records.set('', []);
        records.get('')?.push(cur);
      } else if (section === 'BLOCKS' && block) {
        blockTypes.get(block)?.add(val);
        cur = { type: val, ext: {}, weights: [] };
        records.get(block)?.push(cur);
      }
    } else if (cur && (code === 210 || code === 220 || code === 230)) {
      cur.ext[code === 210 ? 'x' : code === 220 ? 'y' : 'z'] = parseFloat(val);
    } else if (cur && code === 41 && cur.type === 'SPLINE') {
      cur.weights.push(parseFloat(val));
    } else if (code === 2 && expectSection) {
      section = val;
      expectSection = false;
    } else if (code === 2 && expectBlockName) {
      block = val;
      if (!blockTypes.has(val)) blockTypes.set(val, new Set());
      if (!records.has(val)) records.set(val, []);
      expectBlockName = false;
    }
  }
  return { entityTypes, blockTypes, records };
}

/** Attach the raw scan record (extrusion, spline weights) to each parsed entity, in order. */
function attachRaw(entities: Raw[], recs: RawRecord[] | undefined, where: string): void {
  const flat = (recs || []).filter((r) => r.type !== 'VERTEX' && r.type !== 'SEQEND');
  if (flat.length !== entities.length || flat.some((r, i) => r.type !== entities[i].type)) {
    throw new DxfImportError(`Could not read DXF: entity list in ${where} did not match the parsed geometry`);
  }
  flat.forEach((r, i) => {
    entities[i].raw = r;
  });
}

function addEntities(entities: Raw[], m: Mat, ctx: Ctx, depth: number): void {
  for (const e of entities) addEntity(e, m, ctx, depth);
}

function addEntity(e: Raw, m: Mat, ctx: Ctx, depth: number): void {
  const tol = CHORD_ERROR_MM / Math.max(stretch(m), 1e-12);
  const open = (pts: Pt[]) => ctx.paths.push({ pts: pts.map((p) => apply(m, p.x, p.y)), closed: false });
  const shut = (pts: Pt[]) => ctx.paths.push({ pts: pts.map((p) => apply(m, p.x, p.y)), closed: true });

  switch (e.type) {
    case 'LINE': {
      const [a, b] = e.vertices;
      open([a, b]);
      return;
    }
    case 'CIRCLE': {
      const ext = e.raw?.ext || {};
      const mm = compose(m, ocsMirror('CIRCLE', ext.x, ext.y, ext.z));
      const pts = arcPts(e.center.x, e.center.y, e.radius, 0, TWO_PI, CHORD_ERROR_MM / Math.max(stretch(mm), 1e-12));
      pts.pop(); // closing duplicate
      ctx.paths.push({ pts: pts.map((p) => apply(mm, p.x, p.y)), closed: true });
      return;
    }
    case 'ARC': {
      const mir = ocsMirror('ARC', e.extrusionDirectionX, e.extrusionDirectionY, e.extrusionDirectionZ);
      const a0 = e.startAngle;
      let a1 = e.endAngle;
      while (a1 <= a0) a1 += TWO_PI;
      const mm = compose(m, mir);
      const pts = arcPts(e.center.x, e.center.y, e.radius, a0, a1 - a0, CHORD_ERROR_MM / Math.max(stretch(mm), 1e-12));
      ctx.paths.push({ pts: pts.map((p) => apply(mm, p.x, p.y)), closed: false });
      return;
    }
    case 'LWPOLYLINE': {
      if (!e.vertices || e.vertices.length < 2) return warnSkip(ctx, 'LWPOLYLINE with fewer than 2 vertices');
      const mir = ocsMirror('LWPOLYLINE', e.extrusionDirectionX, e.extrusionDirectionY, e.extrusionDirectionZ);
      const mm = compose(m, mir);
      const pts = polylinePts(e.vertices, !!e.shape, CHORD_ERROR_MM / Math.max(stretch(mm), 1e-12));
      ctx.paths.push({ pts: pts.map((p) => apply(mm, p.x, p.y)), closed: !!e.shape });
      return;
    }
    case 'POLYLINE': {
      if (e.is3dPolygonMesh || e.isPolyfaceMesh) {
        throw new DxfImportError('DXF contains a 3D mesh POLYLINE; only flat 2D geometry is supported');
      }
      if (e.includesSplineFitVertices) {
        throw new DxfImportError('DXF contains a spline-fit POLYLINE; export it as a SPLINE or plain polyline');
      }
      const vs = e.vertices || [];
      if (vs.length < 2) return warnSkip(ctx, 'POLYLINE with fewer than 2 vertices');
      const zs = vs.map((v: Raw) => (typeof v.z === 'number' ? v.z : 0));
      if (Math.max(...zs) - Math.min(...zs) > 1e-6) {
        throw new DxfImportError('DXF contains a 3D POLYLINE with varying height; only flat 2D geometry is supported');
      }
      const ex = e.extrusionDirection || {};
      const mir = ocsMirror('POLYLINE', ex.x, ex.y, ex.z);
      const mm = compose(m, mir);
      const pts = polylinePts(vs, !!e.shape, CHORD_ERROR_MM / Math.max(stretch(mm), 1e-12));
      ctx.paths.push({ pts: pts.map((p) => apply(mm, p.x, p.y)), closed: !!e.shape });
      return;
    }
    case 'SPLINE':
      open(splinePts(e, tol));
      return;
    case 'ELLIPSE':
      open(ellipsePts(e, tol));
      return;
    case 'INSERT':
      return addInsert(e, m, ctx, depth);
    default:
      throw unsupportedError(String(e.type));
  }
}

function warnSkip(ctx: Ctx, what: string): void {
  ctx.warnings.push(`Skipped degenerate ${what}`);
}

function addInsert(e: Raw, m: Mat, ctx: Ctx, depth: number): void {
  if (depth >= MAX_INSERT_DEPTH) throw new DxfImportError('DXF blocks are nested too deeply (recursive INSERT?)');
  const block = ctx.blocks[e.name];
  if (!block) throw new DxfImportError(`DXF INSERT references unknown block "${e.name}"`);
  checkTypes(ctx.blockTypes.get(e.name) || []);
  if (block.rawMismatch) throw block.rawMismatch;
  // INSERT geometry is expressed in the insert's OCS; -Z mirrors X
  const ext = e.raw?.ext || {};
  const outer = compose(m, ocsMirror('INSERT', ext.x, ext.y, ext.z));
  const base = block.position || { x: 0, y: 0 };
  const sx = typeof e.xScale === 'number' ? e.xScale : 1;
  const sy = typeof e.yScale === 'number' ? e.yScale : 1;
  const cols = Math.max(1, e.columnCount || 1);
  const rows = Math.max(1, e.rowCount || 1);
  const cs = e.columnSpacing || 0;
  const rs = e.rowSpacing || 0;
  const pos = e.position || { x: 0, y: 0 };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // array offsets live in the insert's rotated frame, unscaled
      const local = compose(
        translation(pos.x, pos.y),
        compose(rotation(e.rotation || 0), compose(translation(c * cs, r * rs), compose(scaling(sx, sy), translation(-base.x, -base.y)))),
      );
      addEntities(block.entities || [], compose(outer, local), ctx, depth + 1);
    }
  }
}

// ----------------------------------------------------------------- chaining

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function dedupe(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) if (out.length === 0 || dist(out[out.length - 1], p) > DUP_EPS_MM) out.push(p);
  return out;
}

function chain(open: Pt[][]): Pt[][] {
  const used = new Array<boolean>(open.length).fill(false);
  const result: Pt[][] = [];
  const closedNow = (c: Pt[]) => c.length >= 3 && dist(c[0], c[c.length - 1]) <= CHAIN_TOL_MM;

  /** Nearest unused segment end to `at`; returns index and whether it must be reversed to attach. */
  const findNext = (at: Pt, atTail: boolean) => {
    let best = -1;
    let bestD = CHAIN_TOL_MM;
    let flip = false;
    for (let j = 0; j < open.length; j++) {
      if (used[j]) continue;
      const s = open[j][0];
      const t = open[j][open[j].length - 1];
      const ds = dist(at, s);
      const dt = dist(at, t);
      if (ds <= bestD) {
        best = j;
        bestD = ds;
        flip = !atTail; // tail attaches s-first; head attaches t-first
      }
      if (dt <= bestD && dt < ds) {
        best = j;
        bestD = dt;
        flip = atTail;
      }
    }
    return { best, flip };
  };

  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    let c = open[i].slice();
    for (const atTail of [true, false]) {
      while (!closedNow(c)) {
        const { best, flip } = findNext(atTail ? c[c.length - 1] : c[0], atTail);
        if (best < 0) break;
        used[best] = true;
        const seg = open[best].slice();
        if (flip) seg.reverse();
        // seg now starts at the join (tail case) or ends at it (head case)
        c = atTail ? c.concat(seg.slice(1)) : seg.slice(0, -1).concat(c);
      }
    }
    result.push(c);
  }
  return result;
}

// --------------------------------------------------------------------- main

const UNIT_NAMES: Record<number, string> = {
  2: 'feet',
  3: 'miles',
  5: 'centimeters',
  6: 'meters',
  7: 'kilometers',
  8: 'microinches',
  9: 'mils',
  10: 'yards',
  14: 'decimeters',
};

export function importDxf(text: string): DxfImportResult {
  try {
    return doImport(text);
  } catch (err) {
    if (err instanceof DxfImportError) return { ok: false, error: err.message };
    return { ok: false, error: `Could not read DXF: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function doImport(text: string): DxfImportResult {
  const { entityTypes, blockTypes, records } = scanEntityTypes(text);
  checkTypes(entityTypes);

  let dxf: Raw | null | undefined;
  try {
    dxf = new DxfParser().parseSync(text) as Raw | null | undefined;
  } catch (err) {
    throw new DxfImportError(`Could not read DXF: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!dxf || !Array.isArray(dxf.entities)) throw new DxfImportError('Could not read DXF: no ENTITIES section found');

  attachRaw(dxf.entities, records.get(''), 'ENTITIES');
  for (const name of Object.keys(dxf.blocks || {})) {
    if (Array.isArray(dxf.blocks[name].entities)) {
      try {
        attachRaw(dxf.blocks[name].entities, records.get(name), `block "${name}"`);
      } catch (err) {
        // an unused block must not break an otherwise valid file; the error is raised if it is inserted
        dxf.blocks[name].rawMismatch = err;
      }
    }
  }

  const warnings: string[] = [];
  const units = Number(dxf.header?.$INSUNITS ?? 0);
  let unitScale = 1;
  if (units === 1) {
    unitScale = 25.4;
  } else if (units === 0 || Number.isNaN(units)) {
    warnings.push('DXF has no units set; assuming millimetres');
  } else if (units !== 4) {
    const name = UNIT_NAMES[units] ? ` (${UNIT_NAMES[units]})` : '';
    throw new DxfImportError(`DXF units not supported: $INSUNITS ${units}${name}; export in millimetres or inches`);
  }

  const ctx: Ctx = { blocks: dxf.blocks || {}, blockTypes, paths: [], warnings };
  addEntities(dxf.entities, scaling(unitScale, unitScale), ctx, 0);

  const contours: Contour[] = [];
  const openPaths: Pt[][] = [];
  let degenerate = 0;
  for (const path of ctx.paths) {
    const pts = dedupe(path.pts);
    if (path.closed) {
      if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) <= CHAIN_TOL_MM) pts.pop();
      if (pts.length < 3) degenerate++;
      else contours.push({ pts, closed: true });
    } else if (pts.length < 2) {
      degenerate++;
    } else {
      openPaths.push(pts);
    }
  }
  for (const pts of chain(openPaths)) {
    if (pts.length >= 3 && dist(pts[0], pts[pts.length - 1]) <= CHAIN_TOL_MM) {
      pts.pop();
      if (pts.length < 3) degenerate++;
      else contours.push({ pts, closed: true });
    } else if (pts.length < 2) {
      degenerate++;
    } else {
      contours.push({ pts, closed: false });
    }
  }
  if (degenerate > 0) warnings.push(`Ignored ${degenerate} zero-size shape${degenerate === 1 ? '' : 's'}`);
  if (contours.length === 0) throw new DxfImportError('DXF contains no cuttable geometry');

  const b = bounds(contours.flatMap((c) => c.pts));
  const normalised = contours.map((c) => ({ pts: translatePts(c.pts, -b.minX, -b.minY), closed: c.closed }));
  return { ok: true, contours: normalised, warnings };
}
