import { dabParams, type Brush } from '../brush/brush';
import type { HistoryCommand } from '../history';
import type { Rect } from '../raster/surface';

/** A vector stroke keeps its raw samples so it can be re-rendered, hit-tested, moved and scaled. */
export interface VectorStroke {
  id: string;
  /** Flat [x, y, pressure, x, y, pressure, ...] in document pixels. */
  points: number[];
  color: string;
  /** Full-pressure diameter. */
  size: number;
  minSize: number;
  sizePressure: boolean;
  opacity: number;
  pressureGamma: number;
  /** World strokes may be far smaller than a pixel in their own units: no minimum radius. */
  fine?: boolean;
  /** A filled area (a filled shape or a bucket fill): its points are closed rings, filled even-odd, with no outline. */
  fill?: boolean;
  /** Where each ring after the first starts, as sample indices (filled areas with holes or islands). */
  breaks?: number[];
}

/** The closed rings of a filled stroke. */
export function fillRings(stroke: Pick<VectorStroke, 'points' | 'breaks'>): [number, number][][] {
  const rings: [number, number][][] = [], starts = [0, ...stroke.breaks ?? [], stroke.points.length / 3];
  for (let r = 0; r + 1 < starts.length; r++) {
    const ring: [number, number][] = [];
    for (let i = starts[r]; i < starts[r + 1]; i++) ring.push([stroke.points[i * 3], stroke.points[i * 3 + 1]]);
    if (ring.length > 2) rings.push(ring);
  }
  return rings;
}
/** Inside a filled stroke, by the even-odd rule. */
export function fillContains(stroke: Pick<VectorStroke, 'points' | 'breaks'>, x: number, y: number) {
  let inside = false;
  for (const ring of fillRings(stroke)) if (pointInPolygon(x, y, ring)) inside = !inside;
  return inside;
}

let sequence = 0;
export const strokeId = () => `s${Date.now().toString(36)}${(sequence++).toString(36)}`;

export class VectorLayerData {
  strokes: VectorStroke[] = [];
  version = 0;
  private listeners = new Set<() => void>();
  onChange(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  touch() { this.version++; for (const listener of this.listeners) listener(); }
  bounds(): Rect | undefined {
    let rect: Rect | undefined;
    for (const stroke of this.strokes) { const box = strokeBounds(stroke); rect = rect ? union(rect, box) : box; }
    return rect;
  }
}

const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

export function radiusAt(stroke: VectorStroke, pressure: number) {
  if (stroke.fill) return 0;
  if (stroke.fine) return stroke.size / 2 * (stroke.sizePressure ? stroke.minSize + (1 - stroke.minSize) * Math.pow(Math.max(0, Math.min(1, pressure)), stroke.pressureGamma) : 1);
  const brush = { size: stroke.size, minSize: stroke.minSize, sizePressure: stroke.sizePressure, pressureGamma: stroke.pressureGamma, opacity: 1, flow: 1,
    opacityPressure: false, flowPressure: false } as Brush;
  return dabParams(brush, pressure).radius;
}

export function strokeBounds(stroke: VectorStroke): Rect {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < stroke.points.length; i += 3) {
    const r = radiusAt(stroke, stroke.points[i + 2]);
    left = Math.min(left, stroke.points[i] - r); right = Math.max(right, stroke.points[i] + r);
    top = Math.min(top, stroke.points[i + 1] - r); bottom = Math.max(bottom, stroke.points[i + 1] + r);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function newStroke(brush: Brush, color: string, size: number): VectorStroke {
  return { id: strokeId(), points: [], color, size, minSize: brush.minSize, sizePressure: brush.sizePressure,
    opacity: brush.opacity, pressureGamma: brush.pressureGamma };
}

/** Append a sample, dropping points closer than a quarter pixel to keep files small. */
export function appendPoint(stroke: VectorStroke, x: number, y: number, pressure: number) {
  const n = stroke.points.length;
  if (n >= 3 && Math.hypot(x - stroke.points[n - 3], y - stroke.points[n - 2]) < 0.25) { stroke.points[n - 1] = Math.max(stroke.points[n - 1], pressure); return; }
  stroke.points.push(round(x), round(y), round(pressure));
}
const round = (value: number) => Math.round(value * 100) / 100;

/**
 * How strongly finished strokes are simplified and stored: 0 keeps every sample at a hundredth of a pixel, 1 is the
 * strongest. Hosts choose it (`VisualEditor.compression`, `serializeVector`); the default is high, like note apps.
 */
export const DEFAULT_COMPRESSION = 0.9;
/** How far, in document pixels, a simplified stroke's edge may stray from the drawn one: wider strokes hide more. */
export function simplifyTolerance(compression: number, size: number) {
  const strength = Math.max(0, Math.min(1, compression));
  return Math.min(2, strength * strength * (0.2 + 0.1 * size));
}

/**
 * The stroke with only the samples its shape needs (Ramer–Douglas–Peucker over position and pen radius), rounded
 * to a tenth of a pixel. Simplifying again at the same strength keeps it as it is. Fixed-width strokes drop pressure.
 */
export function simplifyStroke(stroke: VectorStroke, compression = DEFAULT_COMPRESSION): VectorStroke {
  // Filled areas are traced and simplified when they are made; their ring starts index the samples.
  if (stroke.fill) return stroke;
  // Round first, so the result is a subset of its own input and a second pass finds nothing more to drop.
  const coordinate = compression > 0 ? tenth : hundredth, p: number[] = [];
  for (let i = 0; i < stroke.points.length; i += 3) {
    const x = coordinate(stroke.points[i]), y = coordinate(stroke.points[i + 1]), pressure = stroke.sizePressure ? hundredth(stroke.points[i + 2]) : 1, n = p.length;
    // Rounding can land neighbours on one point; a dot keeps its single sample.
    if (n && p[n - 3] === x && p[n - 2] === y) p[n - 1] = Math.max(p[n - 1], pressure);
    else p.push(x, y, pressure);
  }
  const count = p.length / 3, tolerance = simplifyTolerance(compression, stroke.size);
  if (!(tolerance > 0) || count <= 2) return { ...stroke, points: p };
  const radius = (i: number) => stroke.sizePressure ? radiusAt(stroke, p[i * 3 + 2]) : 0;
  const keep = new Uint8Array(count), ranges = [[0, count - 1]];
  keep[0] = keep[count - 1] = 1;
  while (ranges.length) {
    const [first, last] = ranges.pop()!;
    const ax = p[first * 3], ay = p[first * 3 + 1], ar = radius(first), dx = p[last * 3] - ax, dy = p[last * 3 + 1] - ay, dr = radius(last) - ar;
    const length = dx * dx + dy * dy;
    let farthest = -1, distance = tolerance;
    for (let i = first + 1; i < last; i++) {
      const x = p[i * 3] - ax, y = p[i * 3 + 1] - ay, t = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / length)) : 0;
      // The edge moves by the centre's distance plus the radius' change from what the chord interpolates.
      const error = Math.hypot(x - t * dx, y - t * dy) + Math.abs(radius(i) - ar - t * dr);
      if (error > distance) { distance = error; farthest = i; }
    }
    if (farthest < 0) continue;
    keep[farthest] = 1;
    ranges.push([first, farthest], [farthest, last]);
  }
  const points: number[] = [];
  for (let i = 0; i < count; i++) if (keep[i]) points.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  return { ...stroke, points };
}

/**
 * Outline geometry as consistently-wound subpaths (circles at samples, quads between them).
 * Filled with the nonzero rule they union into a single variable-width stroke, so translucent
 * strokes do not darken where segments overlap.
 */
export interface Outline { circles: [number, number, number][]; quads: number[][] }
export function strokeOutline(stroke: VectorStroke): Outline {
  const circles: [number, number, number][] = [], p = stroke.points;
  for (let i = 0; i < p.length; i += 3) circles.push([p[i], p[i + 1], radiusAt(stroke, p[i + 2])]);
  return outlineOf(circles);
}
/** The outline of a line through circles of any size. */
export function outlineOf(circles: [number, number, number][]): Outline {
  const quads: number[][] = [];
  for (let i = 1; i < circles.length; i++) {
    const [ax, ay, ar] = circles[i - 1], [bx, by, br] = circles[i];
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
    if (length <= Math.abs(ar - br)) continue; // one circle contains the other
    // External tangents between two circles.
    const angle = Math.atan2(dy, dx), offset = Math.acos((ar - br) / length);
    const a1 = angle + offset, a2 = angle - offset;
    let quad = [ax + ar * Math.cos(a1), ay + ar * Math.sin(a1), bx + br * Math.cos(a1), by + br * Math.sin(a1),
      bx + br * Math.cos(a2), by + br * Math.sin(a2), ax + ar * Math.cos(a2), ay + ar * Math.sin(a2)];
    if (signedArea(quad) < 0) quad = [quad[6], quad[7], quad[4], quad[5], quad[2], quad[3], quad[0], quad[1]];
    quads.push(quad);
  }
  return { circles, quads };
}
function signedArea(points: number[]) {
  let area = 0;
  for (let i = 0; i < points.length; i += 2) {
    const j = (i + 2) % points.length;
    area += points[i] * points[j + 1] - points[j] * points[i + 1];
  }
  return area / 2;
}

/**
 * SVG path data for the outline: one closed path per stroke, filled with the nonzero rule. Each side follows the
 * tangents between neighbouring sample circles; outer joins and the caps are arcs of those circles, and inner joins
 * pass through the sample point, so overlapping turns still fill (the stroker approach Skia uses).
 */
export function outlinePath(stroke: VectorStroke) {
  // A filled area is its rings, filled even-odd (`fillRule`).
  if (stroke.fill) return ringPath(stroke, (value) => Math.round(value * 100) / 100);
  // Where one sample's circle holds its neighbour there is no tangent between them: the outline starts a new run there.
  const runs: [number, number, number][][] = [];
  for (let i = 0; i < stroke.points.length; i += 3) {
    const circle: [number, number, number] = [stroke.points[i], stroke.points[i + 1], radiusAt(stroke, stroke.points[i + 2])];
    const run = runs[runs.length - 1], previous = run?.[run.length - 1];
    if (previous && !contains(previous, circle) && !contains(circle, previous)) run.push(circle);
    else runs.push([circle]);
  }
  const path = new PathWriter();
  for (const run of runs) outlineRun(run, path);
  return path.path();
}
type Circle = [number, number, number];
/**
 * One run of overlapping sample circles as a closed outline. Each side follows the tangents between neighbouring
 * circles; a joint where they meet within a tenth of a pixel of the round join becomes that one point. Any other
 * joint ends the run with a cap and starts the next one there, so every run is simple and they union exactly.
 */
function outlineRun(circles: Circle[], path: PathWriter) {
  if (circles.length === 1) {
    const [x, y, r] = circles[0];
    // Wound like the runs (decreasing angle), so overlapping runs add up under the nonzero rule.
    path.move(x + r, y); path.around(x, y, r, 0, -2 * Math.PI); path.close();
    return;
  }
  // Tangent angles of each segment's two sides.
  const left: number[] = [], right: number[] = [];
  for (let i = 1; i < circles.length; i++) {
    const [ax, ay, ar] = circles[i - 1], [bx, by, br] = circles[i];
    const angle = Math.atan2(by - ay, bx - ax), offset = Math.acos(Math.max(-1, Math.min(1, (ar - br) / Math.hypot(bx - ax, by - ay))));
    left.push(angle + offset); right.push(angle - offset);
  }
  const at = (index: number, angle: number): [number, number] => {
    const [x, y, r] = circles[index];
    return [x + r * Math.cos(angle), y + r * Math.sin(angle)];
  };
  // Where side edges k and k + 1 meet at their shared circle, or undefined when that is not close to the true join.
  const meet = (angles: number[], k: number): [number, number] | undefined => {
    const joint = k + 1, r = circles[joint][2], turn = wrap(angles[k + 1] - angles[k]);
    const [sx, sy] = at(k, angles[k]), [ex, ey] = at(joint, angles[k]), [nx, ny] = at(joint, angles[k + 1]), [fx, fy] = at(k + 2, angles[k + 1]);
    if (Math.hypot(nx - ex, ny - ey) < 0.05) return [ex, ey];
    const cross = (ex - sx) * (fy - ny) - (ey - sy) * (fx - nx);
    if (!cross || Math.abs(turn) >= Math.PI / 2) return undefined;
    const along = ((nx - sx) * (fy - ny) - (ny - sy) * (fx - nx)) / cross, after = ((nx - sx) * (ey - sy) - (ny - sy) * (ex - sx)) / cross;
    // An inner join's edges cross within both; an outer join's miter lies past this edge's end and before the next,
    // and is kept only while it stays within a tenth of a pixel of the round join.
    const inner = along >= 0 && along <= 1 && after >= 0 && after <= 1, outer = along >= 1 && after <= 0;
    if (!inner && !(outer && r * (1 / Math.cos(turn / 2) - 1) <= 0.1)) return undefined;
    return [sx + along * (ex - sx), sy + along * (ey - sy)];
  };
  const lefts: [number, number][] = [], rights: [number, number][] = [];
  for (let k = 0; k + 1 < left.length; k++) {
    const l = meet(left, k), r = meet(right, k);
    if (!l || !r) { outlineRun(circles.slice(0, k + 2), path); outlineRun(circles.slice(k + 1), path); return; }
    lefts.push(l); rights.push(r);
  }
  const last = circles.length - 1, segments = left.length, [lx, ly, lr] = circles[last], [fx, fy, fr] = circles[0];
  path.move(...at(0, left[0]));
  for (const point of lefts) path.line(...point);
  path.line(...at(last, left[segments - 1]));
  path.around(lx, ly, lr, left[segments - 1], right[segments - 1]);
  for (let k = rights.length - 1; k >= 0; k--) path.line(...rights[k]);
  path.line(...at(0, right[0]));
  path.around(fx, fy, fr, right[0], left[0] - 2 * Math.PI);
  path.close();
}
const contains = ([ax, ay, ar]: [number, number, number], [bx, by, br]: [number, number, number]) => Math.hypot(bx - ax, by - ay) <= ar - br;
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Compact path data: relative commands, by default at a tenth of a pixel, measured between rounded points so nothing drifts. */
class PathWriter {
  constructor(private round = tenth) {}
  private text = '';
  private command = '';
  private x = 0; private y = 0; private startX = 0; private startY = 0;
  private to(x: number, y: number) {
    const rx = this.round(x), ry = this.round(y), dx = this.round(rx - this.x), dy = this.round(ry - this.y);
    this.x = rx; this.y = ry;
    return [dx, dy];
  }
  /** A repeated command letter is implied, so its numbers just continue. */
  private write(command: string, values: number[]) {
    const numbers = compactNumbers(values);
    if (command !== this.command) this.text += command + numbers;
    else this.text += numbers.startsWith('-') || (numbers.startsWith('.') && /\.\d*$/.test(this.text)) ? numbers : ' ' + numbers;
    this.command = command;
  }
  move(x: number, y: number) {
    const first = !this.text, [dx, dy] = this.to(x, y);
    this.write(first ? 'M' : 'm', first ? [this.x, this.y] : [dx, dy]);
    // Numbers after a move are lines; never imply them.
    this.command = '';
    this.startX = this.x; this.startY = this.y;
  }
  line(x: number, y: number) { this.write('l', this.to(x, y)); }
  /**
   * Around the circle at (cx, cy) from angle `from` to `to`, in quarter turns at most: a rounded endpoint barely
   * moves a short arc, but can shift a half circle's centre by a pixel.
   */
  around(cx: number, cy: number, radius: number, from: number, to: number) {
    const r = this.round(radius), pieces = Math.max(1, Math.ceil(Math.abs(to - from) / (Math.PI / 2) - 1e-9));
    for (let i = 1; i <= pieces; i++) {
      const angle = from + (to - from) * i / pieces;
      this.write('a', [r, r, 0, 0, to > from ? 1 : 0, ...this.to(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle))]);
    }
  }
  close() { this.text += 'z'; this.command = 'z'; this.x = this.startX; this.y = this.startY; }
  path() { return this.text; }
}
const tenth = (value: number) => Math.round(value * 10) / 10 || 0;
const hundredth = (value: number) => Math.round(value * 100) / 100 || 0;
/** Numbers joined as SVG allows: no leading zeros, and no separator before a sign or a second decimal point. */
function compactNumbers(values: number[]) {
  let text = '', previous = '';
  for (const value of values) {
    const item = String(value).replace(/^(-?)0\./, '$1.');
    text += !text || item.startsWith('-') || (item.startsWith('.') && previous.includes('.')) ? item : ' ' + item;
    previous = item;
  }
  return text;
}

/** True when a circle of `radius` at (x, y) touches the stroke. */
export function hitsStroke(stroke: VectorStroke, x: number, y: number, radius: number) {
  if (stroke.fill && fillContains(stroke, x, y)) return true;
  const p = stroke.points, starts = new Set(stroke.breaks);
  for (let i = 0; i < p.length; i += 3) {
    const j = Math.max(0, starts.has(i / 3) ? i : i - 3), ax = p[j], ay = p[j + 1], bx = p[i], by = p[i + 1];
    const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    const reach = radius + radiusAt(stroke, p[i + 2]);
    if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= reach * reach) return true;
  }
  return false;
}

export function pointInPolygon(x: number, y: number, polygon: readonly (readonly [number, number])[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** True when every sample is inside and no segment between samples crosses the polygon's edge. */
export function strokeInPolygon(stroke: VectorStroke, polygon: readonly (readonly [number, number])[]) {
  const p = stroke.points;
  if (!p.length) return false;
  for (let i = 0; i < p.length; i += 3) {
    if (!pointInPolygon(p[i], p[i + 1], polygon)) return false;
    if (i && polygon.some((a, j) => segmentsCross(p[i - 3], p[i - 2], p[i], p[i + 1], a, polygon[(j + 1) % polygon.length]))) return false;
  }
  return true;
}
function segmentsCross(ax: number, ay: number, bx: number, by: number, [cx, cy]: readonly [number, number], [dx, dy]: readonly [number, number]) {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) < 0 && side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) < 0;
}

/** Replace the whole stroke list; undo swaps it back. Stroke arrays are shared, never mutated in place. */
export function replaceStrokes(layer: VectorLayerData, next: VectorStroke[], label: string): HistoryCommand {
  let other = layer.strokes;
  layer.strokes = next; layer.touch();
  const swap = () => { const live = layer.strokes; layer.strokes = other; other = live; layer.touch(); };
  return { label, bytes: 64 + next.length * 8, undo: swap, redo: swap };
}

export function transformStroke(stroke: VectorStroke, from: Rect, to: Rect): VectorStroke {
  const sx = to.width / Math.max(1e-6, from.width), sy = to.height / Math.max(1e-6, from.height), points = stroke.points.slice();
  for (let i = 0; i < points.length; i += 3) { points[i] = round(to.x + (points[i] - from.x) * sx); points[i + 1] = round(to.y + (points[i + 1] - from.y) * sy); }
  return { ...stroke, points, size: stroke.size * Math.sqrt(Math.abs(sx * sy)) };
}

const VECTOR_HEADER = '<svg xmlns="http://www.w3.org/2000/svg" data-visual-vector="1"';

/**
 * Vector layers are standalone SVG files: viewable anywhere, with the samples kept for editing. Strokes are
 * simplified at `compression` first. A fixed-width stroke is its stroked centre line, which is also its samples;
 * a pressure stroke is its filled outline, with its samples in `data-samples` (relative to the one before).
 * Only brush settings that differ from the defaults are written; stroke ids live in memory only.
 */
export function serializeVector(layer: VectorLayerData, width: number, height: number, compression = DEFAULT_COMPRESSION) {
  const round = compression > 0 ? tenth : hundredth;
  const body = layer.strokes.map((original) => {
    if (original.fill) return `<path fill="${original.color}"${original.opacity !== 1 ? ` fill-opacity="${original.opacity}"` : ''} fill-rule="evenodd" data-fill="1" d="${ringPath(original, round)}"/>`;
    const stroke = simplifyStroke(original, compression), lineWidth = hundredth(2 * radiusAt(stroke, 1));
    const meta = [stroke.sizePressure || stroke.size !== lineWidth ? `size:${stroke.size}` : '', stroke.minSize ? `min:${stroke.minSize}` : '',
      stroke.sizePressure ? 'pressure:1' : '', stroke.pressureGamma !== 1 ? `gamma:${stroke.pressureGamma}` : ''].filter(Boolean).join(';');
    const brush = meta ? ` data-brush="${meta}"` : '';
    const opacity = stroke.opacity !== 1 ? ` ${stroke.sizePressure ? 'fill' : 'stroke'}-opacity="${stroke.opacity}"` : '';
    if (!stroke.sizePressure) return `<path stroke="${stroke.color}"${opacity} stroke-width="${lineWidth}"${brush} d="${centerLine(stroke, round)}"/>`;
    const samples: string[] = [], p = stroke.points;
    for (let i = 0; i < p.length; i += 3) {
      const x = i ? round(p[i] - p[i - 3]) : p[i], y = i ? round(p[i + 1] - p[i - 2]) : p[i + 1];
      samples.push([x, y, p[i + 2]].map((value) => String(value).replace(/^(-?)0\./, '$1.')).join(','));
    }
    return `<path fill="${stroke.color}"${opacity}${brush} data-samples="${samples.join(' ')}" d="${outlinePath(stroke)}"/>`;
  }).join('\n');
  return `${VECTOR_HEADER} width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n<g fill="none" fill-rule="nonzero" stroke-linecap="round" stroke-linejoin="round">\n${body}\n</g>\n</svg>\n`;
}

/** How a stroke's `outlinePath` is filled: even-odd for filled areas (holes stay open), nonzero for strokes. */
export const fillRule = (stroke: VectorStroke): 'evenodd' | 'nonzero' => stroke.fill ? 'evenodd' : 'nonzero';
/** A filled stroke's rings, in absolute coordinates. */
function ringPath(stroke: VectorStroke, round: (value: number) => number) {
  return fillRings(stroke).map((ring) => ring.map(([x, y], i) => `${i ? 'L' : 'M'}${round(x)} ${round(y)}`).join('') + 'Z').join('');
}
/** Points and ring starts back from `ringPath`. */
function ringPoints(d: string, offsetX: number, offsetY: number) {
  const points: number[] = [], breaks: number[] = [];
  for (const part of d.split(/M/i).map((item) => item.trim()).filter(Boolean)) {
    const numbers = (part.match(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    if (numbers.length < 6) continue;
    if (points.length) breaks.push(points.length / 3);
    for (let i = 0; i + 1 < numbers.length; i += 2) points.push(numbers[i] + offsetX, numbers[i + 1] + offsetY, 1);
  }
  return { points, breaks };
}

/** The samples as one relative polyline; a single sample is a zero-length line, which round caps draw as a dot. */
function centerLine(stroke: VectorStroke, round: (value: number) => number) {
  const path = new PathWriter(round), p = stroke.points;
  path.move(p[0], p[1]);
  if (p.length === 3) path.line(p[0], p[1]);
  for (let i = 3; i < p.length; i += 3) path.line(p[i], p[i + 1]);
  return path.path();
}
/** Samples back from a centre line written by `centerLine`: an absolute move, then relative lines. */
function centerLinePoints(d: string) {
  if (!/^M[^a-zA-Z]*(?:l[^a-zA-Z]*)*$/.test(d.trim())) return [];
  const numbers = (d.match(/-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number), points: number[] = [];
  let x = 0, y = 0;
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    x = i ? hundredth(x + numbers[i]) : numbers[i]; y = i ? hundredth(y + numbers[i + 1]) : numbers[i + 1];
    const n = points.length;
    if (n && points[n - 3] === x && points[n - 2] === y) continue;
    points.push(x, y, 1);
  }
  return points;
}

export function isVectorFile(text: string) { return text.startsWith(VECTOR_HEADER); }

/** Parse without a DOM so the engine also runs in workers and Node. */
export function parseVector(text: string, offsetX = 0, offsetY = 0): VectorLayerData {
  if (!isVectorFile(text)) throw new Error('This is not a visual.editor vector layer.');
  const layer = new VectorLayerData();
  for (const match of text.matchAll(/<path\b([^>]*)\/?>/g)) {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    if (attrs['data-fill']) {
      const { points, breaks } = ringPoints(attrs.d ?? '', offsetX, offsetY);
      if (points.length) layer.strokes.push({ id: attrs.id || strokeId(), points, ...(breaks.length ? { breaks } : {}), fill: true, color: attrs.fill ?? '#000000',
        opacity: Number(attrs['fill-opacity'] ?? 1), size: 0, minSize: 0, sizePressure: false, pressureGamma: 1 });
      continue;
    }
    const meta = Object.fromEntries((attrs['data-brush'] ?? '').split(';').map((part) => part.split(':')));
    const relative = attrs['data-samples'] !== undefined, stroked = !relative && attrs['data-points'] === undefined && attrs.stroke !== undefined;
    const points: number[] = [];
    if (stroked) {
      const line = centerLinePoints(attrs.d ?? '');
      for (let i = 0; i < line.length; i += 3) points.push(line[i] + offsetX, line[i + 1] + offsetY, 1);
    } else {
      let x = offsetX, y = offsetY;
      for (const triple of (attrs[relative ? 'data-samples' : 'data-points'] ?? '').trim().split(/\s+/)) {
        const [px, py, pressure] = triple.split(',').map(Number);
        if (![px, py].every(Number.isFinite)) continue;
        x = relative && points.length ? hundredth(x + px) : px + offsetX; y = relative && points.length ? hundredth(y + py) : py + offsetY;
        points.push(x, y, Number.isFinite(pressure) ? pressure : 1);
      }
    }
    if (!points.length) continue;
    layer.strokes.push({ id: attrs.id || strokeId(), points, color: (stroked ? attrs.stroke : attrs.fill) ?? '#000000',
      opacity: Number(attrs[stroked ? 'stroke-opacity' : 'fill-opacity'] ?? 1), size: Number(meta.size) || (stroked && Number(attrs['stroke-width'])) || 3, minSize: Number(meta.min) || 0,
      sizePressure: meta.pressure === '1', pressureGamma: Number(meta.gamma) || 1 });
  }
  return layer;
}
