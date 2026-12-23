import { polygonArea } from '@/features/nest/geometry/clipper';
import { bounds } from '@/features/nest/geometry/transform';
import { pierceMark, type Cut, type PlanProblem } from '@/features/nest/toolpath/plan';

import { issueColor, OUT_OF_TRAVEL_COLOR, withAlpha } from './issueColors';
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
  origin: '#ff0000',
  /** Contours cut on the line or with the kerf on the part side. */
  marked: '#ffa500',
  /** Disabled (already cut) parts: a faint outline, hatched, so they read as material that's gone. */
  disabled: 'rgba(212, 212, 200, 0.35)',
  disabledHatch: 'rgba(212, 212, 200, 0.12)',
};
/** Spacing of the hatch over disabled parts, px. */
const DISABLED_HATCH_PX = 8;
const MARK_DASH_PX = [5, 3];

/** Pierce markers in pierce-pick mode, px. */
const PIERCE_DOT_PX = 5;

/** Space around the sheet inside the canvas, px. */
const MARGIN_PX = 24;
const ORIGIN_DOT_PX = 5;
/** Ring drawn around each lost region so a sub-millimetre feature is findable on a whole-sheet view, px. */
const REGION_RING_MIN_PX = 10;
const REGION_RING_PAD_PX = 6;

/** An area the kerf affects, and the colour of the message about it. */
export type IssueRegion = { pts: Pt[]; color: string };

/**
 * What to paint on one instance, each in its message's colour (issueColor): the whole part, single contours,
 * or only the areas the kerf affects. `whole` and each contour keep the first error's colour; a contour with
 * several warnings shows each of them.
 */
export type InstanceProblems = {
  whole: string | null;
  contours: Map<number, string>;
  regions: IssueRegion[];
  warned: Map<number, string[]>;
  warnRegions: IssueRegion[];
};

export function problemsByInstance(
  problems: readonly PlanProblem[],
  warnings: readonly PlanProblem[] = [],
): Map<string, InstanceProblems> {
  const out = new Map<string, InstanceProblems>();
  const entry = (id: string) => {
    let e = out.get(id);
    if (!e) {
      e = { whole: null, contours: new Map(), regions: [], warned: new Map(), warnRegions: [] };
      out.set(id, e);
    }
    return e;
  };
  for (const p of problems) {
    if (p.instanceId === '') continue;
    const e = entry(p.instanceId);
    const color = issueColor(p.message, 'error');
    if (p.regions && p.regions.length > 0) e.regions.push(...p.regions.map((pts) => ({ pts, color })));
    else if (p.contourIndex !== null) {
      if (!e.contours.has(p.contourIndex)) e.contours.set(p.contourIndex, color);
    } else if (e.whole === null) e.whole = color;
  }
  for (const w of warnings) {
    if (w.instanceId === '' || w.contourIndex === null) continue;
    const e = entry(w.instanceId);
    const color = issueColor(w.message, 'warning');
    const list = e.warned.get(w.contourIndex) ?? [];
    if (!list.includes(color)) e.warned.set(w.contourIndex, [...list, color]);
    if (w.regions) e.warnRegions.push(...w.regions.map((pts) => ({ pts, color })));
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

/** A disabled part: hatched and faintly outlined (in the highlight when selected), with no marks or issues. */
function drawDisabled(ctx: CanvasRenderingContext2D, view: SheetView, placed: PlacedInstance, selected: boolean) {
  const material = () => {
    ctx.beginPath();
    placed.part.contours.forEach((c, i) => {
      if (c.closed) tracePath(ctx, view, placed.contours[i], true);
    });
  };
  const b = bounds(placed.contours.flat());
  const [x0, y0] = toCanvas(view, { x: b.minX, y: b.maxY });
  const [x1, y1] = toCanvas(view, { x: b.maxX, y: b.minY });
  ctx.save();
  material();
  ctx.clip('evenodd');
  ctx.beginPath();
  for (let d = -(y1 - y0); d < x1 - x0; d += DISABLED_HATCH_PX) {
    ctx.moveTo(x0 + d, y1);
    ctx.lineTo(x0 + d + (y1 - y0), y0);
  }
  ctx.strokeStyle = COLORS.disabledHatch;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  ctx.beginPath();
  placed.part.contours.forEach((c, i) => tracePath(ctx, view, placed.contours[i], c.closed));
  ctx.strokeStyle = selected ? COLORS.selected : COLORS.disabled;
  ctx.lineWidth = selected ? 2 : 1.25;
  ctx.stroke();
}

/**
 * Selected parts are outlined in the highlight. A whole-part problem still shows as a fill in its colour
 * underneath; a contour problem colours only that contour, and affected areas are filled and ringed on top.
 */
function drawInstance(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  placed: PlacedInstance,
  selected: boolean,
  issues: InstanceProblems | undefined,
) {
  if (placed.inst.disabled) {
    drawDisabled(ctx, view, placed, selected);
    return;
  }
  const whole = issues?.whole ?? null;
  const problem = whole !== null;
  const stroke = selected ? COLORS.selected : whole ?? COLORS.part;
  const fill = whole ? withAlpha(whole, 0.16) : selected ? COLORS.selectedFill : COLORS.partFill;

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

/** Warning dash: a contour with two warnings shows the second dashed over the first. */
const SECOND_WARNING_DASH_PX = [6, 6];

function drawIssues(ctx: CanvasRenderingContext2D, view: SheetView, placed: PlacedInstance, issues: InstanceProblems) {
  const strokeContour = (i: number, color: string, dash: number[]) => {
    const c = placed.part.contours[i];
    if (!c) return;
    ctx.beginPath();
    tracePath(ctx, view, placed.contours[i], c.closed);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  for (const [i, colors] of issues.warned) colors.forEach((color, k) => strokeContour(i, color, k === 0 ? [] : SECOND_WARNING_DASH_PX));
  for (const [i, color] of issues.contours) strokeContour(i, color, []);
  drawRegions(ctx, view, issues.warnRegions, 0.55);
  drawRegions(ctx, view, issues.regions, 0.6);
}

/** Areas filled and outlined in their colours, each ringed so a sub-millimetre one is findable on a whole sheet. */
function drawRegions(ctx: CanvasRenderingContext2D, view: SheetView, regions: IssueRegion[], fillAlpha: number) {
  for (const { pts, color } of regions) {
    ctx.beginPath();
    tracePath(ctx, view, pts, true);
    ctx.fillStyle = withAlpha(color, fillAlpha);
    ctx.fill('nonzero');
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    const b = bounds(pts);
    const [cx, cy] = toCanvas(view, { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
    const radius = Math.max(
      REGION_RING_MIN_PX,
      (Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / 2) * view.scale + REGION_RING_PAD_PX,
    );
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/** Sheet-coordinate rectangle the torch can reach (see reachableArea). */
export type ReachArea = { minX: number; maxX: number; minY: number; maxY: number };

/**
 * Shades the part of the sheet outside `reach` and outlines the reach edge with a dashed line, so parts can be
 * kept where the torch gets to. Draws nothing when the whole sheet is reachable.
 */
function drawReach(ctx: CanvasRenderingContext2D, view: SheetView, settings: NestSettings, reach: ReachArea) {
  if (reach.minX <= 0 && reach.minY <= 0 && reach.maxX >= settings.sheetWidth && reach.maxY >= settings.sheetHeight) {
    return;
  }
  const [sx, sy] = toCanvas(view, { x: 0, y: settings.sheetHeight });
  const sw = settings.sheetWidth * view.scale;
  const sh = settings.sheetHeight * view.scale;
  const [rx0, ry0] = toCanvas(view, { x: reach.minX, y: reach.maxY });
  const [rx1, ry1] = toCanvas(view, { x: reach.maxX, y: reach.minY });
  ctx.save();
  ctx.beginPath();
  ctx.rect(sx, sy, sw, sh);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(sx, sy, sw, sh);
  ctx.rect(rx0, ry0, rx1 - rx0, ry1 - ry0);
  ctx.fillStyle = withAlpha(OUT_OF_TRAVEL_COLOR, 0.18);
  ctx.fill('evenodd');
  ctx.strokeStyle = OUT_OF_TRAVEL_COLOR;
  ctx.lineWidth = 1.5;
  ctx.setLineDash(MARK_DASH_PX);
  ctx.strokeRect(rx0, ry0, rx1 - rx0, ry1 - ry0);
  ctx.setLineDash([]);
  ctx.restore();
}

/**
 * Sheet, grid, origin marker and every instance; the selected one last so it sits on top. With `reach`, the
 * part of the sheet the torch can't reach is shaded.
 */
export function drawSheet(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  settings: NestSettings,
  size: { width: number; height: number },
  placed: PlacedInstance[],
  selectedId: string | null,
  problems: ReadonlyMap<string, InstanceProblems>,
  reach: ReachArea | null = null,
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
  if (reach) drawReach(ctx, view, settings, reach);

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

/**
 * Where each cut pierces and its lead-in, for picking pierce spots: a filled dot for a spot the user chose
 * (`chosen` holds those contour indices), a hollow one where it was placed automatically.
 */
export function drawPierces(ctx: CanvasRenderingContext2D, view: SheetView, cuts: Cut[], chosen: ReadonlySet<number>) {
  for (const cut of cuts) {
    const [px, py] = toCanvas(view, cut.pierce);
    const [sx, sy] = toCanvas(view, cut.path[0]);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(sx, sy);
    ctx.strokeStyle = COLORS.selected;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px, py, PIERCE_DOT_PX, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.selected;
    if (chosen.has(cut.contourIndex)) {
      ctx.fillStyle = COLORS.selected;
      ctx.fill();
    } else {
      ctx.fillStyle = COLORS.sheet;
      ctx.fill();
    }
    ctx.stroke();
  }
}
