import type { Material } from '../layout/validate';
import type { NestSettings, Pt } from '../types';
import type { CutPlan } from './plan';

const CORNERS: Record<string, { right: boolean; top: boolean }> = {
  'bottom-left': { right: false, top: false },
  'bottom-right': { right: true, top: false },
  'top-left': { right: false, top: true },
  'top-right': { right: true, top: true },
};
const own = Object.prototype.hasOwnProperty;
function corner(settings: NestSettings) {
  const key = settings.originCorner as string;
  if (typeof key !== 'string' || !own.call(CORNERS, key)) throw new Error('invalid origin corner');
  return { key, ...CORNERS[key] };
}

/** Sheet coordinates of the chosen origin corner. Output = sheet - offset; never mirrored. */
export function originOffset(settings: NestSettings): Pt {
  const c = corner(settings);
  return { x: c.right ? settings.sheetWidth : 0, y: c.top ? settings.sheetHeight : 0 };
}

/** 3 decimals, never "-0.000". */
function num(v: number): string {
  const s = v.toFixed(3);
  return s === '-0.000' ? '0.000' : s;
}

/** LinuxCNC comments cannot nest, so parentheses become brackets (newlines would end the comment). */
const commentSafe = (s: string) =>
  String(s)
    .replace(/\(/g, '[')
    .replace(/\)/g, ']')
    .replace(/[\r\n]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, '');

export function generateGcode(
  plan: CutPlan,
  settings: NestSettings,
  material: NonNullable<Material>,
  layoutName: string,
): string {
  if (!Number.isInteger(material.number)) throw new Error('invalid material number');
  const corner0 = corner(settings).key;
  const o = originOffset(settings);
  const xy = (p: Pt) => `X${num(p.x - o.x)} Y${num(p.y - o.y)}`;
  const lines: string[] = [
    `(plasmaweb nest: ${commentSafe(layoutName)})`,
    `(material ${material.number} ${commentSafe(material.name)} kerf ${num(plan.kerf)} mm, origin ${commentSafe(corner0)})`,
    'G21 G40 G49 G80 G90 G92.1 G94 G97 G64 P0.05',
    'F#<_hal[plasmac.cut-feed-rate]>',
  ];
  for (const cut of plan.cuts) {
    lines.push(`G0 ${xy(cut.pierce)}`, 'M3 $0 S1');
    for (const p of cut.path) lines.push(`G1 ${xy(p)}`);
    lines.push('M5 $0');
  }
  lines.push('G0 X0 Y0', 'M2');
  return lines.join('\n') + '\n';
}
