import { dot, gridLines, mix, nearestCorner, pointAt, squaresAcross, squaresTo, unit, type Vec } from './globe';
import type { ObjectRecord, WorldGeometry } from './model';

/** An affine map in canvas order: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Mat = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
/** Apply `n` first, then `m`. */
export const mulMat = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
export const applyMat = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function invertMat(m: Mat): Mat {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-300, a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}
export const matScale = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
/** Turn and scale of an object, without its position. */
export function scaleMat({ scale, angle }: Pick<ObjectRecord, 'scale' | 'angle'>): Mat {
  if (!angle) return [scale, 0, 0, scale, 0, 0];
  const turn = angle * Math.PI / 180, cos = Math.cos(turn) * scale, sin = Math.sin(turn) * scale;
  return [cos, sin, -sin, cos, 0, 0];
}
export function placementMat(o: Pick<ObjectRecord, 'x' | 'y' | 'scale' | 'angle'>): Mat { const [a, b, c, d] = scaleMat(o); return [a, b, c, d, o.x, o.y]; }

const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * A flat patch of the world around an anchor (x, y in world units). On the plane it is the plane itself; on the
 * sphere it touches the surface at the anchor and distances from the anchor are true, so drawings keep their
 * shape anywhere, poles included. In space, `stand` lifts the patch upright, its foot at that height.
 */
export interface Chart { x: number; y: number; stand?: number }
/** Where the camera is. `x`, `y` is the world point at the middle of the screen (in space, below the camera). */
export interface Pose { x: number; y: number; zoom: number; angle: number; height?: number; pitch?: number }
export interface Projected { x: number; y: number; visible: boolean; /** Screen pixels per unit there. */ scale: number }

export const DEFAULT_ZOOM = 64;
const MIN_ZOOM = 1e-6, MAX_ZOOM = 1e9, NEAR = 0.05;

/** The camera over a world, and the maps between the screen and the world for each geometry. */
export class WorldView {
  width = 1; height = 1; zoom = DEFAULT_ZOOM; version = 0;
  geometry: WorldGeometry = 'plane'; radius = 10;
  private cx = 0; private cy = 0; private turn = 0;
  // Sphere: the point facing the viewer, and what is right and down of it.
  private n: Vec = [0, 0, 1]; private e: Vec = [1, 0, 0]; private s: Vec = [0, -1, 0];
  // Space.
  private high = 2; private pitch = -0.15;

  setGeometry(geometry: WorldGeometry, radius = this.radius) {
    if (geometry === this.geometry && radius === this.radius) return;
    const pose = this.pose;
    this.geometry = geometry; this.radius = radius;
    this.pose = geometry === 'space' ? { ...pose, angle: 0, height: 2, pitch: -0.15 } : pose;
  }
  resize(width: number, height: number) { this.width = Math.max(1, width); this.height = Math.max(1, height); this.version++; }
  /** Whether strokes can be drawn: space is only looked at for now. */
  get editable() { return this.geometry !== 'space'; }

  get pose(): Pose {
    if (this.geometry === 'space') return { x: this.cx, y: this.cy, zoom: this.zoom, angle: this.turn, height: this.high, pitch: this.pitch };
    if (this.geometry === 'plane') return { x: this.cx, y: this.cy, zoom: this.zoom, angle: this.turn };
    const [x, y] = this.fromVector(this.n), anchor = this.basis(x, y);
    return { x, y, zoom: this.zoom, angle: -Math.atan2(dot(this.e, anchor.s), dot(this.e, anchor.e)) };
  }
  set pose(pose: Pose) {
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pose.zoom)); this.cx = pose.x; this.cy = pose.y; this.turn = pose.angle;
    if (pose.height !== undefined) this.high = pose.height;
    if (pose.pitch !== undefined) this.pitch = pose.pitch;
    if (this.geometry === 'sphere') {
      const { n, e, s } = this.basis(pose.x, pose.y), c = Math.cos(pose.angle), t = Math.sin(pose.angle);
      this.n = n; this.e = mix(e, c, s, -t, n, 0); this.s = mix(e, t, s, c, n, 0);
      this.zoom = Math.max(this.minZoom, this.zoom);
    }
    this.version++;
  }
  /** The whole globe always stays at least this big. */
  private get minZoom() { return this.geometry === 'sphere' ? 40 / this.radius : MIN_ZOOM; }
  /** The world's origin, upright, at the normal zoom. */
  home() { this.pose = { x: 0, y: this.geometry === 'space' ? 6 : 0, zoom: DEFAULT_ZOOM, angle: 0, height: 2, pitch: -0.15 }; }

  // ---------------------------------------------------------------- movement
  /** Drag the world by screen pixels; in space, look around instead. */
  pan(dx: number, dy: number) {
    if (this.geometry === 'plane') { const [x, y] = this.untwist(dx, dy); this.cx -= x / this.zoom; this.cy -= y / this.zoom; }
    else if (this.geometry === 'sphere') {
      const k = this.radius * this.zoom, reach = Math.min(1, 1.2 * k / Math.max(1, Math.hypot(dx, dy)));
      this.n = unit(mix(this.n, 1, this.e, -dx * reach / k, this.s, -dy * reach / k));
      this.e = unit(mix(this.e, 1, this.n, -dot(this.e, this.n), this.n, 0)); this.s = cross(this.e, this.n);
    } else { this.turn += dx * 0.004; this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + dy * 0.004)); }
    this.version++;
  }
  /**
   * Travel by screen pixels: right and down along the screen, and forward. Forward is zooming in for flat
   * geometries. In space all three move the camera through the world.
   */
  travel(right: number, down: number, forward: number) {
    if (this.geometry !== 'space') { if (right || down) this.pan(-right, -down); if (forward) this.zoomBy(Math.exp(forward / 400)); return; }
    const step = 0.008, s = Math.sin(this.turn), c = Math.cos(this.turn);
    this.cx += (right * c - forward * s) * step; this.cy += (-right * s - forward * c) * step;
    this.high = Math.max(0.1, Math.min(1e5, this.high - down * step));
    this.version++;
  }
  /** Zoom around a screen point. In space, move forward. */
  zoomBy(factor: number, x = this.width / 2, y = this.height / 2) {
    if (this.geometry === 'space') { this.travel(0, 0, Math.log(factor) * 400); return; }
    const next = Math.max(this.minZoom, Math.min(MAX_ZOOM, this.zoom * factor)), dx = x - this.width / 2, dy = y - this.height / 2, applied = next / this.zoom;
    this.zoom = next;
    // Keep the point under the pointer: after zooming it would be `applied` times further from the middle.
    this.pan(-dx * (applied - 1), -dy * (applied - 1));
  }
  rotate(angle: number) { this.pose = { ...this.pose, angle: this.pose.angle + angle }; }
  private untwist(x: number, y: number): [number, number] { const c = Math.cos(this.turn), s = Math.sin(this.turn); return [x * c + y * s, y * c - x * s]; }

  // ---------------------------------------------------------------- sphere
  private basis(x: number, y: number) {
    const lon = x / this.radius, lat = -y / this.radius, cl = Math.cos(lat), sl = Math.sin(lat), cg = Math.cos(lon), sg = Math.sin(lon);
    return { n: [cl * sg, sl, cl * cg] as Vec, e: [cg, 0, -sg] as Vec, s: [sl * sg, -cl, sl * cg] as Vec };
  }
  private fromVector(p: Vec): [number, number] { return [Math.atan2(p[0], p[2]) * this.radius, -Math.asin(Math.max(-1, Math.min(1, p[1]))) * this.radius]; }
  private facing(sx: number, sy: number): Vec | undefined {
    const k = this.radius * this.zoom, a = (sx - this.width / 2) / k, b = (sy - this.height / 2) / k, rest = 1 - a * a - b * b;
    return rest > 0 ? mix(this.e, a, this.s, b, this.n, Math.sqrt(rest)) : undefined;
  }

  /** The globe's intersection nearest to a world point. */
  corner(x: number, y: number): [number, number] { const at = this.fromVector(nearestCorner(this.basis(x, y).n, squaresAcross(this.radius)).point); return [at[0] + 0, at[1] + 0]; }
  /**
   * Lay something out along the squares of the globe: `draw` gets how many squares there are between two intersections,
   * and its points, in squares from the first, come back in that one's chart.
   */
  alongSquares(from: Chart, to: Chart, draw: (di: number, dj: number) => readonly (readonly [number, number])[]): [number, number][] {
    const across = squaresAcross(this.radius), { face, i, j } = nearestCorner(this.basis(from.x, from.y).n, across), [u, v] = squaresTo(face, this.basis(to.x, to.y).n, across);
    return draw(Math.round(u) - i, Math.round(v) - j).map(([di, dj]) => this.intoChart(from, pointAt(face, i + di, j + dj, across)));
  }
  /** The lines between the globe's squares that are on the screen. */
  globeLines(): { x: number; y: number; visible: boolean }[][] {
    const k = this.radius * this.zoom, half = Math.hypot(this.width, this.height) / 2 / k;
    return gridLines(this.n, half < 1 ? Math.asin(half) : Math.PI / 2, squaresAcross(this.radius), Math.sqrt(2 / k))
      .map((line) => line.map((p) => ({ x: this.width / 2 + k * dot(p, this.e), y: this.height / 2 + k * dot(p, this.s), visible: dot(p, this.n) > -1e-6 })));
  }

  // ---------------------------------------------------------------- maps
  /** Chart → screen as one affine map, and how far from the anchor (in units) it stays within half a pixel. */
  matrix(chart: Chart): { m: Mat; reach: number } | undefined {
    if (this.geometry === 'plane') {
      const c = Math.cos(this.turn) * this.zoom, s = Math.sin(this.turn) * this.zoom, dx = chart.x - this.cx, dy = chart.y - this.cy;
      return { m: [c, s, -s, c, this.width / 2 + c * dx - s * dy, this.height / 2 + s * dx + c * dy], reach: Infinity };
    }
    if (this.geometry === 'space') return undefined;
    const { n, e, s } = this.basis(chart.x, chart.y), k = this.zoom;
    if (dot(n, this.n) <= 0) return undefined;
    return { m: [k * dot(e, this.e), k * dot(e, this.s), k * dot(s, this.e), k * dot(s, this.s), this.width / 2 + k * this.radius * dot(n, this.e), this.height / 2 + k * this.radius * dot(n, this.s)], reach: Math.sqrt(this.radius / k) };
  }
  /** One chart point on the screen. Points that cannot be seen are moved to the edge of what can. */
  project(chart: Chart, u: number, v: number): Projected {
    if (this.geometry === 'plane') { const [x, y] = applyMat(this.matrix(chart)!.m, u, v); return { x, y, visible: true, scale: this.zoom }; }
    if (this.geometry === 'sphere') {
      const { n, e, s } = this.basis(chart.x, chart.y), r = Math.hypot(u, v), a = r / this.radius, k = this.radius * this.zoom;
      const p = r ? mix(n, Math.cos(a), e, Math.sin(a) * u / r, s, Math.sin(a) * v / r) : n;
      let x = dot(p, this.e), y = dot(p, this.s);
      const visible = dot(p, this.n) > 0;
      if (!visible) { const l = Math.hypot(x, y) || 1; x /= l; y /= l; }
      return { x: this.width / 2 + k * x, y: this.height / 2 + k * y, visible, scale: this.zoom };
    }
    const upright = chart.stand !== undefined;
    return this.look(chart.x + u, upright ? chart.y : chart.y + v, upright ? chart.stand! - v : 0);
  }
  /** Space: a world point (x, y on the ground, z up) seen by the camera. */
  look(x: number, y: number, z: number): Projected {
    const dx = x - this.cx, dy = y - this.cy, dz = z - this.high, c = Math.cos(this.turn), s = Math.sin(this.turn), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const right = dx * c - dy * s, ahead = -dx * s - dy * c, depth = ahead * cp + dz * sp, up = dz * cp - ahead * sp, f = this.height * 0.9, d = Math.max(NEAR, depth);
    return { x: this.width / 2 + f * right / d, y: this.height / 2 - f * up / d, visible: depth > NEAR, scale: f / d };
  }
  /** Space: the screen height of the horizon. */
  get horizon() { return this.height / 2 + this.height * 0.9 * Math.tan(this.pitch); }

  /** The world point under a screen point; undefined beside the globe or above the horizon. */
  locate(sx: number, sy: number): [number, number] | undefined {
    if (this.geometry === 'plane') { const [x, y] = this.untwist(sx - this.width / 2, sy - this.height / 2); return [this.cx + x / this.zoom, this.cy + y / this.zoom]; }
    if (this.geometry === 'sphere') { const p = this.facing(sx, sy); return p && this.fromVector(p); }
    const f = this.height * 0.9, right = (sx - this.width / 2) / f, up = (this.height / 2 - sy) / f, c = Math.cos(this.turn), s = Math.sin(this.turn), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const ahead = cp - up * sp, rise = sp + up * cp;
    if (rise > -1e-3) return undefined;
    const t = this.high / -rise;
    return [this.cx + (right * c - ahead * s) * t, this.cy + (-right * s - ahead * c) * t];
  }
  /** A point of one chart in the world's coordinates, on the screen or not. */
  fromChart(chart: Chart, u: number, v: number): [number, number] {
    const r = Math.hypot(u, v);
    if (this.geometry !== 'sphere' || !r) return [chart.x + u, chart.y + v];
    const { n, e, s } = this.basis(chart.x, chart.y), a = r / this.radius;
    return this.fromVector(mix(n, Math.cos(a), e, Math.sin(a) * u / r, s, Math.sin(a) * v / r));
  }
  /** A world point in a chart's coordinates, on the screen or not. */
  worldToChart(chart: Chart, x: number, y: number): [number, number] {
    return this.geometry === 'sphere' ? this.intoChart(chart, this.basis(x, y).n) : [x - chart.x, y - chart.y];
  }
  /** A screen point in a chart's coordinates. */
  toChart(chart: Chart, sx: number, sy: number): [number, number] | undefined {
    if (this.geometry === 'plane') return applyMat(invertMat(this.matrix(chart)!.m), sx, sy);
    if (this.geometry === 'space') { const at = this.locate(sx, sy); return at && [at[0] - chart.x, at[1] - chart.y]; }
    const p = this.facing(sx, sy);
    return p && this.intoChart(chart, p);
  }
  /** A point of the globe in a chart's coordinates. */
  private intoChart(chart: Chart, p: Vec): [number, number] {
    const { n, e, s } = this.basis(chart.x, chart.y), u = dot(p, e), v = dot(p, s), across = Math.hypot(u, v), r = Math.atan2(across, dot(p, n)) * this.radius;
    return across ? [u / across * r, v / across * r] : [0, 0];
  }
}

/** A pose between two others (t from 0 to 1): the target slides to the middle steadily while the zoom changes. */
export function betweenPoses(from: Pose, to: Pose, t: number): Pose {
  const ease = t * t * (3 - 2 * t), zoom = from.zoom * (to.zoom / from.zoom) ** ease, left = (1 - ease) * from.zoom / zoom;
  const spin = Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle)), blend = (a?: number, b?: number) => a === undefined || b === undefined ? b ?? a : a + (b - a) * ease;
  return { x: to.x + (from.x - to.x) * left, y: to.y + (from.y - to.y) * left, zoom, angle: from.angle + spin * ease, height: blend(from.height, to.height), pitch: blend(from.pitch, to.pitch) };
}
