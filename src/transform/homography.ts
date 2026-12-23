import type { Rect, RGBAImage } from '../raster/surface';

export type Point = [number, number];
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];
/** Row-major 3×3 projective matrix. */
export type Matrix3 = [number, number, number, number, number, number, number, number, number];

export const rectQuad = (rect: Rect): Quad => [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x + rect.width, rect.y + rect.height], [rect.x, rect.y + rect.height]];

/** Projective map from the unit square to a quad (Heckbert's square-to-quad). */
export function squareToQuad(q: Quad): Matrix3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  if (Math.abs(sx) < 1e-12 && Math.abs(sy) < 1e-12) {
    return [x1 - x0, x3 - x0, x0, y1 - y0, y3 - y0, y0, 0, 0, 1];
  }
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

export function invertMatrix(m: Matrix3): Matrix3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-15) throw new Error('The transform is degenerate.');
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
}

export function multiplyMatrix(m: Matrix3, n: Matrix3): Matrix3 {
  const r = new Array(9) as Matrix3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = m[i * 3] * n[j] + m[i * 3 + 1] * n[3 + j] + m[i * 3 + 2] * n[6 + j];
  return r;
}

export function applyMatrix(m: Matrix3, x: number, y: number): Point {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

/** Matrix mapping document points inside `from` to their transformed position inside `quad`. */
export function rectToQuad(from: Rect, quad: Quad): Matrix3 {
  const normalize: Matrix3 = [1 / Math.max(1e-9, from.width), 0, -from.x / Math.max(1e-9, from.width), 0, 1 / Math.max(1e-9, from.height), -from.y / Math.max(1e-9, from.height), 0, 0, 1];
  return multiplyMatrix(squareToQuad(quad), normalize);
}

export function quadBounds(quad: Quad): Rect {
  const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
  const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
  return { x, y, width: Math.ceil(Math.max(...xs)) - x, height: Math.ceil(Math.max(...ys)) - y };
}

/** True when the quad is convex and not self-intersecting (all corner turns share a sign). */
export function isConvex(quad: Quad) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = quad[i], [bx, by] = quad[(i + 1) % 4], [cx, cy] = quad[(i + 2) % 4];
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(cross) < 1e-9) return false;
    if (!sign) sign = Math.sign(cross); else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/**
 * Warp `image` (covering `from`) into document space through a projective transform, with bilinear
 * sampling. Returns the warped pixels and the rectangle they cover, optionally clipped to `limit`.
 */
export function warpImage(image: RGBAImage, from: Rect, quad: Quad, limit?: Rect): { image: RGBAImage; rect: Rect } | undefined {
  let rect = quadBounds(quad);
  if (limit) {
    const x = Math.max(rect.x, limit.x), y = Math.max(rect.y, limit.y);
    rect = { x, y, width: Math.min(rect.x + rect.width, limit.x + limit.width) - x, height: Math.min(rect.y + rect.height, limit.y + limit.height) - y };
  }
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  const inverse = invertMatrix(squareToQuad(quad)), src = image.data, w = image.width, h = image.height;
  const out = new Uint8ClampedArray(rect.width * rect.height * 4);
  const [a, b, c, d, e, f, g, hh, i] = inverse;
  for (let py = 0; py < rect.height; py++) {
    const y = rect.y + py + 0.5;
    for (let px = 0; px < rect.width; px++) {
      const x = rect.x + px + 0.5, wq = g * x + hh * y + i;
      const u = (a * x + b * y + c) / wq, v = (d * x + e * y + f) / wq;
      if (u < 0 || v < 0 || u > 1 || v > 1) continue;
      const sx = u * w - 0.5, sy = v * h - 0.5, x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      let r = 0, gg = 0, bb = 0, aa = 0;
      for (let k = 0; k < 4; k++) {
        const qx = x0 + (k & 1), qy = y0 + (k >> 1);
        if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
        const weight = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy), s = (qy * w + qx) * 4, alpha = src[s + 3] * weight;
        aa += alpha; r += src[s] * alpha; gg += src[s + 1] * alpha; bb += src[s + 2] * alpha;
      }
      if (aa <= 0) continue;
      const o = (py * rect.width + px) * 4;
      out[o] = r / aa; out[o + 1] = gg / aa; out[o + 2] = bb / aa; out[o + 3] = aa;
    }
  }
  return { image: { width: rect.width, height: rect.height, data: out }, rect };
}

// ---------------------------------------------------------------- quad editing helpers

export const quadCenter = (q: Quad): Point => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
export const translateQuad = (q: Quad, dx: number, dy: number): Quad => q.map(([x, y]) => [x + dx, y + dy]) as Quad;
export function rotateQuad(q: Quad, radians: number, center = quadCenter(q)): Quad {
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return q.map(([x, y]) => [center[0] + (x - center[0]) * cos - (y - center[1]) * sin, center[1] + (x - center[0]) * sin + (y - center[1]) * cos]) as Quad;
}
export function scaleQuad(q: Quad, factor: number, center = quadCenter(q)): Quad {
  return q.map(([x, y]) => [center[0] + (x - center[0]) * factor, center[1] + (y - center[1]) * factor]) as Quad;
}
/** Move one corner (0..3) to a point: stretching and shearing. */
export function moveCorner(q: Quad, corner: number, point: Point): Quad {
  const next = q.map((p) => [...p]) as Quad; next[corner] = [...point]; return next;
}
/**
 * Drag an edge midpoint (0 = top, 1 = right, 2 = bottom, 3 = left) to scale along one axis only:
 * both corners of the edge move by the drag projected on the direction across the quad.
 */
export function moveEdge(q: Quad, edge: number, dx: number, dy: number): Quad {
  const a = edge, b = (edge + 1) % 4, opposite = [(edge + 3) % 4, (edge + 2) % 4];
  const mid: Point = [(q[a][0] + q[b][0]) / 2, (q[a][1] + q[b][1]) / 2];
  const far: Point = [(q[opposite[0]][0] + q[opposite[1]][0]) / 2, (q[opposite[0]][1] + q[opposite[1]][1]) / 2];
  let nx = mid[0] - far[0], ny = mid[1] - far[1];
  const length = Math.hypot(nx, ny) || 1; nx /= length; ny /= length;
  const along = dx * nx + dy * ny;
  const next = q.map((p) => [...p]) as Quad;
  for (const corner of [a, b]) next[corner] = [q[corner][0] + nx * along, q[corner][1] + ny * along];
  return next;
}
export const edgeMidpoint = (q: Quad, edge: number): Point => [(q[edge][0] + q[(edge + 1) % 4][0]) / 2, (q[edge][1] + q[(edge + 1) % 4][1]) / 2];

// ---------------------------------------------------------------- the transform tool's steps

export type TransformAxis = 'all' | 'horizontal' | 'vertical';
/** Turning snaps to whole multiples of this, in degrees. */
export const ANGLE_SNAP = 45;
/** With snapping, one step makes a selection larger or smaller by this much of the size it had before it was transformed. */
export const SIZE_STEP = 0.1;
/** Without snapping, one step makes it this many times larger, or smaller. */
export const SIZE_RATIO = 1.1;
/** The same direction as an angle above -180° and up to 180°. */
export const wrapAngle = (degrees: number) => { const turn = ((degrees % 360) + 360) % 360; return turn > 180 ? turn - 360 : turn; };
/** Turned by steps, left (below 0) or right: to the next multiples of 45°, or by degrees, and parts of them, without snapping. */
export function nextAngle(degrees: number, steps: number, snap = true) {
  if (!snap) return wrapAngle(degrees + steps);
  const at = degrees / ANGLE_SNAP, by = Math.sign(steps) * Math.max(1, Math.round(Math.abs(steps)));
  return steps ? wrapAngle((steps > 0 ? Math.floor(at + 1e-6) + by : Math.ceil(at - 1e-6) + by) * ANGLE_SNAP) : wrapAngle(degrees);
}
/** How far a quad is turned, in degrees clockwise: the direction from the middle of its left side to that of its right side. */
export function quadAngle(q: Quad) { const [ax, ay] = edgeMidpoint(q, 3), [bx, by] = edgeMidpoint(q, 1); return wrapAngle(Math.atan2(by - ay, bx - ax) * 180 / Math.PI); }
/** Turn a quad around its middle until it is at an angle. */
export function turnQuad(q: Quad, degrees: number): Quad { return rotateQuad(q, (degrees - quadAngle(q)) * Math.PI / 180); }
/** Scale a quad along its own two directions, around its middle, however it was turned. */
export function stretchQuad(q: Quad, horizontal: number, vertical: number): Quad {
  const matrix = squareToQuad(q), at = (u: number, v: number) => applyMatrix(matrix, 0.5 + (u - 0.5) * horizontal, 0.5 + (v - 0.5) * vertical);
  return [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
}
/** Width and height. */
type Size = readonly [number, number];
/**
 * The side of the upright box around a turned rectangle that says how large it is along an axis. That is
 * `own * size + rest`, where `size` is the rectangle's side that is being resized.
 */
function boxSide([width, height]: Size, degrees: number, axis: TransformAxis) {
  const turn = degrees * Math.PI / 180, cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn)), most = Math.max(cos, sin), least = Math.min(cos, sin);
  if (axis === 'all') return { size: Math.max(width * cos + height * sin, width * sin + height * cos), own: 1, rest: 0 };
  return axis === 'horizontal' ? { size: width, own: most, rest: height * least } : { size: height, own: most, rest: width * least };
}
/** The scale nearest to `by` that makes the upright box around a turned rectangle a whole number of units, at least one. */
export function fitScale(now: Size, degrees: number, axis: TransformAxis, by: number, unit: number) {
  const { size, own, rest } = boxSide(now, degrees, axis);
  if (!(size > 1e-9)) return by;
  const units = Math.max(1, Math.floor(rest / unit + 1e-6) + (rest > 1e-9 ? 1 : 0), Math.round((own * size * by + rest) / unit));
  return (units * unit - rest) / (own * size);
}
/**
 * How many times larger steps make a rectangle, from its size now. Without `unit` it is smooth: any part of a step
 * works, and as many steps back undo it. With `unit` the upright box around it becomes a whole number of units;
 * a step is `share` of the size it had at first, `was`, or else one unit.
 */
export function stepScale(now: Size, degrees: number, axis: TransformAxis, steps: number, unit?: number, was?: Size, share = SIZE_STEP) {
  if (!steps) return 1;
  const { size, own, rest } = boxSide(now, degrees, axis);
  if (!(size > 1e-9)) return 1;
  if (!unit) return SIZE_RATIO ** steps;
  const side = own * size + rest, first = was ? boxSide(was, degrees, axis) : undefined, step = first ? Math.max(unit, share * first.own * first.size) : unit;
  const wanted = (side + steps * (first ? share * first.own * first.size : unit)) / unit, at = side / unit;
  // Always at least one unit further, and never away to nothing.
  const units = steps > 0 ? Math.max(Math.floor(at + 1e-6) + 1, Math.round(wanted)) : Math.max(Math.ceil((rest + step * (rest ? .5 : 1)) / unit - 1e-6), Math.min(Math.ceil(at - 1e-6) - 1, Math.round(wanted)));
  const next = (units * unit - rest) / own;
  return steps < 0 && next >= size || next <= 0 ? 1 : next / size;
}
/** A quad larger or smaller by steps, smoothly or, when snapping, to a box of whole pixels. Horizontal and vertical are its own directions, and `from` is how it was. */
export function growQuad(from: Rect, q: Quad, axis: TransformAxis, steps: number, snap = true): Quad {
  const across = (a: number, b: number) => { const p = edgeMidpoint(q, a), r = edgeMidpoint(q, b); return Math.hypot(p[0] - r[0], p[1] - r[1]); };
  const now: Point = [across(1, 3), across(0, 2)], by = stepScale(now, quadAngle(q), axis, steps, snap ? 1 : undefined, [from.width, from.height]);
  if (steps < 0 && (axis === 'horizontal' ? now[0] : axis === 'vertical' ? now[1] : Math.max(...now)) * by < 1 - 1e-6) return q;
  return stretchQuad(q, axis === 'vertical' ? 1 : by, axis === 'horizontal' ? 1 : by);
}
/** Move a quad; when snapping, the box around it to whole pixels. */
export function nudgeQuad(q: Quad, dx: number, dy: number, snap = true): Quad {
  if (!snap) return translateQuad(q, dx, dy);
  const x = Math.min(...q.map((p) => p[0])), y = Math.min(...q.map((p) => p[1]));
  return translateQuad(q, dx ? Math.round(x + dx) - x : 0, dy ? Math.round(y + dy) - y : 0);
}
