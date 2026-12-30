/** Tools that lay down fixed-width strokes, each with its own size, color and opacity. A line is one of the shapes. */
export type PaintTool = 'highlighter' | 'shape';
export const PAINT_TOOLS: readonly PaintTool[] = ['highlighter', 'shape'];
export const isPaintTool = (value: unknown): value is PaintTool => PAINT_TOOLS.includes(value as PaintTool);

export type ShapeKind = 'line' | 'square' | 'rectangle' | 'circle' | 'oval';
export const SHAPE_KINDS: readonly ShapeKind[] = ['line', 'square', 'rectangle', 'circle', 'oval'];
export const isShapeKind = (value: unknown): value is ShapeKind => SHAPE_KINDS.includes(value as ShapeKind);
/** Shapes with an inside, which the shape tool can fill. */
export const fillable = (kind: ShapeKind) => kind !== 'line';

/** Size in pixels, opacity 0…1, and color (`currentColor` is the host's ink, which may follow a theme). */
export interface PaintSettings { size: number; opacity: number; color: string }
export const INK = 'currentColor';
export const defaultPaint = (tool: PaintTool): PaintSettings => ({
  highlighter: { size: 20, opacity: 0.4, color: '#ffd43b' },
  shape: { size: 3, opacity: 1, color: INK }
} as const)[tool];

type Point = [number, number];
const round = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** With `snap`, the angle of a line snaps to 45° steps. */
export function lineEnd(start: Point, end: Point, snap = false): Point {
  if (!snap) return end;
  if (end[0] === start[0] && end[1] === start[1]) return end;
  const angle = Math.round(Math.atan2(end[1] - start[1], end[0] - start[0]) / (Math.PI / 4)) * (Math.PI / 4);
  // Project the pointer onto the snapped direction, so the end stays level with it.
  const dx = Math.cos(angle), dy = Math.sin(angle), reach = (end[0] - start[0]) * dx + (end[1] - start[1]) * dy;
  return [round(start[0] + dx * reach), round(start[1] + dy * reach)];
}

/**
 * The outline of a shape dragged from one corner to the opposite one, as a closed polyline (a line: its two ends, its
 * angle in 45° steps with `snap`), so
 * shapes save, erase, select and move like any other stroke. Squares and circles use the shorter
 * side of the drag and stay inside it.
 */
export function shapePoints(kind: ShapeKind, from: Point, to: Point, snap = false): Point[] {
  if (kind === 'line') return [from, lineEnd(from, to, snap)];
  let width = to[0] - from[0], height = to[1] - from[1];
  if (kind === 'square' || kind === 'circle') {
    const side = Math.min(Math.abs(width), Math.abs(height));
    width = Math.sign(width || 1) * side; height = Math.sign(height || 1) * side;
  }
  const left = Math.min(from[0], from[0] + width), top = Math.min(from[1], from[1] + height);
  const right = left + Math.abs(width), bottom = top + Math.abs(height);
  if (kind === 'square' || kind === 'rectangle') {
    return ([[left, top], [right, top], [right, bottom], [left, bottom], [left, top]] as Point[]).map(([x, y]) => [round(x), round(y)]);
  }
  const cx = (left + right) / 2, cy = (top + bottom) / 2, rx = (right - left) / 2, ry = (bottom - top) / 2;
  // About one point every 6 pixels of the outline (Ramanujan's perimeter estimate).
  const perimeter = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const count = clamp(Math.round(perimeter / 6), 24, 180);
  const points: Point[] = [];
  for (let i = 0; i < count; i++) {
    const angle = i / count * Math.PI * 2;
    points.push([round(clamp(cx + rx * Math.cos(angle), left, right)), round(clamp(cy + ry * Math.sin(angle), top, bottom))]);
  }
  points.push(points[0]);
  return points;
}
