import { OUT_OF_TRAVEL } from '@/features/nest/layout/travel';
import { KERF_CLOSE, OFF_SHEET, OVERLAP, TOO_CLOSE } from '@/features/nest/layout/validate';
import {
  CONTOUR_TOO_NARROW,
  HOLE_SKIPPED,
  KERF_MISSES,
  LEAD_IN_NO_FIT,
  NO_LEAD_IN,
  PIERCE_AT_NO_FIT,
} from '@/features/nest/toolpath/plan';

/**
 * One colour per kind of layout error or warning, used both for its line in the side panel and for where it
 * shows on the sheet, so each message can be matched to its marking. Chosen to read apart on the dark sheet
 * and from the selection yellow and the dashed amber pierce-mode marking.
 */
const ISSUE_COLORS: Record<string, string> = {
  [OFF_SHEET]: '#ff3b30',
  [OVERLAP]: '#ff5fa2',
  [TOO_CLOSE]: '#b388ff',
  [KERF_CLOSE]: '#5b8cff',
  [CONTOUR_TOO_NARROW]: '#f5f5f5',
  [LEAD_IN_NO_FIT]: '#34d399',
  [PIERCE_AT_NO_FIT]: '#ff8a65',
  [KERF_MISSES]: '#a3e635',
  [HOLE_SKIPPED]: '#f97316',
  [NO_LEAD_IN]: '#22d3ee',
  [OUT_OF_TRAVEL]: '#d4a373',
};
/** Messages with no colour of their own (no place on the sheet, such as a missing material). */
const FALLBACK_ERROR = '#ff3b30';
const FALLBACK_WARNING = '#ffa500';

/** The out-of-travel colour, also used to shade the part of the sheet the torch can't reach. */
export const OUT_OF_TRAVEL_COLOR = ISSUE_COLORS[OUT_OF_TRAVEL];

export function issueColor(message: string, kind: 'error' | 'warning'): string {
  return ISSUE_COLORS[message] ?? (kind === 'error' ? FALLBACK_ERROR : FALLBACK_WARNING);
}

/** `#rrggbb` at the given opacity, for fills. */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
