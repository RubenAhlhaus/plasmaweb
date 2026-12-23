import type { Instance, NestSettings, PartDef } from '../types';
import type { NestState } from './nestStore';

export type NestLayoutFileV1 = {
  version: 1;
  name: string;
  settings: NestSettings;
  parts: PartDef[];
  instances: Instance[];
};

export function serializeLayout(state: Pick<NestState, 'name' | 'parts' | 'instances'>, settings: NestSettings): string {
  const file: NestLayoutFileV1 = {
    version: 1,
    name: state.name,
    settings,
    parts: state.parts,
    instances: state.instances,
  };
  return JSON.stringify(file);
}

export function parseLayout(text: string): { ok: true; file: NestLayoutFileV1 } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: 'Layout file is not valid JSON' };
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'Layout file is not an object' };
  const f = raw as Record<string, unknown>;
  if (f.version !== 1) return { ok: false, error: `Unsupported layout version: ${String(f.version)}` };
  if (typeof f.name !== 'string') return { ok: false, error: 'Layout file has no name' };
  if (typeof f.settings !== 'object' || f.settings === null) return { ok: false, error: 'Layout file has no settings' };
  if (!Array.isArray(f.parts) || !Array.isArray(f.instances)) {
    return { ok: false, error: 'Layout file needs parts and instances lists' };
  }
  const partIds = new Set<string>();
  for (const p of f.parts as PartDef[]) {
    if (!p || typeof p.id !== 'string' || !Array.isArray(p.contours)) {
      return { ok: false, error: 'Layout file has a malformed part' };
    }
    partIds.add(p.id);
  }
  for (const i of f.instances as Instance[]) {
    if (!i || typeof i.id !== 'string' || !partIds.has(i.partId)) {
      return { ok: false, error: 'Layout file has an instance with an unknown part' };
    }
    if (i.disabled !== undefined && typeof i.disabled !== 'boolean') {
      return { ok: false, error: 'Layout file has a malformed instance' };
    }
  }
  return { ok: true, file: f as unknown as NestLayoutFileV1 };
}
