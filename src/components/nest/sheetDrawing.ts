import { polygonArea } from '@/features/nest/geometry/clipper';
import { pierceMark } from '@/features/nest/toolpath/plan';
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
  origin: '#ff0000',
  /** Contours cut on the line or with the kerf on the part side. */
  marked: '#ffa500',
};
const MARK_DASH_PX = [5, 3];

/** Space around the sheet inside the canvas, px. */
const MARGIN_PX = 24;
const ORIGIN_DOT_PX = 5;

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

/** Selected parts are outlined in the highlight; a problem still shows as a red fill underneath. */
function drawInstance(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  placed: PlacedInstance,
  selected: boolean,
  problem: boolean,
) {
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
  if (marked.length === 0) return;
  ctx.beginPath();
  for (const i of marked) tracePath(ctx, view, placed.contours[i], true);
  ctx.strokeStyle = COLORS.marked;
  ctx.lineWidth = 2;
  ctx.setLineDash(MARK_DASH_PX);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Sheet, grid, origin marker and every instance; the selected one last so it sits on top. */
export function drawSheet(
  ctx: CanvasRenderingContext2D,
  view: SheetView,
  settings: NestSettings,
  size: { width: number; height: number },
  placed: PlacedInstance[],
  selectedId: string | null,
  problemIds: ReadonlySet<string>,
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
    else drawInstance(ctx, view, p, false, problemIds.has(p.inst.id));
  }
  if (selected) drawInstance(ctx, view, selected, true, problemIds.has(selected.inst.id));

  const [ox, oy] = toCanvas(view, originCornerPoint(settings.originCorner, settings));
  ctx.beginPath();
  ctx.arc(ox, oy, ORIGIN_DOT_PX, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.origin;
  ctx.fill();
}
