import { create } from 'zustand';
import type { Instance, NestSettings, PartDef, PierceMode, Pt } from '../types';
import { DEFAULT_NEST_SETTINGS, isFixed } from '../types';
import { bounds, rotatePts, translatePts } from '../geometry/transform';
import type { NestLayoutFileV1 } from './layoutFile';

export type NestState = {
  name: string;
  parts: PartDef[];
  instances: Instance[];
  selectedId: string | null;
  /** The layout changed since it was last saved, opened or reset. */
  dirty: boolean;
  settings: NestSettings;
  setSettings(s: NestSettings): void;
  addPart(part: PartDef): string;
  duplicate(instanceId: string): string;
  rotate(instanceId: string, deltaDeg: number): void;
  setRotation(instanceId: string, deg: number): void;
  move(instanceId: string, x: number, y: number): void;
  toggleLock(instanceId: string): void;
  /** Leaves the instance out of (or back in) the program; a disabled instance can't be moved or rotated. */
  toggleDisabled(instanceId: string): void;
  setAllDisabled(disabled: boolean): void;
  remove(instanceId: string): void;
  select(id: string | null): void;
  setPartPierce(partId: string, mode: PierceMode | null): void;
  setContourPierce(partId: string, index: number, mode: PierceMode | null): void;
  /**
   * Scales every copy of the part about its bottom-left corner; `scale` is relative to the DXF. Ignored while
   * any copy is disabled (already cut).
   */
  setPartScale(partId: string, scale: number): void;
  /** Pierce spot for one contour of every copy of the part (part-local mm); null puts it back to automatic. */
  setPiercePoint(partId: string, index: number, at: Pt | null): void;
  clearPiercePoints(partId: string): void;
  applyArrangement(placements: { id: string; x: number; y: number; rot: number }[]): void;
  load(file: NestLayoutFileV1): void;
  reset(): void;
};

const ROTATE_STEP_DEG = 5;
/** Part scale limits relative to the DXF. */
export const MIN_PART_SCALE = 0.01;
export const MAX_PART_SCALE = 100;

let instSeq = 0;
function newInstanceId(): string {
  instSeq += 1;
  return `inst-${Date.now().toString(36)}-${instSeq}-${Math.random().toString(36).slice(2, 8)}`;
}

function normDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

function partPoints(part: PartDef): Pt[] {
  const pts: Pt[] = [];
  for (const c of part.contours) for (const p of c.pts) pts.push(p);
  return pts;
}

function partBounds(part: PartDef) {
  return bounds(partPoints(part));
}

const initial = () => ({
  name: 'Untitled layout',
  parts: [] as PartDef[],
  instances: [] as Instance[],
  selectedId: null as string | null,
  dirty: false,
});

export const useNestStore = create<NestState>((set, get) => {
  const patchInstance = (id: string, fn: (i: Instance) => Instance) =>
    set((s) => ({ instances: s.instances.map((i) => (i.id === id ? fn(i) : i)), dirty: true }));
  /** Position and angle changes; a disabled instance (already cut) stays where it is. */
  const placeInstance = (id: string, fn: (i: Instance) => Instance) =>
    patchInstance(id, (i) => (i.disabled ? i : fn(i)));

  return {
    ...initial(),
    settings: DEFAULT_NEST_SETTINGS,
    setSettings: (settings) => set({ settings }),

    addPart: (part) => {
      const gap = get().settings.partGap;
      const inst: Instance = { id: newInstanceId(), partId: part.id, x: gap, y: gap, rot: 0, locked: false };
      set((s) => ({ parts: [...s.parts, part], instances: [...s.instances, inst], dirty: true }));
      return inst.id;
    },

    duplicate: (instanceId) => {
      const { instances, parts, settings } = get();
      const src = instances.find((i) => i.id === instanceId);
      const part = src && parts.find((p) => p.id === src.partId);
      if (!src || !part) return '';
      const b = partBounds(part);
      const inst: Instance = {
        ...src,
        id: newInstanceId(),
        x: src.x + settings.partGap + (b.maxX - b.minX),
        locked: false,
        disabled: false,
      };
      set((s) => ({ instances: [...s.instances, inst], dirty: true }));
      return inst.id;
    },

    rotate: (instanceId, deltaDeg) =>
      placeInstance(instanceId, (i) => ({
        ...i,
        rot: normDeg(Math.round((i.rot + deltaDeg) / ROTATE_STEP_DEG) * ROTATE_STEP_DEG),
      })),
    setRotation: (instanceId, deg) => placeInstance(instanceId, (i) => ({ ...i, rot: normDeg(deg) })),
    move: (instanceId, x, y) => placeInstance(instanceId, (i) => ({ ...i, x, y })),
    toggleLock: (instanceId) => placeInstance(instanceId, (i) => ({ ...i, locked: !i.locked })),
    toggleDisabled: (instanceId) => patchInstance(instanceId, (i) => ({ ...i, disabled: !i.disabled })),
    setAllDisabled: (disabled) =>
      set((s) => ({ instances: s.instances.map((i) => ({ ...i, disabled })), dirty: true })),
    remove: (instanceId) =>
      set((s) => ({
        instances: s.instances.filter((i) => i.id !== instanceId),
        selectedId: s.selectedId === instanceId ? null : s.selectedId,
        dirty: true,
      })),
    select: (id) => set({ selectedId: id }),

    setPartPierce: (partId, mode) =>
      set((s) => ({ parts: s.parts.map((p) => (p.id === partId ? { ...p, pierce: mode } : p)), dirty: true })),
    setContourPierce: (partId, index, mode) =>
      set((s) => ({
        parts: s.parts.map((p) => {
          if (p.id !== partId) return p;
          const contourPierce = { ...p.contourPierce };
          if (mode === null) delete contourPierce[index];
          else contourPierce[index] = mode;
          return { ...p, contourPierce };
        }),
        dirty: true,
      })),

    setPartScale: (partId, scale) => {
      if (!Number.isFinite(scale)) return;
      // a disabled copy has been cut at its current size; scaling would move it off what's on the table
      if (get().instances.some((i) => i.partId === partId && i.disabled)) return;
      const next = Math.min(MAX_PART_SCALE, Math.max(MIN_PART_SCALE, scale));
      set((s) => ({
        parts: s.parts.map((p) => {
          if (p.id !== partId) return p;
          const factor = next / (p.scale ?? 1);
          if (factor === 1) return p;
          // contours are part-local with the bbox minimum at (0,0), so this keeps every copy's corner in place
          const contours = p.contours.map((c) => ({ ...c, pts: c.pts.map((q) => ({ x: q.x * factor, y: q.y * factor })) }));
          const pierceAt = p.pierceAt
            ? Object.fromEntries(Object.entries(p.pierceAt).map(([k, q]) => [k, { x: q.x * factor, y: q.y * factor }]))
            : undefined;
          return { ...p, contours, scale: next, ...(pierceAt ? { pierceAt } : {}) };
        }),
        dirty: true,
      }));
    },

    setPiercePoint: (partId, index, at) =>
      set((s) => ({
        parts: s.parts.map((p) => {
          if (p.id !== partId) return p;
          const pierceAt = { ...(p.pierceAt ?? {}) };
          if (at) pierceAt[index] = { x: at.x, y: at.y };
          else delete pierceAt[index];
          return { ...p, pierceAt };
        }),
        dirty: true,
      })),
    clearPiercePoints: (partId) =>
      set((s) => ({ parts: s.parts.map((p) => (p.id === partId ? { ...p, pierceAt: {} } : p)), dirty: true })),

    applyArrangement: (placements) =>
      set((s) => {
        const byId = new Map(placements.map((p) => [p.id, p]));
        return {
          instances: s.instances.map((i) => {
            const p = byId.get(i.id);
            return p && !isFixed(i) ? { ...i, x: p.x, y: p.y, rot: p.rot } : i;
          }),
          dirty: true,
        };
      }),

    load: (file) =>
      set({ name: file.name, parts: file.parts, instances: file.instances, selectedId: null, dirty: false }),
    reset: () => set(initial()),
  };
});

/** Every contour of the part (open ones too) in sheet coordinates. */
export function instanceOutline(part: PartDef, inst: Instance): Pt[][] {
  const b = partBounds(part);
  const centre: Pt = { x: inst.x + (b.maxX - b.minX) / 2, y: inst.y + (b.maxY - b.minY) / 2 };
  return part.contours.map((c) =>
    rotatePts(translatePts(c.pts, inst.x - b.minX, inst.y - b.minY), inst.rot, centre),
  );
}

/** A part-local point (as in `contours`) in sheet coordinates for this copy: instanceOutline's transform. */
export function instancePoint(part: PartDef, inst: Instance, p: Pt): Pt {
  const b = partBounds(part);
  const centre: Pt = { x: inst.x + (b.maxX - b.minX) / 2, y: inst.y + (b.maxY - b.minY) / 2 };
  return rotatePts(translatePts([p], inst.x - b.minX, inst.y - b.minY), inst.rot, centre)[0];
}

/** The inverse of instancePoint: a sheet point back in the part's local coordinates. */
export function partLocalPoint(part: PartDef, inst: Instance, p: Pt): Pt {
  const b = partBounds(part);
  const centre: Pt = { x: inst.x + (b.maxX - b.minX) / 2, y: inst.y + (b.maxY - b.minY) / 2 };
  const unrotated = rotatePts([p], -inst.rot, centre)[0];
  return { x: unrotated.x - inst.x + b.minX, y: unrotated.y - inst.y + b.minY };
}
