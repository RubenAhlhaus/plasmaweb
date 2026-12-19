import { describe, expect, it } from 'vitest';
import { DEFAULT_NEST_SETTINGS } from '../../types';
import type { Contour, NestSettings, PartDef } from '../../types';
import flangeDxf from '../../__fixtures__/flange.dxf?raw';
import plateDxf from '../../__fixtures__/plate.dxf?raw';
import washerDxf from '../../__fixtures__/washer.dxf?raw';
import { intersectionArea } from '../../geometry/clipper';
import { edgeSetDistance, edgesOf } from '../../geometry/polyline';
import { bounds } from '../../geometry/transform';
import { instanceOutline } from '../../layout/nestStore';
import { placeSequence } from '../place';
import type { NestItem, Placement } from '../place';
import { buildPartDef } from '../../geometry/classify';
import { arranged, item, partFrom, problemsOf } from './helpers';

const settings: NestSettings = { ...DEFAULT_NEST_SETTINGS };
const plate = partFrom('plate', plateDxf);
const flange = partFrom('flange', flangeDxf);
const washer = partFrom('washer', washerDxf);
const rect = (x0: number, y0: number, x1: number, y1: number) => ({
  closed: true,
  pts: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});
const partOf = (name: string, contours: Contour[]) => {
  const r = buildPartDef(name, contours);
  if (!r.ok) throw new Error(r.error);
  return r.part;
};
const ell = (() => {
  const r = buildPartDef('ell', [
    {
      closed: true,
      pts: [
        { x: 0, y: 0 },
        { x: 120, y: 0 },
        { x: 120, y: 30 },
        { x: 30, y: 30 },
        { x: 30, y: 90 },
        { x: 0, y: 90 },
      ],
    },
  ]);
  if (!r.ok) throw new Error(r.error);
  return r.part;
})();

const outlineAt = (part: PartDef, p: { x: number; y: number; rot: number }) =>
  instanceOutline(part, { id: 'x', partId: part.id, x: p.x, y: p.y, rot: p.rot, locked: false });
const outerOf = (part: PartDef, p: { x: number; y: number; rot: number }) =>
  outlineAt(part, p)[part.contours.findIndex((c) => c.role === 'outline')];
const zeroRot = (items: NestItem[]) => Object.fromEntries(items.map((i) => [i.id, 0]));
const run = (items: NestItem[], s: NestSettings = settings) =>
  placeSequence(
    items,
    items.filter((i) => !i.locked).map((i) => i.id),
    zeroRot(items),
    s,
  );
const byId = (placements: Placement[], id: string) => {
  const p = placements.find((q) => q.id === id);
  if (!p) throw new Error(`${id} not placed`);
  return p;
};

describe('placeSequence', () => {
  it('places two plates without overlap and inside the sheet', () => {
    const items = [item('a', plate), item('b', plate)];
    const r = run(items);
    expect(r.unplaced).toEqual([]);
    expect(r.placements).toHaveLength(2);
    for (const p of r.placements) {
      const b = bounds(outerOf(plate, p));
      expect(b.minX).toBeGreaterThanOrEqual(settings.partGap);
      expect(b.minY).toBeGreaterThanOrEqual(settings.partGap);
      expect(b.maxX).toBeLessThanOrEqual(settings.sheetWidth - settings.partGap);
      expect(b.maxY).toBeLessThanOrEqual(settings.sheetHeight - settings.partGap);
    }
    expect(problemsOf(items, r.placements, settings)).toEqual([]);
  });

  it('respects partGap', () => {
    for (const gap of [5, 12.5]) {
      const s = { ...settings, partGap: gap };
      const items = [item('a', plate), item('b', plate), item('c', flange)];
      const r = run(items, s);
      expect(r.unplaced).toEqual([]);
      const partOf = new Map(items.map((i) => [i.id, i.part]));
      const outers = r.placements.map((p) => outerOf(partOf.get(p.id) as PartDef, p));
      for (let i = 0; i < outers.length; i++) {
        for (let j = i + 1; j < outers.length; j++) {
          const d = edgeSetDistance(edgesOf(outers[i], true), edgesOf(outers[j], true));
          expect(d).toBeGreaterThanOrEqual(gap - 0.01);
        }
      }
      expect(problemsOf(items, r.placements, s)).toEqual([]);
    }
  });

  it('washer goes inside the flange hole when partInPart', () => {
    const items = [item('f', flange), item('w', washer)];
    const r = run(items, { ...settings, partInPart: true });
    expect(r.unplaced).toEqual([]);
    const f = byId(r.placements, 'f');
    const w = byId(r.placements, 'w');
    // the Ø80 centre hole: the largest hole contour
    const holes = outlineAt(flange, f).filter((_, k) => flange.contours[k].role === 'hole');
    const centre = holes.map((h) => bounds(h)).sort((a, b) => b.maxX - b.minX - (a.maxX - a.minX))[0];
    const wb = bounds(outerOf(washer, w));
    expect(wb.minX).toBeGreaterThan(centre.minX);
    expect(wb.minY).toBeGreaterThan(centre.minY);
    expect(wb.maxX).toBeLessThan(centre.maxX);
    expect(wb.maxY).toBeLessThan(centre.maxY);
    expect(problemsOf(items, r.placements, settings)).toEqual([]);
  });

  it('washer stays outside when partInPart is false', () => {
    const s = { ...settings, partInPart: false };
    const items = [item('f', flange), item('w', washer)];
    const r = run(items, s);
    expect(r.unplaced).toEqual([]);
    // true-shape: the washer may sit in the flange's bbox corner, but never on or inside its outline
    const fo = outerOf(flange, byId(r.placements, 'f'));
    const wo = outerOf(washer, byId(r.placements, 'w'));
    expect(intersectionArea([fo], [wo])).toBe(0);
    expect(edgeSetDistance(edgesOf(fo, true), edgesOf(wo, true))).toBeGreaterThanOrEqual(s.partGap - 0.01);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });

  it('locked part is not moved', () => {
    const items = [item('l', plate, true, 400, 300, 30), item('a', plate), item('b', flange), item('c', washer)];
    const r = run(items);
    expect(r.placements.map((p) => p.id).sort()).toEqual(['a', 'b', 'c']);
    expect(r.unplaced).toEqual([]);
    const inst = arranged(items, r.placements).find((i) => i.id === 'l');
    expect(inst).toMatchObject({ x: 400, y: 300, rot: 30 });
    expect(problemsOf(items, r.placements, settings)).toEqual([]);
  });

  it('too many parts reports unplaced', () => {
    const s = { ...settings, sheetWidth: 300, sheetHeight: 300 };
    const items = [item('a', plate), item('b', plate), item('c', plate), item('d', plate)];
    const r = run(items, s);
    expect(r.placements).toHaveLength(2);
    expect(r.unplaced).toEqual(['c', 'd']);
    expect(r.score).toBeGreaterThanOrEqual(2e12);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });

  it('places rotated parts by their true shape and passes the validity gate', () => {
    const items = [
      item('f1', flange),
      item('f2', flange),
      item('p1', plate),
      item('p2', plate),
      item('w1', washer),
      item('w2', washer),
      item('w3', washer),
    ];
    const rotations = { f1: 0, f2: 15, p1: 35, p2: 90, w1: 0, w2: 45, w3: 5 };
    const s = { ...settings, sheetWidth: 600, sheetHeight: 400 };
    const r = placeSequence(items, items.map((i) => i.id), rotations, s);
    expect(r.unplaced).toEqual([]);
    for (const p of r.placements) expect(p.rot).toBe(rotations[p.id as keyof typeof rotations]);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });

  it('random orders and rotations of convex and concave parts always pass the validity gate', () => {
    let seed = 5;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const items = [plate, flange, washer, ell].flatMap((p, k) => [0, 1, 2].map((c) => item(`${k}-${c}`, p)));
    items.push(item('locked', plate, true, 150, 120, 20));
    const s = { ...settings, sheetWidth: 800, sheetHeight: 600 };
    for (let n = 0; n < 6; n++) {
      const rotations = Object.fromEntries(items.map((i) => [i.id, Math.floor(rand() * 360)]));
      const order = items
        .filter((i) => !i.locked)
        .map((i) => i.id)
        .sort(() => rand() - 0.5);
      const r = placeSequence(items, order, rotations, s);
      expect(r.unplaced).toEqual([]);
      expect(problemsOf(items, r.placements, s)).toEqual([]);
    }
  }, 30000);

  it('parts in a hole keep clear of an island inside it', () => {
    // 200 square ring, 160 square hole, 40 square island in the middle: 60 mm bands around the island
    const ring = partOf('ring', [rect(0, 0, 200, 200), rect(20, 20, 180, 180), rect(80, 80, 120, 120)]);
    const small = partOf('small', [rect(0, 0, 30, 30)]);
    const items = [item('ring', ring), ...[0, 1, 2, 3, 4, 5, 6, 7].map((k) => item(`s${k}`, small))];
    const s = { ...settings, sheetWidth: 400, sheetHeight: 400 };
    const r = run(items, s);
    expect(r.unplaced).toEqual([]);
    const host = byId(r.placements, 'ring');
    const island = bounds(outlineAt(ring, host)[2]);
    let inHole = 0;
    for (const p of r.placements.filter((q) => q.id !== 'ring')) {
      const b = bounds(outerOf(small, p));
      const clear =
        b.maxX + s.partGap <= island.minX + 0.01 ||
        b.minX - s.partGap >= island.maxX - 0.01 ||
        b.maxY + s.partGap <= island.minY + 0.01 ||
        b.minY - s.partGap >= island.maxY - 0.01;
      expect(clear).toBe(true);
      if (b.minX > host.x && b.maxX < host.x + 200 && b.minY > host.y && b.maxY < host.y + 200) inHole++;
    }
    expect(inHole).toBeGreaterThanOrEqual(4);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });

  it('parts in a hole keep clear of an open contour inside it', () => {
    const line = { closed: false, pts: [{ x: 30, y: 100 }, { x: 170, y: 100 }] };
    const ring = partOf('lined', [rect(0, 0, 200, 200), rect(20, 20, 180, 180), line]);
    const small = partOf('small', [rect(0, 0, 30, 30)]);
    const items = [item('ring', ring), ...[0, 1, 2, 3, 4, 5].map((k) => item(`s${k}`, small))];
    const s = { ...settings, sheetWidth: 400, sheetHeight: 400 };
    const r = run(items, s);
    expect(r.unplaced).toEqual([]);
    expect(ring.contours.some((c) => !c.closed)).toBe(true);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });

  it('a thin plate turned 45 degrees goes into a square hole it only fits diagonally', () => {
    // hole 100 x 100; the 112 x 4 strip is too long straight but spans 82 mm at 45 degrees
    const frame = partOf('frame', [rect(0, 0, 200, 200), rect(50, 50, 150, 150)]);
    const strip = partOf('strip', [rect(0, 0, 112, 4)]);
    const items = [item('frame', frame), item('strip', strip)];
    const s = { ...settings, sheetWidth: 400, sheetHeight: 400 };
    const r = placeSequence(items, ['frame', 'strip'], { frame: 0, strip: 45 }, s);
    expect(r.unplaced).toEqual([]);
    const host = byId(r.placements, 'frame');
    const b = bounds(outerOf(strip, byId(r.placements, 'strip')));
    expect(b.minX).toBeGreaterThan(host.x + 50);
    expect(b.minY).toBeGreaterThan(host.y + 50);
    expect(b.maxX).toBeLessThan(host.x + 150);
    expect(b.maxY).toBeLessThan(host.y + 150);
    expect(problemsOf(items, r.placements, s)).toEqual([]);
  });
});
