export type Pt = { x: number; y: number };
/** closed: last pt != first pt (implicit close) */
export type Contour = { pts: Pt[]; closed: boolean };
export type PierceMode = 'inside' | 'outside' | 'line';
export type ContourRole = 'outline' | 'hole' | 'open';
export type ClassifiedContour = Contour & {
  depth: number;
  role: ContourRole;
  defaultPierce: PierceMode;
};
export type PartDef = {
  id: string;
  name: string;
  /** part-local mm, outer bbox min at (0,0) */
  contours: ClassifiedContour[];
  /** per-part override; null = per-contour defaults */
  pierce: PierceMode | null;
  /** index into contours */
  contourPierce: Record<number, PierceMode>;
  /** Size relative to the imported DXF (1 = as drawn); `contours` already carry it. Absent = 1. */
  scale?: number;
  /** Chosen pierce spots, part-local mm like `contours`, by contour index; absent = placed automatically. */
  pierceAt?: Record<number, Pt>;
};
/** rot: degrees CCW about part bbox centre */
export type Instance = {
  id: string;
  partId: string;
  x: number;
  y: number;
  rot: number;
  locked: boolean;
  /**
   * Left out of the program (typically already cut). It stays on the sheet as an obstacle that other parts
   * keep their gap from, and can't be moved, rotated or arranged.
   */
  disabled?: boolean;
};

/** An instance whose position and angle can't change: locked, or disabled (already cut). */
export const isFixed = (i: Instance): boolean => i.locked || i.disabled === true;
export type OriginCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
export type NestSettings = {
  sheetWidth: number;
  sheetHeight: number;
  gridSpacing: number;
  originCorner: OriginCorner;
  partGap: number;
  leadIn: number;
  timeLimitS: number;
  partInPart: boolean;
};

export const DEFAULT_NEST_SETTINGS: NestSettings = {
  sheetWidth: 1200,
  sheetHeight: 1200,
  gridSpacing: 100,
  originCorner: 'bottom-left',
  partGap: 5,
  leadIn: 4,
  timeLimitS: 60,
  partInPart: true,
};
