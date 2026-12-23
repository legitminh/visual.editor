import type { RGBAImage } from '../raster/surface';
import { simplify } from '../vector/trace';
import { radiusAt, strokeOutline, type Outline, type VectorStroke } from '../vector/vector';
import { INK } from '../vector/shapes';
import { chartOf, type Frame, type WorldEditor } from './editor';
import { ROOT, type ObjectRecord, type StrokeRecord } from './model';
import { tipLevels, tipSteps, type StrokeTip, type TipRun } from './tip';
import { applyMat, IDENTITY, matScale, mulMat, placementMat, scaleMat, type Mat, type WorldView } from './view';

type Canvas2D = CanvasRenderingContext2D;
interface Cached { path: Path2D; /** Same width all along: drawn as one line. */ even: boolean; reach: number; used: number; /** A stroke with a tip: its outlines, cut into `steps`. */ tip?: { steps: number; levels: TipPath[] } }
interface TipPath { coverage: number; path: Path2D }
/** Someone else in the world: where they look, in world units. */
export interface WorldPeer { id: string; name: string; x: number; y: number; color: string }
export interface WorldRenderOptions {
  devicePixelRatio: number;
  /** Behind the world where it has no background of its own, and beside a globe. */
  page: string;
  ink: string;
  grid: boolean;
  /** Show a dashed square around every object, not just the hovered one. */
  outlines: boolean;
  hover?: string;
  /** A child of the open object to mark with a solid outline. */
  selected?: string;
  peers: WorldPeer[];
}
/** Paths kept for strokes that have not been drawn lately. */
const KEEP_PATHS = 3000;

/**
 * Draws a world on a canvas. Only what is on the screen is looked up and drawn, details under half a pixel are
 * skipped, and the finished scene is kept, so drawing a stroke or moving the pointer costs one image copy.
 */
export class WorldRenderer {
  readonly options: WorldRenderOptions;
  private context: Canvas2D;
  private scene = document.createElement('canvas');
  private sceneKey = '';
  private groups: HTMLCanvasElement[] = [];
  private paths = new Map<StrokeRecord, Cached>();
  private frame = 0;
  private tick = 0;
  private off: () => void;
  /** Strokes drawn for the last scene. */
  drawn = 0;

  constructor(readonly canvas: HTMLCanvasElement, readonly editor: WorldEditor, options: Partial<WorldRenderOptions> = {}) {
    this.options = { devicePixelRatio: globalThis.devicePixelRatio || 1, page: '#ffffff', ink: '#202733', grid: true, outlines: false, peers: [], ...options };
    this.context = canvas.getContext('2d', { alpha: false })!;
    this.off = editor.on(() => this.request());
  }
  destroy() { cancelAnimationFrame(this.frame); this.off(); this.paths.clear(); }
  get view(): WorldView { return this.editor.view; }
  setOptions(patch: Partial<WorldRenderOptions>) { Object.assign(this.options, patch); this.request(); }
  resize(width: number, height: number, devicePixelRatio = globalThis.devicePixelRatio || 1) {
    this.options.devicePixelRatio = devicePixelRatio;
    this.canvas.width = Math.max(1, Math.round(width * devicePixelRatio)); this.canvas.height = Math.max(1, Math.round(height * devicePixelRatio));
    this.view.resize(width, height); this.render();
  }
  request() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); }); }

  render() {
    const { canvas, context, editor, view, options } = this, dpr = options.devicePixelRatio;
    view.setGeometry(editor.store.root.geometry ?? 'plane', editor.store.root.radius);
    const key = [view.version, editor.store.version, editor.active, canvas.width, canvas.height, dpr, options.page, options.ink, options.grid].join('|');
    if (key !== this.sceneKey) {
      this.sceneKey = key; this.tick++; this.drawn = 0;
      const scene = this.fit(this.scene).getContext('2d', { alpha: false })!;
      this.backdrop(scene, dpr);
      if (editor.active === ROOT) this.contents(scene, ROOT, undefined, dpr, 0);
      else {
        // Around the open object, the rest of the world is faint.
        const rest = this.group(0);
        this.contents(rest, ROOT, undefined, dpr, 1, editor.active);
        this.stamp(scene, rest.canvas, 0.25);
        this.contents(scene, editor.active, editor.frameOf(editor.active), dpr, 0);
      }
      if (this.paths.size > KEEP_PATHS) for (const [stroke, cached] of this.paths) if (cached.used < this.tick - 1) this.paths.delete(stroke);
    }
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1;
    context.drawImage(this.scene, 0, 0);
    if (editor.live) { this.stroke(context, editor.live, this.place(editor.live, editor.frameOf(editor.active)), dpr, 1, false); context.globalAlpha = 1; }
    this.marks(context, dpr);
  }

  /** The open object's content alone, on a clear background, one pixel per screen pixel: what the paint bucket reads. */
  content(): RGBAImage {
    const canvas = document.createElement('canvas'); canvas.width = Math.ceil(this.view.width); canvas.height = Math.ceil(this.view.height);
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    this.contents(context, this.editor.active, this.editor.frameOf(this.editor.active), 1, 0);
    const { width, height, data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { width, height, data };
  }
  /** The color on the screen at a point, without the marks drawn over the world. */
  sample(sx: number, sy: number) {
    const dpr = this.options.devicePixelRatio, pixel = this.scene.getContext('2d')!.getImageData(Math.floor(sx * dpr), Math.floor(sy * dpr), 1, 1).data;
    return `#${[pixel[0], pixel[1], pixel[2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  }

  // ---------------------------------------------------------------- canvases
  private fit(canvas: HTMLCanvasElement, like = this.canvas) { if (canvas.width !== like.width || canvas.height !== like.height) { canvas.width = like.width; canvas.height = like.height; } return canvas; }
  private group(depth: number, like = this.canvas) {
    const canvas = this.groups[depth] = this.fit(this.groups[depth] ?? document.createElement('canvas'), like), context = canvas.getContext('2d')!;
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.clearRect(0, 0, canvas.width, canvas.height);
    return context;
  }
  private stamp(target: Canvas2D, source: HTMLCanvasElement, alpha: number) { target.setTransform(1, 0, 0, 1, 0, 0); target.globalAlpha = alpha; target.drawImage(source, 0, 0); target.globalAlpha = 1; }

  // ---------------------------------------------------------------- the world
  private place(item: { x: number; y: number }, frame: Frame | undefined): Frame {
    return frame ? { chart: frame.chart, m: mulMat(frame.m, [1, 0, 0, 1, item.x, item.y]) } : { chart: { x: item.x, y: item.y }, m: IDENTITY };
  }
  private childFrame(object: ObjectRecord, frame: Frame | undefined): Frame {
    return frame ? { chart: frame.chart, m: mulMat(frame.m, placementMat(object)) } : { chart: chartOf(object, this.view.geometry), m: scaleMat(object) };
  }
  /** An object's layers, bottom to top: the strokes of each, then the objects on it. */
  private contents(target: Canvas2D, object: string, frame: Frame | undefined, dpr: number, depth: number, skip?: string) {
    const { store } = this.editor, { view } = this, unit = view.zoom * (frame ? matScale(frame.m) : 1);
    const seen = this.visibleRect(frame), tiny = view.geometry === 'space' ? 0 : 0.5 / unit, scattered = view.geometry === 'space' && !frame;
    const objects = store.shownObjects(object), on = new Map<string | undefined, ObjectRecord[]>();
    for (const child of objects) { const layer = store.layerFor(child)?.id, list = on.get(layer); if (list) list.push(child); else on.set(layer, [child]); }
    for (const layer of store.layersOf(object)) {
      if (!layer.visible || layer.opacity <= 0) continue;
      const strokes = seen ? store.strokesIn(layer.id, seen, tiny) : store.strokesOf(layer.id), children = scattered ? undefined : on.get(layer.id);
      if (!strokes.length && !children) continue;
      const context = layer.opacity < 1 ? this.group(depth + 1, target.canvas) : target;
      for (const stroke of strokes) this.stroke(context, stroke, this.place(stroke, frame), dpr, 1, true);
      if (children) this.children(context, children, frame, dpr, context === target ? depth : depth + 1, skip);
      if (context !== target) this.stamp(target, context.canvas, layer.opacity);
      context.globalAlpha = 1;
    }
    // Things standing in space cover each other by distance, whatever their layer.
    if (scattered) this.children(target, objects.map((child) => ({ child, scale: view.look(child.x, child.y, 0).scale })).sort((a, b) => a.scale - b.scale).map((item) => item.child), frame, dpr, depth, skip);
    else if (on.has(undefined)) this.children(target, on.get(undefined)!, frame, dpr, depth, skip);
  }
  private children(target: Canvas2D, children: readonly ObjectRecord[], frame: Frame | undefined, dpr: number, depth: number, skip?: string) {
    for (const child of children) {
      if (child.id === skip) continue;
      const inside = this.childFrame(child, frame), box = this.boxOnScreen(child.id, inside);
      if (!box || box.size < 0.5) continue;
      if (this.view.geometry === 'space' && !frame) this.block(target, inside, dpr);
      this.contents(target, child.id, inside, dpr, depth, skip);
    }
  }
  /** The part of an object that is on the screen, in its own coordinates; undefined when it has to be tested piece by piece. */
  private visibleRect(frame: Frame | undefined) {
    const { view } = this;
    if (view.geometry !== 'plane') return undefined;
    const { m } = view.matrix(frame?.chart ?? { x: 0, y: 0 })!, full = frame ? mulMat(m, frame.m) : m, det = full[0] * full[3] - full[1] * full[2];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [sx, sy] of [[0, 0], [view.width, 0], [view.width, view.height], [0, view.height]]) {
      const dx = sx - full[4], dy = sy - full[5], x = (full[3] * dx - full[2] * dy) / det, y = (full[0] * dy - full[1] * dx) / det;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  /** An object's corners on the screen and their size; undefined when nothing of it can be seen. */
  private boxOnScreen(object: string, frame: Frame, unit = false) {
    const { view } = this, box = unit ? { x: -0.5, y: -0.5, width: 1, height: 1 } : this.editor.store.bounds(object);
    const corners = [[box.x, box.y], [box.x + box.width, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]].map(([x, y]) => view.project(frame.chart, ...applyMat(frame.m, x, y)));
    if (!corners.some((corner) => corner.visible)) return undefined;
    const xs = corners.map((corner) => corner.x), ys = corners.map((corner) => corner.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    // A large thing on a globe bulges past its corners.
    const slack = view.geometry === 'sphere' ? Math.max(x1 - x0, y1 - y0) : 0;
    if (x1 + slack < 0 || y1 + slack < 0 || x0 - slack > view.width || y0 - slack > view.height) return undefined;
    return { corners, size: Math.max(x1 - x0, y1 - y0) };
  }

  // ---------------------------------------------------------------- strokes
  private color(color: string) { return color === INK ? this.options.ink : color; }
  private cache(stroke: StrokeRecord): Cached {
    let cached = this.paths.get(stroke);
    if (cached) { cached.used = this.tick; return cached; }
    cached = { ...buildPath(stroke), used: this.tick };
    this.paths.set(stroke, cached);
    return cached;
  }
  private stroke(context: Canvas2D, stroke: StrokeRecord, frame: Frame, dpr: number, alpha: number, keep: boolean) {
    const { view } = this, cached = keep ? this.cache(stroke) : { ...buildPath(stroke), used: 0 }, scale = matScale(frame.m);
    const place = view.matrix(frame.chart), far = Math.hypot(frame.m[4], frame.m[5]) + cached.reach * scale;
    // Pixels across on the screen, which decides how finely a soft tip is drawn.
    const wide = stroke.size * scale * view.zoom * dpr;
    context.globalAlpha = alpha * stroke.opacity; context.fillStyle = context.strokeStyle = this.color(stroke.color);
    if (place && far <= place.reach) {
      const m = mulMat(place.m, frame.m);
      if (view.geometry === 'sphere' && (m[4] + far * view.zoom < 0 || m[5] + far * view.zoom < 0 || m[4] - far * view.zoom > view.width || m[5] - far * view.zoom > view.height)) return;
      this.drawn++;
      context.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr);
      if (stroke.fill) context.fill(cached.path, 'evenodd');
      else if (stroke.tip) {
        const steps = tipSteps(stroke.tip, wide);
        if (!cached.tip || cached.tip.steps < steps || cached.tip.steps > steps * 2) {
          // A stroke being drawn still has every sample; it looks the same with the ones it will keep.
          const points = keep ? stroke.points : simplify(stroke.points, 0.25 / (scale * view.zoom), 3, [stroke.size]), run: number[] = [];
          for (let i = 0; i < points.length; i += 3) run.push(points[i], points[i + 1], radiusAt(stroke, points[i + 2]), points[i + 2]);
          cached.tip = { steps, levels: tipPaths(stroke.tip, stroke.pressureGamma, [run], steps) };
        }
        fillTip(context, cached.tip.levels);
      } else if (cached.even) { context.lineCap = context.lineJoin = 'round'; context.lineWidth = stroke.size; context.stroke(cached.path); }
      else context.fill(cached.path, 'nonzero');
      return;
    }
    this.bent(context, stroke, frame, scale, dpr);
  }
  /** Draw a stroke point by point where no single affine map fits: large on a globe, or anywhere in space. */
  private bent(context: Canvas2D, stroke: StrokeRecord, frame: Frame, scale: number, dpr: number) {
    const { view } = this, { points } = stroke, count = points.length / 3, starts = new Set(stroke.breaks), round = view.geometry === 'sphere', longest = round ? view.radius / 24 : Infinity;
    const runs: number[][] = [];
    let run: number[] = [], wide = 0, any = false, first = 0;
    const flush = () => { if (run.length) runs.push(run); run = []; };
    const add = (x: number, y: number, p: number) => {
      const at = view.project(frame.chart, ...applyMat(frame.m, x, y)), r = stroke.fill ? 0 : Math.max(0.25, radiusAt(stroke, p) * scale * at.scale);
      if (at.visible) any = true; else if (!stroke.fill) { flush(); return; }
      wide = Math.max(wide, r); run.push(at.x, at.y, r); if (stroke.tip) run.push(p);
    };
    const span = (a: number, b: number) => {
      const ax = points[a * 3], ay = points[a * 3 + 1], ap = points[a * 3 + 2], dx = points[b * 3] - ax, dy = points[b * 3 + 1] - ay, dp = points[b * 3 + 2] - ap;
      const parts = Math.min(64, round ? Math.ceil(Math.hypot(dx, dy) * scale / longest) : 8);
      for (let i = 1; i <= parts; i++) add(ax + dx * i / parts, ay + dy * i / parts, ap + dp * i / parts);
    };
    for (let i = 0; i <= count; i++) {
      if (i === count || starts.has(i)) { if (stroke.fill && i > first) span(i - 1, first); flush(); first = i; if (i === count) break; }
      if (i === first) add(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]); else span(i - 1, i);
    }
    if (!any || !runs.length) return;
    this.drawn++;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (stroke.tip) { fillTip(context, tipPaths(stroke.tip, stroke.pressureGamma, runs, tipSteps(stroke.tip, wide * 2 * dpr))); return; }
    const path = new Path2D();
    for (const item of runs) {
      if (!stroke.fill) { outlineInto(path, { id: '', points: item.map((value, index) => index % 3 === 2 ? value / wide : value), color: '', size: wide * 2, minSize: 0, sizePressure: true, opacity: 1, pressureGamma: 1, fine: true }); continue; }
      path.moveTo(item[0], item[1]); for (let i = 3; i < item.length; i += 3) path.lineTo(item[i], item[i + 1]);
      path.closePath();
    }
    context.fill(path, stroke.fill ? 'evenodd' : 'nonzero');
  }

  // ---------------------------------------------------------------- around the world
  private backdrop(context: Canvas2D, dpr: number) {
    const { view, options } = this, { root } = this.editor.store, ground = root.background ?? options.page;
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.globalAlpha = 1;
    context.fillStyle = view.geometry === 'plane' ? ground : options.page; context.fillRect(0, 0, view.width, view.height);
    context.strokeStyle = context.fillStyle = options.ink; context.lineWidth = 1;
    if (view.geometry === 'sphere') {
      const r = view.radius * view.zoom;
      context.beginPath(); context.arc(view.width / 2, view.height / 2, r, 0, Math.PI * 2);
      context.fillStyle = ground; context.fill(); context.globalAlpha = 0.5; context.stroke();
    } else if (view.geometry === 'space') {
      const top = Math.max(0, Math.min(view.height, view.horizon));
      context.fillStyle = ground; context.fillRect(0, top, view.width, view.height - top);
      context.globalAlpha = 0.06; context.fillStyle = options.ink; context.fillRect(0, 0, view.width, top);
      context.globalAlpha = 0.4; context.beginPath(); context.moveTo(0, top); context.lineTo(view.width, top); context.stroke();
    }
    if (options.grid) this.grid(context);
    context.globalAlpha = 1;
  }
  private grid(context: Canvas2D) {
    const { view } = this, line = (points: { x: number; y: number; visible: boolean }[]) => { let on = false; for (const p of points) { if (!p.visible) { on = false; continue; } if (on) context.lineTo(p.x, p.y); else context.moveTo(p.x, p.y); on = true; } };
    // The lines stay where they are at any zoom; from far away, where they would run together, they fade out.
    const apart = this.editor.gridGap * this.editor.pixelsPerUnit(), shown = view.geometry === 'space' ? 2 - (view.pose.height ?? 2) / 30 : (apart - 3) / 9;
    if (shown <= 0) return;
    context.beginPath(); context.globalAlpha = 0.08 * Math.min(1, shown);
    // The grid belongs to the open object and starts at its center.
    const { editor } = this, frame = view.geometry === 'space' ? undefined : editor.frameOf(editor.active), gap = editor.gridGap;
    const each = (from: number, to: number, draw: (at: number) => void) => { for (let i = Math.ceil(from / gap); i <= Math.floor(to / gap); i++) draw(i * gap); };
    if (view.geometry === 'plane') {
      const rect = this.visibleRect(frame)!, { m: base } = view.matrix(frame?.chart ?? { x: 0, y: 0 })!, m = frame ? mulMat(base, frame.m) : base;
      if (Math.max(Math.abs(rect.x), Math.abs(rect.y)) / gap > 1e13) return;
      const at = (px: number, py: number) => applyMat(m, px, py);
      each(rect.x, rect.x + rect.width, (x) => { context.moveTo(...at(x, rect.y)); context.lineTo(...at(x, rect.y + rect.height)); });
      each(rect.y, rect.y + rect.height, (y) => { context.moveTo(...at(rect.x, y)); context.lineTo(...at(rect.x + rect.width, y)); });
    } else if (view.geometry === 'sphere') {
      // Only the part of the globe that is on the screen, `reach` radians around the middle.
      const { radius } = view, half = Math.hypot(view.width, view.height) / 2 / (radius * view.zoom), reach = half < 1 ? Math.asin(half) : Math.PI / 2;
      const middle = editor.toLocal(editor.active, view.width / 2, view.height / 2);
      if (!middle) return;
      const [x, y] = middle, point = (u: number, v: number) => frame ? view.project(frame.chart, ...applyMat(frame.m, u, v)) : view.project({ x: u, y: v }, 0, 0);
      const across = (from: number, to: number, at: (t: number) => { x: number; y: number; visible: boolean }) => line(Array.from({ length: 49 }, (_, i) => at(from + (to - from) * i / 48)));
      if (frame) {
        const r = reach * radius / matScale(frame.m) * 1.3;
        each(x - r, x + r, (u) => across(y - r, y + r, (v) => point(u, v))); each(y - r, y + r, (v) => across(x - r, x + r, (u) => point(u, v)));
      } else {
        const pole = Math.PI / 2 * radius * 0.98, top = Math.max(-pole, y - reach * radius), bottom = Math.min(pole, y + reach * radius), narrow = Math.cos(y / radius), turn = Math.PI * 2 * radius;
        const wide = (narrow > Math.sin(reach) ? Math.asin(Math.sin(reach) / narrow) : Math.PI) * radius;
        // Around the back of the globe, x jumps from one end to the other.
        for (const shift of [-turn, 0, turn]) each(Math.max(-turn / 2, x - wide + shift), Math.min(turn / 2, x + wide + shift), (u) => across(top, bottom, (v) => point(u, v)));
        each(top, bottom, (v) => across(x - wide, x + wide, (u) => point(u, v)));
      }
    } else {
      const { x, y, height = 2 } = view.pose, reach = Math.min(150, Math.max(30, Math.ceil(height * 8))), cx = Math.round(x), cy = Math.round(y);
      const points = (at: (t: number) => [number, number]) => Array.from({ length: 41 }, (_, i) => view.look(...at((i - 20) / 20 * reach), 0));
      for (let i = -reach; i <= reach; i++) { line(points((t) => [cx + i, cy + t])); line(points((t) => [cx + t, cy + i])); }
    }
    context.stroke();
    const origin = view.geometry === 'space' ? view.look(0, 0, 0) : view.project({ x: 0, y: 0 }, 0, 0);
    if (origin.visible) { context.globalAlpha = 0.35; context.beginPath(); context.moveTo(origin.x - 8, origin.y); context.lineTo(origin.x + 8, origin.y); context.moveTo(origin.x, origin.y - 8); context.lineTo(origin.x, origin.y + 8); context.stroke(); }
  }
  /** Space: the box an object's drawing stands on. */
  private block(context: Canvas2D, frame: Frame, dpr: number) {
    const { view } = this, half = matScale(frame.m) / 2, { x, y } = frame.chart;
    const corner = (dx: number, dy: number, z: number) => view.look(x + dx * half, y + dy * half, z * half * 2), corners = [0, 1].flatMap((z) => [corner(-1, -1, z), corner(1, -1, z), corner(1, 1, z), corner(-1, 1, z)]);
    if (!corners.every((point) => point.visible)) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.globalAlpha = 0.3; context.strokeStyle = this.options.ink; context.lineWidth = 1; context.beginPath();
    for (let i = 0; i < 4; i++) for (const [a, b] of [[i, (i + 1) % 4], [i + 4, (i + 1) % 4 + 4], [i, i + 4]]) { context.moveTo(corners[a].x, corners[a].y); context.lineTo(corners[b].x, corners[b].y); }
    context.stroke(); context.globalAlpha = 1;
  }
  /** Object outlines and other people, over the scene. */
  private marks(context: Canvas2D, dpr: number) {
    const { editor, options, view } = this, { store } = editor, open = editor.frameOf(editor.active);
    context.setTransform(dpr, 0, 0, dpr, 0, 0); context.lineWidth = 1.5; context.strokeStyle = options.ink; context.setLineDash([6, 5]);
    const outline = (id: string, frame: Frame, alpha: number, unit = false) => {
      const box = this.boxOnScreen(id, frame, unit);
      if (!box || !box.corners.every((corner) => corner.visible) || box.size < 3) return;
      context.globalAlpha = alpha; context.beginPath(); box.corners.forEach((corner, i) => i ? context.lineTo(corner.x, corner.y) : context.moveTo(corner.x, corner.y)); context.closePath(); context.stroke();
    };
    if (open) outline(editor.active, open, 0.6, true);
    // An object's center, marked like the world's origin.
    const center = (frame: Frame, alpha: number) => {
      const at = view.project(frame.chart, frame.m[4], frame.m[5]);
      if (!at.visible) return;
      context.setLineDash([]); context.globalAlpha = alpha; context.beginPath(); context.moveTo(at.x - 8, at.y); context.lineTo(at.x + 8, at.y); context.moveTo(at.x, at.y - 8); context.lineTo(at.x, at.y + 8); context.stroke(); context.setLineDash([6, 5]);
    };
    if (open) center(open, 0.6);
    const shown = new Set(store.shownObjects(editor.active).map((child) => child.id));
    for (const child of store.objectsOf(editor.active)) if (!shown.has(child.id) && child.id !== options.selected) continue; else if (child.id === options.hover || child.id === options.selected || options.outlines) {
      const frame = this.childFrame(child, open), selected = child.id === options.selected, alpha = selected ? 1 : child.id === options.hover ? 0.9 : 0.35;
      if (selected) { context.setLineDash([]); context.lineWidth = 2.5; }
      outline(child.id, frame, alpha); context.lineWidth = 1.5; center(frame, alpha);
    }
    context.setLineDash([]);
    context.font = '600 13px system-ui, sans-serif'; context.textBaseline = 'middle';
    for (const peer of options.peers) {
      const at = view.geometry === 'space' ? view.look(peer.x, peer.y, 0) : view.project({ x: peer.x, y: peer.y }, 0, 0);
      if (!at.visible || at.x < -100 || at.y < -20 || at.x > view.width + 20 || at.y > view.height + 20) continue;
      context.globalAlpha = 1; context.fillStyle = peer.color; context.beginPath(); context.arc(at.x, at.y, 6, 0, Math.PI * 2); context.fill();
      context.lineWidth = 3; context.strokeStyle = options.page; context.strokeText(peer.name, at.x + 11, at.y); context.fillText(peer.name, at.x + 11, at.y);
    }
    context.globalAlpha = 1;
  }
}

const outlineInto = (path: Path2D, stroke: VectorStroke) => traceInto(path, strokeOutline(stroke));
function tipPaths(tip: StrokeTip, gamma: number, runs: readonly TipRun[], steps: number): TipPath[] {
  return tipLevels(tip, gamma, runs, steps).map(({ coverage, outlines }) => { const path = new Path2D(); for (const outline of outlines) traceInto(path, outline, tip); return { coverage, path }; });
}
/**
 * Each outline lies inside the one before, and adds what is missing to its own coverage. A canvas has 256 shades, so
 * every addition is a whole number of them, what rounding leaves over goes to the next one, and small additions wait
 * for the next: the canvas rounds a little each time, which would darken a faint stroke drawn in many steps.
 */
const LEAST = 6 / 255;
function fillTip(context: Canvas2D, levels: readonly TipPath[]) {
  const opacity = context.globalAlpha;
  let under = 0;
  for (const [index, { coverage, path }] of levels.entries()) {
    const add = Math.round((1 - (1 - Math.min(1, coverage * opacity)) / (1 - under)) * 255) / 255;
    if (add <= 0 || (add < LEAST && index < levels.length - 1)) continue;
    context.globalAlpha = add; context.fill(path, 'nonzero');
    if (add >= 1) break;
    under = 1 - (1 - under) * (1 - add);
  }
}
function traceInto(path: Path2D, { circles, quads }: Outline, tip?: StrokeTip) {
  if (tip && tip.ratio < 1) {
    const turn = tip.angle * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
    for (const [x, y, r] of circles) { path.moveTo(x + r * cos, y + r * sin); path.ellipse(x, y, r, r * tip.ratio, turn, 0, Math.PI * 2); }
  } else for (const [x, y, r] of circles) { path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); }
  for (const q of quads) { path.moveTo(q[0], q[1]); path.lineTo(q[2], q[3]); path.lineTo(q[4], q[5]); path.lineTo(q[6], q[7]); path.closePath(); }
}
function buildPath(stroke: StrokeRecord): Omit<Cached, 'used'> {
  const path = new Path2D(), { points } = stroke, starts = new Set(stroke.breaks);
  let reach = 0, even = points.length > 3;
  for (let i = 0; i < points.length; i += 3) { reach = Math.max(reach, Math.hypot(points[i], points[i + 1])); if (stroke.sizePressure && points[i + 2] !== points[2]) even = false; }
  // A varying or partly pressed line is drawn as its outline.
  if (stroke.sizePressure && points[2] !== 1) even = false;
  if (stroke.tip) return { path, even: false, reach: reach + stroke.size / 2 };
  if (stroke.fill || even) {
    for (let i = 0; i < points.length; i += 3) { if (!i || starts.has(i / 3)) { if (i && stroke.fill) path.closePath(); path.moveTo(points[i], points[i + 1]); } else path.lineTo(points[i], points[i + 1]); }
    if (stroke.fill) path.closePath();
  } else outlineInto(path, stroke);
  return { path, even, reach: reach + stroke.size / 2 };
}
