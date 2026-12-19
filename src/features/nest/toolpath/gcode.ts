import type { Material } from '../layout/validate';
import type { NestSettings, Pt } from '../types';
import type { CutPlan } from './plan';

/** Sheet coordinates of the chosen origin corner. Output = sheet - offset; never mirrored. */
export function originOffset(settings: NestSettings): Pt {
  const right = settings.originCorner === 'bottom-right' || settings.originCorner === 'top-right';
  const top = settings.originCorner === 'top-left' || settings.originCorner === 'top-right';
  return { x: right ? settings.sheetWidth : 0, y: top ? settings.sheetHeight : 0 };
}

/** 3 decimals, never "-0.000". */
function num(v: number): string {
  const s = v.toFixed(3);
  return s === '-0.000' ? '0.000' : s;
}

/** LinuxCNC comments cannot nest, so parentheses become brackets (newlines would end the comment). */
const commentSafe = (s: string) => s.replace(/\(/g, '[').replace(/\)/g, ']').replace(/[\r\n]+/g, ' ');

export function generateGcode(
  plan: CutPlan,
  settings: NestSettings,
  material: NonNullable<Material>,
  layoutName: string,
): string {
  const o = originOffset(settings);
  const xy = (p: Pt) => `X${num(p.x - o.x)} Y${num(p.y - o.y)}`;
  const lines: string[] = [
    `(plasmaweb nest: ${commentSafe(layoutName)})`,
    `(material ${material.number} ${commentSafe(material.name)} kerf ${num(plan.kerf)} mm, origin ${settings.originCorner})`,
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
