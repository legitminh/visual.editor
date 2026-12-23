import type { VectorStroke } from '../vector/vector';
import { wrapAngle } from '../transform/homography';
import { tipOf, type StrokeTip } from './tip';

/**
 * A world is a tree of objects. The world itself is the root object, and every object is a world of its own: it has
 * layers of strokes and child objects, all in its own coordinates. An object never knows about its parent; the
 * placement (x, y, scale, angle) on its record belongs to the parent's side.
 *
 * Everything is a flat set of small immutable records that refer to their parent by id, so an edit is a few
 * `put`/`del` operations. The same operations drive undo, multiplayer and storage.
 */
export type WorldGeometry = 'plane' | 'sphere' | 'space';
export const WORLD_GEOMETRIES: readonly WorldGeometry[] = ['plane', 'sphere', 'space'];
export const ROOT = 'root';
export const WORLD_EXTENSION = '.world';

export interface ObjectRecord {
  kind: 'object';
  id: string;
  /** Null only for the root object. */
  parent: string | null;
  name: string;
  x: number; y: number;
  scale: number;
  /** How far it is turned around its center, in degrees clockwise, above -180 and up to 180. Upright when missing. */
  angle?: number;
  /** The layer of its parent it is on: above that layer's strokes and below the layers over it. The top layer when missing. */
  layer?: string;
  order: number;
  /** Free text shown with the object, one `key: value` per line; indentation nests. */
  stats?: string;
  /** Root only. */
  geometry?: WorldGeometry;
  /** Root only: the sphere's radius in units. */
  radius?: number;
  /** Root only. */
  background?: string;
}
export interface LayerRecord { kind: 'layer'; id: string; parent: string; name: string; visible: boolean; opacity: number; locked: boolean; order: number }
/** A stroke or filled area. `points` are relative to (`x`, `y`), so far-away strokes lose no precision. */
export interface StrokeRecord extends VectorStroke {
  kind: 'stroke';
  /** Its layer. */
  parent: string;
  order: number;
  x: number; y: number;
  /** Points are whole multiples of this. */
  step: number;
  /** The brush's tip; solid and round when missing. */
  tip?: StrokeTip;
  /** A filled area: rings of points, even-odd. */
  fill?: boolean;
  /** Point indices where each ring after the first starts. */
  breaks?: number[];
}
export type WorldRecord = ObjectRecord | LayerRecord | StrokeRecord;
export type WorldOp = { put: WorldRecord } | { del: string };

export const MAX_POINTS = 20_000;
export const MAX_RADIUS = 1000;
export const DEFAULT_RADIUS = 10;
const LIMIT = 1e9;
const idPattern = /^[\w-]{1,40}$/;
const colorPattern = /^(#[0-9a-f]{6}|currentColor)$/i;

export function newId(prefix = '') {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return prefix + [...bytes].map((byte) => (byte % 36).toString(36)).join('');
}

/** An object turned to an angle. An upright one has none, so equal records look equal. */
export function turnedTo(object: ObjectRecord, degrees: number): ObjectRecord {
  const { angle: _angle, ...rest } = object, angle = wrapAngle(Math.round(degrees * 1e6) / 1e6);
  return angle ? { ...rest, angle } : rest;
}
export const rootRecord = (patch: Partial<ObjectRecord> = {}): ObjectRecord =>
  ({ kind: 'object', id: ROOT, parent: null, name: 'world', x: 0, y: 0, scale: 1, order: 0, geometry: 'plane', radius: DEFAULT_RADIUS, ...patch });
export const layerRecord = (parent: string, name = 'layer 1', order = 1): LayerRecord =>
  ({ kind: 'layer', id: newId('l'), parent, name, visible: true, opacity: 1, locked: false, order });
export const emptyWorld = (name = 'world'): WorldRecord[] => [rootRecord({ name }), layerRecord(ROOT)];

const number = (value: unknown, fallback: number, min = -LIMIT, max = LIMIT) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const text = (value: unknown, limit: number) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').slice(0, limit) : '';

/**
 * Points as text: `dx dy` or `dx dy dp` whole numbers, each relative to the sample before it, in units of `step`
 * (pressure in 1/64). Pairs are used when the pressure never varies from 1.
 */
export function packPoints(stroke: Pick<StrokeRecord, 'points' | 'step'>) {
  const { points, step } = stroke, out: string[] = [];
  let flat = true;
  for (let i = 2; i < points.length; i += 3) if (points[i] !== 1) { flat = false; break; }
  let px = 0, py = 0, pp = 0;
  for (let i = 0; i < points.length; i += 3) {
    const x = Math.round(points[i] / step), y = Math.round(points[i + 1] / step), p = Math.round(points[i + 2] * 64);
    out.push(flat ? `${x - px} ${y - py}` : `${x - px} ${y - py} ${p - pp}`);
    px = x; py = y; pp = p;
  }
  return (flat ? 'f' : 'p') + out.join(' ');
}
export function unpackPoints(packed: string, step: number): number[] | undefined {
  const flat = packed[0] === 'f', width = flat ? 2 : 3;
  if (!flat && packed[0] !== 'p') return undefined;
  const values = packed.slice(1).trim().split(/\s+/).map(Number);
  if (values.length < width || values.length % width || values.length / width > MAX_POINTS || !values.every(Number.isFinite)) return undefined;
  const points: number[] = [];
  let x = 0, y = 0, p = 0;
  for (let i = 0; i < values.length; i += width) {
    x += values[i]; y += values[i + 1]; if (!flat) p += values[i + 2];
    points.push(x * step, y * step, flat ? 1 : Math.max(0, Math.min(1, p / 64)));
  }
  return points;
}

/** The compact form of a record for storage and the network; `sanitizeRecord` reads it back. */
export function packRecord(record: WorldRecord): Record<string, unknown> {
  if (record.kind !== 'stroke') return { ...record };
  const { points: _points, fine: _fine, ...rest } = record;
  return { ...rest, points: packPoints(record) };
}
export const packOp = (op: WorldOp) => 'put' in op ? { put: packRecord(op.put) } : op;

/** Read a record from anywhere (network, file, storage): a clean copy with every field in range, or undefined. */
export function sanitizeRecord(input: unknown): WorldRecord | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !idPattern.test(raw.id)) return undefined;
  const id = raw.id, order = number(raw.order, 0);
  if (raw.kind === 'object') {
    const root = id === ROOT;
    if (!root && (typeof raw.parent !== 'string' || !idPattern.test(raw.parent) || raw.parent === id)) return undefined;
    const stats = text(raw.stats, 4000), background = typeof raw.background === 'string' && colorPattern.test(raw.background) ? raw.background.toLowerCase() : undefined;
    const angle = root ? 0 : wrapAngle(number(raw.angle, 0));
    return {
      kind: 'object', id, parent: root ? null : raw.parent as string, name: text(raw.name, 60).trim() || (root ? 'world' : 'object'),
      x: root ? 0 : number(raw.x, 0), y: root ? 0 : number(raw.y, 0), scale: root ? 1 : number(raw.scale, 1, 1e-6, 1e6), ...(angle ? { angle } : {}), order,
      ...(!root && typeof raw.layer === 'string' && idPattern.test(raw.layer) ? { layer: raw.layer } : {}),
      ...(stats.trim() ? { stats } : {}),
      ...(root ? { geometry: WORLD_GEOMETRIES.includes(raw.geometry as WorldGeometry) ? raw.geometry as WorldGeometry : 'plane', radius: number(raw.radius, DEFAULT_RADIUS, 1, MAX_RADIUS), ...(background ? { background } : {}) } : {})
    };
  }
  if (typeof raw.parent !== 'string' || !idPattern.test(raw.parent)) return undefined;
  if (raw.kind === 'layer') {
    return { kind: 'layer', id, parent: raw.parent, name: text(raw.name, 60).trim() || 'layer', visible: raw.visible !== false, opacity: number(raw.opacity, 1, 0, 1), locked: raw.locked === true, order };
  }
  if (raw.kind !== 'stroke') return undefined;
  const step = number(raw.step, 1 / 64, 1e-9, 1e6);
  const points = typeof raw.points === 'string' ? unpackPoints(raw.points, step)
    : Array.isArray(raw.points) && raw.points.length >= 3 && raw.points.length % 3 === 0 && raw.points.length <= MAX_POINTS * 3 && raw.points.every((value) => Number.isFinite(value)) ? raw.points as number[] : undefined;
  if (!points || points.some((value) => Math.abs(value) > LIMIT)) return undefined;
  const count = points.length / 3, tip = raw.fill === true ? undefined : tipOf(raw.tip);
  const breaks = Array.isArray(raw.breaks) ? raw.breaks.filter((value, index, all) => Number.isInteger(value) && value > 0 && value < count && (!index || value > all[index - 1])) as number[] : [];
  return {
    kind: 'stroke', id, parent: raw.parent, order, x: number(raw.x, 0), y: number(raw.y, 0), step, points,
    color: typeof raw.color === 'string' && colorPattern.test(raw.color) ? raw.color : '#202733',
    size: number(raw.size, 1, 0, 1e6), minSize: number(raw.minSize, 0, 0, 1), sizePressure: raw.sizePressure === true, opacity: number(raw.opacity, 1, 0, 1),
    pressureGamma: number(raw.pressureGamma, 1, 0.1, 10), fine: true, ...(tip ? { tip } : {}), ...(raw.fill === true ? { fill: true } : {}), ...(breaks.length ? { breaks } : {})
  };
}
export function sanitizeOp(input: unknown): WorldOp | undefined {
  if (!input || typeof input !== 'object') return undefined;
  if ('del' in input) return typeof input.del === 'string' && idPattern.test(input.del) && input.del !== ROOT ? { del: input.del } : undefined;
  const put = 'put' in input ? sanitizeRecord(input.put) : undefined;
  return put && { put };
}
