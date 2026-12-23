import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { pointInPolygon } from '@/features/nest/geometry/clipper';
import { bounds } from '@/features/nest/geometry/transform';
import { instanceOutline, useNestStore } from '@/features/nest/layout/nestStore';
import { pierceMark } from '@/features/nest/toolpath/plan';
import type { PartDef, Pt } from '@/features/nest/types';

import {
  drawSheet,
  fitSheet,
  outerContourIndex,
  panBy,
  toCanvas,
  toSheet,
  zoomAt,
  type InstanceProblems,
  type PlacedInstance,
  type SheetView,
} from './sheetDrawing';

export type NestSheetCanvasProps = {
  /** Instances with a validation problem, drawn in red. */
  problems: ReadonlyMap<string, InstanceProblems>;
  /** False while auto-arrange owns the positions: taps still select, drags don't move. */
  editable: boolean;
  /** Floated beside the selected instance. */
  toolbar?: ReactNode;
};

const zoomButtonClass =
  'min-w-8 rounded border border-border/50 bg-background/80 px-2 py-1 text-sm text-foreground hover:bg-muted disabled:opacity-40';

/** Space between the selected part's bounding box and the toolbar, px. */
const TOOLBAR_GAP_PX = 10;
/** Toolbar footprint used to keep it inside the sheet area, px. */
const TOOLBAR_W_PX = 52;
const TOOLBAR_H_PX = 360;

/** Unrotated width and height of the part, mm. */
function partSize(part: PartDef): { w: number; h: number } {
  const pts = part.contours.flatMap((c) => c.pts);
  const b = bounds(pts);
  return { w: b.maxX - b.minX, h: b.maxY - b.minY };
}

type Drag = { id: string; pointerId: number; dx: number; dy: number };
type Pan = { pointerId: number; x: number; y: number };
type Pinch = { dist: number; midX: number; midY: number; view: SheetView };

/** Wheel zoom per pixel of deltaY (a mouse notch is about 100 px: about 1.16x). */
const WHEEL_ZOOM_PER_PX = 0.0015;
/** Zoom per press of the + / - buttons. */
const BUTTON_ZOOM = 1.5;

/**
 * The sheet and the parts on it. Canvas2D with Y up (sheet origin bottom-left on screen), fitted
 * to the container. Tapping a part selects it; dragging moves the selected part unless it is locked.
 * Hit-testing uses each instance's outer outline, so a tap in a hole misses its part.
 *
 * Zoom: mouse wheel or trackpad pinch about the cursor, two-finger pinch on a touchscreen, or the + / - /
 * Fit buttons. While zoomed in, dragging empty sheet, or dragging anywhere with the right or middle button, pans.
 */
export function NestSheetCanvas({ problems, editable, toolbar }: NestSheetCanvasProps) {
  const { t } = useTranslation('plasma');
  const parts = useNestStore((s) => s.parts);
  const instances = useNestStore((s) => s.instances);
  const selectedId = useNestStore((s) => s.selectedId);
  const settings = useNestStore((s) => s.settings);
  const select = useNestStore((s) => s.select);
  const move = useNestStore((s) => s.move);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const panRef = useRef<Pan | null>(null);
  const pinchRef = useRef<Pinch | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoomed, setZoomed] = useState<SheetView | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit: SheetView | null = useMemo(
    () => (size.width > 0 && size.height > 0 ? fitSheet(settings, size.width, size.height) : null),
    [settings, size.width, size.height],
  );
  // A new sheet size or canvas size starts from the whole sheet again.
  useEffect(() => setZoomed(null), [fit]);
  const view = fit && zoomed ? zoomed : fit;
  const viewRef = useRef(view);
  viewRef.current = view;

  const zoomBy = useCallback(
    (factor: number, cx: number, cy: number) => {
      const current = viewRef.current;
      if (!fit || !current) return;
      const next = zoomAt(current, fit, cx, cy, factor);
      setZoomed(next === fit ? null : next);
    },
    [fit],
  );

  // Native listener: React's wheel handler is passive, so it can't stop the page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY * WHEEL_ZOOM_PER_PX), e.clientX - rect.left, e.clientY - rect.top);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  /** Every instance's contours in sheet mm, drawing order (later = on top). */
  const placed = useMemo((): PlacedInstance[] => {
    const byId = new Map<string, PartDef>(parts.map((p) => [p.id, p]));
    return instances.flatMap((inst) => {
      const part = byId.get(inst.partId);
      if (!part) return [];
      const contours = instanceOutline(part, inst);
      return [{ inst, part, contours, outer: contours[outerContourIndex(part)] }];
    });
  }, [parts, instances]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !view) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawSheet(ctx, view, settings, size, placed, selectedId, problems);
  }, [view, settings, size, placed, selectedId, problems]);

  const sheetPoint = useCallback(
    (e: PointerEvent<HTMLCanvasElement>): Pt | null => {
      if (!view) return null;
      const rect = e.currentTarget.getBoundingClientRect();
      return toSheet(view, e.clientX - rect.left, e.clientY - rect.top);
    },
    [view],
  );

  const local = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /** Two pointers down: pinch from here, and whatever one pointer was doing stops. */
  const startPinch = () => {
    const [a, b] = Array.from(pointersRef.current.values());
    if (!a || !b || !view) return;
    dragRef.current = null;
    panRef.current = null;
    pinchRef.current = {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      view,
    };
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.set(e.pointerId, local(e));
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (pointersRef.current.size === 2) {
      startPinch();
      return;
    }
    if (pointersRef.current.size > 2) return;
    // middle or right button: pan, whatever is under the pointer
    if (e.button === 1 || e.button === 2) {
      panRef.current = { pointerId: e.pointerId, ...local(e) };
      return;
    }
    const p = sheetPoint(e);
    if (!p) return;
    let hit: PlacedInstance | null = null;
    for (let i = placed.length - 1; i >= 0; i--) {
      const outer = placed[i].outer;
      if (outer && pointInPolygon(p, outer) !== 0) {
        hit = placed[i];
        break;
      }
    }
    select(hit ? hit.inst.id : null);
    if (!hit) {
      panRef.current = { pointerId: e.pointerId, ...local(e) };
      return;
    }
    if (!editable || hit.inst.locked) return;
    dragRef.current = { id: hit.inst.id, pointerId: e.pointerId, dx: p.x - hit.inst.x, dy: p.y - hit.inst.y };
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const here = local(e);
    pointersRef.current.set(e.pointerId, here);

    const pinch = pinchRef.current;
    if (pinch && fit) {
      const [a, b] = Array.from(pointersRef.current.values());
      if (!a || !b) return;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const scaled = zoomAt(pinch.view, fit, pinch.midX, pinch.midY, Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist);
      const next = panBy(scaled, fit, midX - pinch.midX, midY - pinch.midY);
      setZoomed(next === fit ? null : next);
      return;
    }

    const pan = panRef.current;
    if (pan && pan.pointerId === e.pointerId && fit && view) {
      const next = panBy(view, fit, here.x - pan.x, here.y - pan.y);
      panRef.current = { pointerId: e.pointerId, ...here };
      setZoomed(next === fit ? null : next);
      return;
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const p = sheetPoint(e);
    if (p) move(drag.id, p.x - drag.dx, p.y - drag.dy);
  };

  const endDrag = (e: PointerEvent<HTMLCanvasElement>) => {
    pointersRef.current.delete(e.pointerId);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (panRef.current?.pointerId === e.pointerId) panRef.current = null;
    if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
  };

  // A drag must not outlive edit mode (auto-arrange starting mid-drag).
  useEffect(() => {
    if (!editable) dragRef.current = null;
  }, [editable]);

  const anyMarked = useMemo(
    () => placed.some((p) => p.part.contours.some((_, i) => pierceMark(p.part, i) !== null)),
    [placed],
  );

  const selected = placed.find((p) => p.inst.id === selectedId);
  let toolbarPos = { left: TOOLBAR_GAP_PX, top: TOOLBAR_GAP_PX };
  if (selected && view) {
    // Anchor to the circle the part sweeps as it turns (about its bbox centre, as instanceOutline rotates), so
    // the toolbar stays put while rotating instead of following the rotated outline's width.
    const b = partSize(selected.part);
    const [cx, cy] = toCanvas(view, { x: selected.inst.x + b.w / 2, y: selected.inst.y + b.h / 2 });
    const r = (Math.hypot(b.w, b.h) / 2) * view.scale;
    const minX = cx - r;
    const maxX = cx + r;
    const minY = cy - r;
    const right = maxX + TOOLBAR_GAP_PX;
    const left = right + TOOLBAR_W_PX <= size.width ? right : minX - TOOLBAR_GAP_PX - TOOLBAR_W_PX;
    toolbarPos = {
      left: Math.max(0, Math.min(left, size.width - TOOLBAR_W_PX)),
      top: Math.max(0, Math.min(minY, size.height - TOOLBAR_H_PX)),
    };
  }

  return (
    <div ref={containerRef} className="relative h-full min-h-0 w-full overflow-hidden" data-e2e="nest-sheet">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full touch-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onContextMenu={(e) => e.preventDefault()}
      />
      {anyMarked && (
        <p
          className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-2 rounded bg-background/80 px-2 py-1 text-xs text-foreground"
          data-e2e="nest-mark-legend"
        >
          <span className="inline-block w-6 border-t-2 border-dashed" style={{ borderColor: '#ffa500' }} />
          {t('nest.markLegend')}
        </p>
      )}
      <div className="absolute right-2 top-2 flex gap-1" data-e2e="nest-zoom">
        <button
          type="button"
          className={zoomButtonClass}
          aria-label={t('nest.zoomIn')}
          title={t('nest.zoomIn')}
          data-e2e="nest-zoom-in"
          onClick={() => zoomBy(BUTTON_ZOOM, size.width / 2, size.height / 2)}
        >
          +
        </button>
        <button
          type="button"
          className={zoomButtonClass}
          aria-label={t('nest.zoomOut')}
          title={t('nest.zoomOut')}
          data-e2e="nest-zoom-out"
          disabled={!zoomed}
          onClick={() => zoomBy(1 / BUTTON_ZOOM, size.width / 2, size.height / 2)}
        >
          −
        </button>
        <button
          type="button"
          className={zoomButtonClass}
          title={t('nest.zoomFit')}
          data-e2e="nest-zoom-fit"
          disabled={!zoomed}
          onClick={() => setZoomed(null)}
        >
          {t('nest.zoomFit')}
        </button>
      </div>
      {selected && toolbar && (
        <div className="absolute" style={toolbarPos}>
          {toolbar}
        </div>
      )}
    </div>
  );
}
