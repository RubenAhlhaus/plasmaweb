import { polygonArea } from '@/features/nest/geometry/clipper';
import { bounds } from '@/features/nest/geometry/transform';
import { pierceMark, type PlanProblem } from '@/features/nest/toolpath/plan';
import type { Instance, NestSettings, OriginCorner, PartDef, Pt } from '@/features/nest/types';

/** Sheet mm to canvas px: x right, y up (sheet origin bottom-left drawn at bottom-left). */
export type SheetView = { scale: number; offsetX: number; offsetY: number };

export type PlacedInstance = { inst: Instance; part: PartDef; contours: Pt[][]; outer: Pt[] | undefined };

/** QtPlasmaC theme colours plasmaweb applies (index.css `--primary`, `--destructive`). */
const COLORS = {
  sheet: '#2a2a22',
  sheetEdge: 'rgba(255, 238, 6, 0.55)',
  grid: 'rgba(255, 255, 255, 0.08)',
  part: '#d4d4c8',
  partFill: 'rgba(212, 212, 200, 0.10)',
  selected: '#ffee06',
  selectedFill: 'rgba(255, 238, 6, 0.16)',
  problem: '#ff3b30',
  problemFill: 'rgba(255, 59, 48, 0.16)',
  /** Lost material: strong enough to read against the part fill. */
  regionFill: 'rgba(255, 59, 48, 0.6)',
  /** Material cut on the line instead (AUTO_LINE): warned, not refused. */
  warnRegionFill: 'rgba(255, 165, 0, 0.55)',
  origin: '#ff0000',
  /** Contours cut on the line or with the kerf on the part side. */
  marked: '#ffa500',
};
const MARK_DASH_PX = [5, 3];

/** Space around the sheet inside the canvas, px. */
const MARGIN_PX = 24;
const ORIGIN_DOT_PX = 5;
/** Ring drawn around each lost region so a sub-millimetre feature is findable on a whole-sheet view, px. */
const REGION_RING_MIN_PX = 10;
const REGION_RING_PAD_PX = 6;

/**
 * What to paint on one instance: red for the whole part, single contours, or only the areas the kerf loses;
 * amber for contours with a warning (pierced or cut on the line), with the areas that caused it.
 */
export type InstanceProblems = {
  whole: boolean;
  contours: Set<number>;
  regions: Pt[][];
  warned: Set<number>;
  warnRegions: Pt[][];
};

export function problemsByInstance(
  problems: readonly PlanProblem[],
  warnings: readonly PlanProblem[] = [],
): Map<string, InstanceProblems> {
  const out = new Map<string, InstanceProblems>();
  const entry = (id: string) => {
    let e = out.get(id);
    if (!e) {
      e = { whole: false, contours: new Set(), regions: [], warned: new Set(), warnRegions: [] };
      out.set(id, e);
    }
    return e;
  };
  for (const p of problems) {
    if (p.instanceId === '') continue;
    const e = entry(p.instanceId);
    if (p.regions && p.regions.length > 0) e.regions.push(...p.regions);
    else if (p.contourIndex !== null) e.contours.add(p.contourIndex);
    else e.whole = true;
  }
  for (const w of warnings) {
    if (w.instanceId === '' || w.contourIndex === null) continue;
    const e = entry(w.instanceId);
    e.warned.add(w.contourIndex);
    if (w.regions) e.warnRegions.push(...w.regions);
  }
  return out;
}

export function fitSheet(settings: NestSettings, width: number, height: number): SheetView {
  const scale = Math.max(
    1e-6,
    Math.min((width - 2 * MARGIN_PX) / settings.sheetWidth, (height - 2 * MARGIN_PX) / settings.sheetHeight),
  );
  return {
    scale,
    offsetX: (width - settings.sheetWidth * scale) / 2,
    offsetY: (height + settings.sheetHeight * scale) / 2,
  };
}

/** Zoom limits relative to the fitted view: never smaller than the whole sheet, up to MAX_ZOOM x. */
export const MAX_ZOOM = 40;

/**
 * `view` scaled by `factor` about canvas point (cx, cy), which keeps the same sheet point under it. The scale
 * stays between `fit`'s and MAX_ZOOM x `fit`'s; at the fitted scale it returns `fit` itself, so zooming all the
 * way out recentres the sheet.
 */
export function zoomAt(view: SheetView, fit: SheetView, cx: number, cy: number, factor: number): SheetView {
  const scale = Math.min(fit.scale * MAX_ZOOM, Math.max(fit.scale, view.scale * factor));
  if (scale <= fit.scale * (1 + 1e-9)) return fit;
  const p = toSheet(view, cx, cy);
  return { scale, offsetX: cx - p.x * scale, offsetY: cy + p.y * scale };
}

/** `view` moved by (dx, dy) canvas px; the fitted view doesn't pan. */
export function panBy(view: SheetView, fit: SheetView, dx: number, dy: number): SheetView {
  if (view === fit) return fit;
  return { ...view, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy };
}

export function toCanvas(view: SheetView, p: Pt): [number, number] {
  return [view.offsetX + p.x * view.scale, view.offsetY - p.y * view.scale];
}

export function toSheet(view: SheetView, cx: number, cy: number): Pt {
  return { x: (cx - view.offsetX) / view.scale, y: (view.offsetY - cy) / view.scale };
}

/** The part's outer outline: its depth-0 closed contour, else its largest closed one. */
export function outerContourIndex(part: PartDef): number {
  const i = part.contours.findIndex((c) => c.closed && c.depth === 0);
  if (i >= 0) return i;
  let best = -1;
  part.contours.forEach((c, j) => {
    if (!c.closed) return;
    if (best < 0 || Math.abs(polygonArea(c.pts)) > Math.abs(polygonArea(part.contours[best].pts))) best = j;
  });
  return best;
}

export function originCornerPoint(corner: OriginCorner, settings: NestSettings): Pt {
  return {
    x: corner.endsWith('right') ? settings.sheetWidth : 0,
    y: corner.startsWith('top') ? settings.sheetHeight : 0,
  };
}

function tracePath(ctx: CanvasRenderingContext2D, view: SheetView, pts: Pt[], closed: boolean) {
  pts.forEach((p, i) => {
    const [x, y] = toCanvas(view, p);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  if (closed) ctx.closePath();
}

function drawGrid(ctx: CanvasRenderingContext2D, view: SheetView, settings: NestSettings) {
  const step = settings.gridSpacing;
  if (!(step > 0)) return;
  ctx.beginPath();
  for (let x = step; x < settings.sheetWidth; x += step) {
    tracePath(ctx, view, [{ x, y: 0 }, { x, y: settings.sheetHeight }], false);
  }
  for (let y = step; y < settings.sheetHeight; y += step) {
    tracePath(ctx, view, [{ x: 0, y }, { x: settings.sheetWidth, y }], false);
  }
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.stroke();
}

/**
 * Selected parts are outlined in the highlight. A whole-part problem still shows as a red fill underneath;
 * a contour problem reddens only that contour, and lost areas are filled and ringed on top.
 */
function drawInstance(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  placed: PlacedInstance,
  selected: boolean,
  issues: InstanceProblems | undefined,
) {
  const problem = issues?.whole ?? false;
  const stroke = selected ? COLORS.selected : problem ? COLORS.problem : COLORS.part;
  const fill = problem ? COLORS.problemFill : selected ? COLORS.selectedFill : COLORS.partFill;

  // Fill the material (closed contours with even-odd, so holes stay open).
  ctx.beginPath();
  placed.part.contours.forEach((c, i) => {
    if (c.closed) tracePath(ctx, view, placed.contours[i], true);
  });
  ctx.fillStyle = fill;
  ctx.fill('evenodd');

  ctx.beginPath();
  placed.part.contours.forEach((c, i) => tracePath(ctx, view, placed.contours[i], c.closed));
  ctx.strokeStyle = stroke;
  ctx.lineWidth = selected || problem ? 2 : 1.25;
  ctx.setLineDash(placed.inst.locked ? [6, 4] : []);
  ctx.stroke();
  ctx.setLineDash([]);

  // Dashed amber over contours cut on the line or with the kerf on the part side.
  const marked = placed.part.contours.map((_, i) => i).filter((i) => pierceMark(placed.part, i) !== null);
  if (marked.length > 0) {
    ctx.beginPath();
    for (const i of marked) tracePath(ctx, view, placed.contours[i], true);
    ctx.strokeStyle = COLORS.marked;
    ctx.lineWidth = 2;
    ctx.setLineDash(MARK_DASH_PX);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (issues) drawIssues(ctx, view, placed, issues);
}

function drawIssues(ctx: CanvasRenderingContext2D, view: SheetView, placed: PlacedInstance, issues: InstanceProblems) {
  if (issues.warned.size > 0) {
    ctx.beginPath();
    for (const i of issues.warned) {
      const c = placed.part.contours[i];
      if (c) tracePath(ctx, view, placed.contours[i], c.closed);
    }
    ctx.strokeStyle = COLORS.marked;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  if (issues.contours.size > 0) {
    ctx.beginPath();
    for (const i of issues.contours) {
      const c = placed.part.contours[i];
      if (c) tracePath(ctx, view, placed.contours[i], c.closed);
    }
    ctx.strokeStyle = COLORS.problem;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  drawRegions(ctx, view, issues.warnRegions, COLORS.warnRegionFill, COLORS.marked);
  drawRegions(ctx, view, issues.regions, COLORS.regionFill, COLORS.problem);
}

/** Areas filled and outlined, each ringed so a sub-millimetre one is findable on a whole-sheet view. */
function drawRegions(ctx: CanvasRenderingContext2D, view: SheetView, regions: Pt[][], fill: string, stroke: string) {
  if (regions.length === 0) return;
  ctx.beginPath();
  for (const r of regions) tracePath(ctx, view, r, true);
  ctx.fillStyle = fill;
  ctx.fill('nonzero');
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.beginPath();
  for (const r of regions) {
    const b = bounds(r);
    const [cx, cy] = toCanvas(view, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
    const radius = Math.max(
      REGION_RING_MIN_PX,
      (Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / 2) * view.scale + REGION_RING_PAD_PX,
    );
    ctx.moveTo(cx + radius, cy);
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Sheet, grid, origin marker and every instance; the selected one last so it sits on top. */
export function drawSheet(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  settings: NestSettings,
  size: { width: number; height: number },
  placed: PlacedInstance[],
  selectedId: string | null,
  problems: ReadonlyMap<string, InstanceProblems>,
) {
  ctx.clearRect(0, 0, size.width, size.height);

  const [sx, sy] = toCanvas(view, { x: 0, y: settings.sheetHeight });
  const sw = settings.sheetWidth * view.scale;
  const sh = settings.sheetHeight * view.scale;
  ctx.fillStyle = COLORS.sheet;
  ctx.fillRect(sx, sy, sw, sh);
  drawGrid(ctx, view, settings);
  ctx.strokeStyle = COLORS.sheetEdge;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(sx, sy, sw, sh);

  let selected: PlacedInstance | null = null;
  for (const p of placed) {
    if (p.inst.id === selectedId) selected = p;
    else drawInstance(ctx, view, p, false, problems.get(p.inst.id));
  }
  if (selected) drawInstance(ctx, view, selected, true, problems.get(selected.inst.id));

  const [ox, oy] = toCanvas(view, originCornerPoint(settings.originCorner, settings));
  ctx.beginPath();
  ctx.arc(ox, oy, ORIGIN_DOT_PX, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.origin;
  ctx.fill();
}
