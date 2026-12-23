/**
 * The square tiling of a globe: a cube wrapped around it, each face cut into squares by equal angles (the tangent
 * adjustment), which keeps them near the same size everywhere. After
 * https://www.redblobgames.com/x/1938-square-tiling-of-sphere/
 *
 * Points are unit vectors from the middle of the globe. The world's center is the middle of the front face, and as
 * the number of squares across a face is even, it is an intersection.
 */
export type Vec = [number, number, number];
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const mix = (a: Vec, p: number, b: Vec, q: number, c: Vec, r: number): Vec => [a[0] * p + b[0] * q + c[0] * r, a[1] * p + b[1] * q + c[1] * r, a[2] * p + b[2] * q + c[2] * r];
export const unit = (a: Vec): Vec => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const minus = (a: Vec): Vec => [0 - a[0], 0 - a[1], 0 - a[2]];

/** A face of the cube: its middle, and the directions its columns and rows count in (right and down on the front face). */
export interface Face { n: Vec; a: Vec; b: Vec }
const FRONT: Face = { n: [0, 0, 1], a: [1, 0, 0], b: [0, -1, 0] };
/** The next face over an edge, turned so that rows or columns run on across it. */
const right = ({ n, a, b }: Face): Face => ({ n: a, a: minus(n), b }), left = ({ n, a, b }: Face): Face => ({ n: minus(a), a: n, b });
const down = ({ n, a, b }: Face): Face => ({ n: b, a, b: minus(n) }), up = ({ n, a, b }: Face): Face => ({ n: minus(b), a, b: n });
export const FACES: readonly Face[] = [FRONT, right(FRONT), right(right(FRONT)), left(FRONT), up(FRONT), down(FRONT)];

/** Squares across a face: as near as an even number gets to one unit each. */
export const squaresAcross = (radius: number) => 2 * Math.max(1, Math.round(Math.PI / 4 * radius));

/** The face a point is on. */
export function faceOf(p: Vec): Face {
  let best = FACES[0];
  for (const face of FACES) if (dot(face.n, p) > dot(best.n, p) + 1e-12) best = face;
  return best;
}
/** Where a point is on a face, in squares from its middle. */
const onFace = ({ n, a, b }: Face, p: Vec, across: number): [number, number] => {
  const front = dot(p, n), turn = across / (Math.PI / 2);
  return [Math.atan2(dot(p, a), front) * turn, Math.atan2(dot(p, b), front) * turn];
};
/** The point some squares from the middle of a face. Past an edge it goes on over the next face. */
export function pointAt(face: Face, i: number, j: number, across: number): Vec {
  const half = across / 2;
  if (Math.max(Math.abs(i), Math.abs(j)) > half + 1e-9) {
    if (Math.abs(i) >= Math.abs(j)) return i > 0 ? pointAt(right(face), i - across, j, across) : pointAt(left(face), i + across, j, across);
    return j > 0 ? pointAt(down(face), i, j - across, across) : pointAt(up(face), i, j + across, across);
  }
  const turn = Math.PI / 2 / across;
  return unit(mix(face.n, 1, face.a, Math.tan(i * turn), face.b, Math.tan(j * turn)));
}
/** The other way round: a point anywhere on the globe, counted in squares from the middle of `face`. */
export function squaresTo(face: Face, p: Vec, across: number): [number, number] {
  const { n } = faceOf(p);
  let best: [number, number] | undefined;
  for (const [there, i, j] of [[face, 0, 0], [right(face), 1, 0], [left(face), -1, 0], [down(face), 0, 1], [up(face), 0, -1],
    [right(right(face)), 2, 0], [left(left(face)), -2, 0], [down(down(face)), 0, 2], [up(up(face)), 0, -2]] as [Face, number, number][]) {
    if (dot(there.n, n) < 0.5) continue;
    const [u, v] = onFace(there, p, across), at: [number, number] = [u + i * across, v + j * across];
    if (!best || Math.hypot(...at) < Math.hypot(...best) - 1e-9) best = at;
  }
  return best!;
}
/** The intersection nearest to a point. */
export function nearestCorner(p: Vec, across: number): { face: Face; i: number; j: number; point: Vec } {
  const face = faceOf(p), [i, j] = onFace(face, p, across).map((value) => Math.round(value) + 0);
  return { face, i, j, point: pointAt(face, i, j, across) };
}
/**
 * The tiling's lines within `reach` radians of `middle`, as runs of points no further than `step` radians apart. Each is part
 * of a great circle.
 */
export function gridLines(middle: Vec, reach: number, across: number, step: number): Vec[][] {
  const lines: Vec[][] = [], half = across / 2, turn = Math.PI / 2 / across, near = Math.sin(Math.min(Math.PI / 2, reach)), cap = Math.cos(reach);
  for (const { n, a, b } of FACES) for (const [side, along] of [[a, b], [b, a]] as const) for (let i = -half; i <= half; i++) {
    const cos = Math.cos(i * turn), sin = Math.sin(i * turn);
    // How far the line's circle passes from the middle, then the part of it within reach.
    const off = dot(middle, side) * cos - dot(middle, n) * sin;
    if (Math.abs(off) > near) continue;
    const start = mix(n, cos, side, sin, n, 0), end = Math.atan(cos), at = Math.atan2(dot(middle, along), dot(middle, start)), wide = Math.acos(Math.max(-1, Math.min(1, cap / Math.sqrt(Math.max(1e-300, 1 - off * off)))));
    const from = Math.max(-end, at - wide), to = Math.min(end, at + wide);
    if (to <= from) continue;
    const parts = Math.max(1, Math.ceil((to - from) / step));
    lines.push(Array.from({ length: parts + 1 }, (_, k) => { const t = from + (to - from) * k / parts; return mix(start, Math.cos(t), along, Math.sin(t), n, 0); }));
  }
  return lines;
}
