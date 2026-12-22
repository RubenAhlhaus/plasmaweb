import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { pointInPolygon } from '@/features/nest/geometry/clipper';
import { instanceOutline, useNestStore } from '@/features/nest/layout/nestStore';
import { pierceMark } from '@/features/nest/toolpath/plan';
import type { PartDef, Pt } from '@/features/nest/types';

import {
  drawSheet,
  fitSheet,
  outerContourIndex,
  toCanvas,
  toSheet,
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

/** Space between the selected part's bounding box and the toolbar, px. */
const TOOLBAR_GAP_PX = 10;
/** Toolbar footprint used to keep it inside the sheet area, px. */
const TOOLBAR_W_PX = 52;
const TOOLBAR_H_PX = 260;

type Drag = { id: string; pointerId: number; dx: number; dy: number };

/**
 * The sheet and the parts on it. Canvas2D with Y up (sheet origin bottom-left on screen), fitted
 * to the container. Tapping a part selects it; dragging moves the selected part unless it is locked.
 * Hit-testing uses each instance's outer outline, so a tap in a hole misses its part.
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
  const [size, setSize] = useState({ width: 0, height: 0 });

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

  const view: SheetView | null = useMemo(
    () => (size.width > 0 && size.height > 0 ? fitSheet(settings, size.width, size.height) : null),
    [settings, size.width, size.height],
  );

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

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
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
    if (!hit || !editable || hit.inst.locked) return;
    dragRef.current = { id: hit.inst.id, pointerId: e.pointerId, dx: p.x - hit.inst.x, dy: p.y - hit.inst.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const p = sheetPoint(e);
    if (p) move(drag.id, p.x - drag.dx, p.y - drag.dy);
  };

  const endDrag = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    dragRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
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
    const pts = selected.contours.flat().map((q) => toCanvas(view, q));
    const minX = Math.min(...pts.map((q) => q[0]));
    const maxX = Math.max(...pts.map((q) => q[0]));
    const minY = Math.min(...pts.map((q) => q[1]));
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
      {selected && toolbar && (
        <div className="absolute" style={toolbarPos}>
          {toolbar}
        </div>
      )}
    </div>
  );
}
