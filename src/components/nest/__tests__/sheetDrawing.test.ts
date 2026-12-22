import { describe, expect, it } from 'vitest';

import {
  drawSheet,
  fitSheet,
  MAX_ZOOM,
  panBy,
  problemsByInstance,
  toCanvas,
  toSheet,
  zoomAt,
  type PlacedInstance,
} from '../sheetDrawing';
import { instanceOutline } from '@/features/nest/layout/nestStore';
import { DEFAULT_NEST_SETTINGS, type PartDef, type Pt } from '@/features/nest/types';

const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

const plate = (overrides: Partial<PartDef> = {}): PartDef => ({
  id: 'p',
  name: 'plate',
  contours: [
    { pts: rect(0, 0, 40, 40), closed: true, depth: 0, role: 'outline', defaultPierce: 'outside' },
    { pts: rect(10, 10, 20, 20), closed: true, depth: 1, role: 'hole', defaultPierce: 'inside' },
    { pts: rect(25, 25, 30, 30), closed: true, depth: 1, role: 'hole', defaultPierce: 'inside' },
  ],
  pierce: null,
  contourPierce: {},
  ...overrides,
});

type Stroke = { style: string; dash: number[]; points: number };

/** A 2D context that records each stroke's colour, dash pattern and how many points it traced. */
function recordingContext() {
  const strokes: Stroke[] = [];
  let dash: number[] = [];
  let points = 0;
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    clearRect: () => undefined,
    fillRect: () => undefined,
    strokeRect: () => undefined,
    beginPath: () => {
      points = 0;
    },
    moveTo: () => {
      points += 1;
    },
    lineTo: () => {
      points += 1;
    },
    closePath: () => undefined,
    arc: () => undefined,
    fill: () => undefined,
    setLineDash: (d: number[]) => {
      dash = d;
    },
    stroke: () => strokes.push({ style: String(ctx.strokeStyle), dash, points }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes };
}

function draw(part: PartDef) {
  const inst = { id: 'a', partId: part.id, x: 100, y: 100, rot: 0, locked: false };
  const contours = instanceOutline(part, inst);
  const placed: PlacedInstance[] = [{ inst, part, contours, outer: contours[0] }];
  const view = fitSheet(DEFAULT_NEST_SETTINGS, 800, 800);
  const { ctx, strokes } = recordingContext();
  drawSheet(ctx, view, DEFAULT_NEST_SETTINGS, { width: 800, height: 800 }, placed, null, new Map());
  return strokes.filter((s) => s.dash.length > 0);
}

describe('drawSheet pierce marks', () => {
  it('draws no marks for default pierce', () => {
    expect(draw(plate())).toEqual([]);
  });

  it('marks a closed contour cut on the line with a dashed amber stroke', () => {
    const marks = draw(plate({ contourPierce: { 1: 'line' } }));
    expect(marks).toHaveLength(1);
    expect(marks[0].style).toBe('#ffa500');
    expect(marks[0].points).toBe(4);
  });

  it('marks every contour whose kerf lands on the part side', () => {
    // part-level outside: both holes grow into the part
    expect(draw(plate({ pierce: 'outside' }))[0].points).toBe(8);
    // part-level inside: the outline shrinks into the part
    expect(draw(plate({ pierce: 'inside' }))[0].points).toBe(4);
  });
});

describe('problemsByInstance', () => {
  it('reddens the whole part, one contour, or only the lost areas, as each problem says', () => {
    const region = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
    ];
    const map = problemsByInstance([
      { instanceId: '', contourIndex: null, message: 'select a material on the MATERIAL tab' },
      { instanceId: 'a', contourIndex: null, message: 'part overlaps another part' },
      { instanceId: 'b', contourIndex: 2, message: 'lead-in does not fit' },
      { instanceId: 'c', contourIndex: 1, message: 'hole or slot is narrower than the kerf in places', regions: [region] },
    ]);
    expect([...map.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(map.get('a')).toEqual({ whole: true, contours: new Set(), regions: [], warned: new Set(), warnRegions: [] });
    expect(map.get('b')).toEqual({ whole: false, contours: new Set([2]), regions: [], warned: new Set(), warnRegions: [] });
    expect(map.get('c')).toEqual({ whole: false, contours: new Set(), regions: [region], warned: new Set(), warnRegions: [] });
  });
});

describe('problemsByInstance warnings', () => {
  it('marks pierced-on-the-line contours amber without making the part a problem', () => {
    const map = problemsByInstance(
      [],
      [{ instanceId: 'a', contourIndex: 3, message: 'too small for a lead-in: pierces on the cut line' }],
    );
    expect(map.get('a')).toEqual({ whole: false, contours: new Set(), regions: [], warned: new Set([3]), warnRegions: [] });
  });
});

describe('zoomAt', () => {
  const fit = fitSheet(DEFAULT_NEST_SETTINGS, 800, 800);

  it('keeps the sheet point under the cursor where it was', () => {
    const before = toSheet(fit, 300, 500);
    const zoomed = zoomAt(fit, fit, 300, 500, 4);
    expect(zoomed.scale).toBeCloseTo(fit.scale * 4);
    const [x, y] = toCanvas(zoomed, before);
    expect(x).toBeCloseTo(300);
    expect(y).toBeCloseTo(500);
  });

  it('never zooms out past the whole sheet, and snaps back to the fitted view there', () => {
    const zoomed = zoomAt(fit, fit, 300, 500, 4);
    expect(zoomAt(zoomed, fit, 100, 100, 0.1)).toBe(fit);
    expect(zoomAt(fit, fit, 100, 100, 0.5)).toBe(fit);
  });

  it('stops at MAX_ZOOM', () => {
    expect(zoomAt(fit, fit, 400, 400, 1000).scale).toBeCloseTo(fit.scale * MAX_ZOOM);
  });

  it('pans only when zoomed in', () => {
    expect(panBy(fit, fit, 50, 50)).toBe(fit);
    const zoomed = zoomAt(fit, fit, 400, 400, 2);
    const moved = panBy(zoomed, fit, 50, -20);
    expect(moved.offsetX).toBeCloseTo(zoomed.offsetX + 50);
    expect(moved.offsetY).toBeCloseTo(zoomed.offsetY - 20);
  });
});
