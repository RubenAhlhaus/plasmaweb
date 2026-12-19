import type { Contour, Instance, NestSettings, PartDef } from '../../types';
import { importDxf } from '../../dxf/importDxf';
import { buildPartDef } from '../../geometry/classify';
import { validateLayout } from '../../layout/validate';
import type { Material } from '../../layout/validate';
import type { NestItem, Placement } from '../place';

export const MATERIAL: Material = { number: 1, name: '3mm mild steel', kerfWidth: 1.5 };

export function partFrom(name: string, text: string): PartDef {
  const r = importDxf(text);
  if (!r.ok) throw new Error(r.error);
  const p = buildPartDef(name, r.contours as Contour[]);
  if (!p.ok) throw new Error(p.error);
  return p.part;
}

export const item = (id: string, part: PartDef, locked = false, x = 0, y = 0, rot = 0): NestItem => ({
  id,
  part,
  locked,
  x,
  y,
  rot,
});

/** The layout the arrangement produces: placed items moved, locked items where they were, unplaced dropped. */
export function arranged(items: NestItem[], placements: Placement[]): Instance[] {
  const out: Instance[] = [];
  for (const it of items) {
    const p = placements.find((q) => q.id === it.id);
    if (it.locked) out.push({ id: it.id, partId: it.part.id, x: it.x, y: it.y, rot: it.rot, locked: true });
    else if (p) out.push({ id: it.id, partId: it.part.id, x: p.x, y: p.y, rot: p.rot, locked: false });
  }
  return out;
}

export function problemsOf(items: NestItem[], placements: Placement[], settings: NestSettings) {
  const parts = Array.from(new Set(items.map((i) => i.part)));
  return validateLayout(parts, arranged(items, placements), settings, MATERIAL).problems;
}
