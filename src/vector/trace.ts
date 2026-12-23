import type { RGBAImage } from '../raster/surface';

type Point = [number, number];

/** Drop points that stay within `tolerance` of the line between their neighbours (Douglas–Peucker). `points` holds `stride` numbers per point, all of which count. */
export function simplify(points: readonly number[], tolerance: number, stride = 3, weights: readonly number[] = []): number[] {
  const count = points.length / stride;
  if (count < 3) return points.slice();
  const keep = new Uint8Array(count), stack: Point[] = [[0, count - 1]];
  keep[0] = keep[count - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop()!, ax = points[a * stride], ay = points[a * stride + 1], dx = points[b * stride] - ax, dy = points[b * stride + 1] - ay, length = dx * dx + dy * dy;
    let worst = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i * stride] - ax, py = points[i * stride + 1] - ay, t = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
      let off = Math.hypot(px - t * dx, py - t * dy);
      for (let k = 2; k < stride; k++) off += Math.abs(points[i * stride + k] - points[a * stride + k] - t * (points[b * stride + k] - points[a * stride + k])) * (weights[k - 2] ?? 0);
      if (off > worst) { worst = off; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (keep[i]) for (let k = 0; k < stride; k++) out.push(points[i * stride + k]);
  return out;
}

/** The connected pixels around (x, y) that look like it. `open` when the area runs into the edge of the picture. */
export function matchArea(image: RGBAImage, x: number, y: number, options: { tolerance?: number; allowed?: (x: number, y: number) => boolean } = {}) {
  const { data, width, height } = image, { tolerance = 40, allowed } = options, mask = new Uint8Array(width * height), start = (y * width + x) * 4;
  const seed = [data[start], data[start + 1], data[start + 2], data[start + 3]];
  const matches = (px: number, py: number) => {
    const i = py * width + px;
    if (mask[i] || (allowed && !allowed(px, py))) return false;
    const p = i * 4;
    // A clear pixel has no color of its own: only its alpha counts.
    if (Math.abs(data[p + 3] - seed[3]) > tolerance) return false;
    return seed[3] <= tolerance || (Math.abs(data[p] - seed[0]) <= tolerance && Math.abs(data[p + 1] - seed[1]) <= tolerance && Math.abs(data[p + 2] - seed[2]) <= tolerance);
  };
  const stack: Point[] = [[x, y]];
  let open = false, area = 0;
  while (stack.length) {
    const [sx, sy] = stack.pop()!;
    if (!matches(sx, sy)) continue;
    let left = sx, right = sx;
    while (left > 0 && matches(left - 1, sy)) left--;
    while (right < width - 1 && matches(right + 1, sy)) right++;
    mask.fill(1, sy * width + left, sy * width + right + 1); area += right - left + 1;
    if (left === 0 || right === width - 1 || sy === 0 || sy === height - 1) open = true;
    for (const ny of [sy - 1, sy + 1]) {
      if (ny < 0 || ny >= height) continue;
      let run = false;
      for (let i = left; i <= right; i++) { const match = matches(i, ny); if (match && !run) stack.push([i, ny]); run = match; }
    }
  }
  return { mask, open, area };
}

/** Grow a mask by `radius` pixels, so a fill reaches under the soft edges of the lines around it. */
export function growMask(mask: Uint8Array, width: number, height: number, radius: number) {
  let from = mask;
  for (let pass = 0; pass < radius; pass++) {
    const next = from.slice();
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!from[i] && ((x && from[i - 1]) || (x < width - 1 && from[i + 1]) || (y && from[i - width]) || (y < height - 1 && from[i + width]))) next[i] = 1;
    }
    from = next;
  }
  return from;
}

/** Outlines of a mask as closed rings, holes included (fill them even-odd). */
export function traceMask(mask: Uint8Array, width: number, height: number, tolerance = 0.6): Point[][] {
  const w = width + 1, at = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  // Edges between inside and outside, as steps from grid corner to grid corner with the inside on the right.
  const next = new Map<number, number[]>();
  const edge = (x0: number, y0: number, x1: number, y1: number) => { const key = y0 * w + x0, list = next.get(key); if (list) list.push(y1 * w + x1); else next.set(key, [y1 * w + x1]); };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!at(x, y)) continue;
    if (!at(x, y - 1)) edge(x, y, x + 1, y);
    if (!at(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
    if (!at(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
    if (!at(x - 1, y)) edge(x, y + 1, x, y);
  }
  const rings: Point[][] = [];
  for (const start of next.keys()) {
    while (next.get(start)?.length) {
      const flat: number[] = [];
      let from = start, to: number;
      // Midpoints of the steps, which turns pixel staircases into slopes.
      do {
        const list = next.get(from)!;
        to = list.pop()!; if (!list.length) next.delete(from);
        flat.push((from % w + to % w) / 2, (Math.floor(from / w) + Math.floor(to / w)) / 2);
        from = to;
      } while (from !== start && next.has(from));
      const count = flat.length / 2;
      if (count < 4) continue;
      // A ring has no ends: simplify it as two halves between its start and the point opposite.
      const half = Math.floor(count / 2) * 2, a = simplify(flat.slice(0, half + 2), tolerance, 2), b = simplify([...flat.slice(half), flat[0], flat[1]], tolerance, 2);
      const joined = [...a.slice(0, -2), ...b.slice(0, -2)], ring: Point[] = [];
      for (let i = 0; i < joined.length; i += 2) ring.push([joined[i], joined[i + 1]]);
      if (ring.length > 2) rings.push(ring);
    }
  }
  return rings;
}
