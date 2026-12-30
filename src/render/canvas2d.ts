import { isFolder, type Layer, type LayerNode, type TransformTarget, type VisualEditor } from '../editor';
import { warpImage } from '../transform/homography';
import { effectMargin, expandRect } from '../raster/effects';
import { compositeOperation } from './blend';
import type { ViewTransform } from '../input/view';
import { TILE, tileKey, tileX, tileY, unionRect, type Rect, type RGBAImage, type TiledSurface } from '../raster/surface';
import { fillRings, strokeOutline, type VectorLayerData, type VectorStroke } from '../vector/vector';

type Canvas2D = CanvasRenderingContext2D;
/** Document → target pixels: `target = doc * scale + (x, y)`. */
interface Placement { scale: number; x: number; y: number }
/** A rectangle of whole target pixels. */
type Box = Rect;

export interface RendererOptions {
  /** Shown where the document is transparent. */
  checker: [string, string];
  /** Outline around the document bounds. */
  border: string;
  devicePixelRatio: number;
  /** A page: no checkerboard or border, so the host's own background shows through. */
  page: boolean;
  /** A page's own color, filled under its content (the area beside a zoomed-out page keeps the host's). */
  pageColor?: string;
  /** Optional live subset of the document tree, used by hosts for layer-isolation previews. */
  nodes?: () => LayerNode[];
}

// ------------------------------------------------------------------ layer backings
/** Raster layers are uploaded as 512px chunks (4×4 tiles): memory follows the content, and growing never re-uploads. */
const CHUNK = 512, PER_CHUNK = CHUNK / TILE;
interface Chunk { canvas: HTMLCanvasElement; context: Canvas2D }

/** A raster layer's pixels on the GPU, shared by every renderer of the layer. Only changed tiles are uploaded. */
class Backing {
  readonly chunks = new Map<number, Chunk>();
  private dirty = new Set<number>();
  private off: () => void;
  constructor(readonly surface: TiledSurface) {
    for (const key of surface.tiles.keys()) this.dirty.add(key);
    this.off = surface.onChange((keys) => { for (const key of keys) this.dirty.add(key); });
  }
  sync() {
    if (!this.dirty.size) return;
    for (const key of this.dirty) {
      const tx = tileX(key), ty = tileY(key), cx = Math.floor(tx / PER_CHUNK), cy = Math.floor(ty / PER_CHUNK), tile = this.surface.tiles.get(key);
      let chunk = this.chunks.get(tileKey(cx, cy));
      if (!chunk) {
        if (!tile) continue;
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = CHUNK;
        chunk = { canvas, context: canvas.getContext('2d')! };
        this.chunks.set(tileKey(cx, cy), chunk);
      }
      const x = (tx - cx * PER_CHUNK) * TILE, y = (ty - cy * PER_CHUNK) * TILE;
      if (tile) chunk.context.putImageData(new ImageData(tile as Uint8ClampedArray<ArrayBuffer>, TILE, TILE), x, y);
      else chunk.context.clearRect(x, y, TILE, TILE);
    }
    this.dirty.clear();
  }
  release() { this.off(); for (const chunk of this.chunks.values()) chunk.canvas.width = chunk.canvas.height = 0; this.chunks.clear(); }
}
const backings = new WeakMap<TiledSurface, Backing>();
function backingOf(surface: TiledSurface) {
  let backing = backings.get(surface);
  if (!backing) { backing = new Backing(surface); backings.set(surface, backing); }
  return backing;
}
/** Renderers alive per editor: the last one to go frees the layers' GPU memory (iPad Safari caps canvas memory). */
const live = new WeakMap<VisualEditor, number>();
function releaseBackings(editor: VisualEditor) {
  if (live.get(editor)) return;
  for (const layer of editor.layers) {
    if (!layer.raster) continue;
    backings.get(layer.raster)?.release(); backings.delete(layer.raster);
  }
}

// ------------------------------------------------------------------ painting
/**
 * Draws layer trees into a target. Folders that need it composite on their own canvases, sized to the area
 * being drawn; raster layers draw only their chunks inside that area, on whole target pixels so neighbouring
 * chunks meet without seams.
 */
class Painter {
  private paths = new WeakMap<VectorStroke, { points: number[]; length: number; path: Path2D }>();
  private groups: Chunk[] = [];
  private sources = new WeakMap<object, HTMLCanvasElement>();
  private warped = new WeakMap<object, { version: number; canvas: HTMLCanvasElement; rect: Rect }>();
  constructor(readonly editor: VisualEditor) {}

  release() { for (const group of this.groups) group.canvas.width = group.canvas.height = 0; this.groups = []; }

  /** Set `target` to document space for `place`. */
  private place(target: Canvas2D, place: Placement, smooth: boolean) {
    target.setTransform(place.scale, 0, 0, place.scale, place.x, place.y);
    target.imageSmoothingEnabled = smooth;
  }
  /** Draw nodes inside `clip` of `target`, composited on their own first (isolated from what `target` already shows). */
  isolated(target: Canvas2D, nodes: LayerNode[], place: Placement, clip: Box, smooth: boolean) {
    const group = this.group(0, clip);
    this.nodes(group.context, nodes, offset(place, clip), { x: 0, y: 0, width: clip.width, height: clip.height }, 1, smooth);
    this.composite(target, group, clip, 1, 'source-over');
  }

  /** Draw nodes bottom to top onto `target`, inside `clip` (the area that is being redrawn). */
  nodes(target: Canvas2D, nodes: LayerNode[], place: Placement, clip: Box, depth: number, smooth: boolean) {
    const { editor } = this, session = editor.transform;
    this.place(target, place, smooth);
    for (const node of nodes) {
      if (!node.entry.visible || (!isFolder(node) && node.missing)) continue;
      const alpha = node.entry.opacity, operation = compositeOperation(node.entry.blend);
      if (editor.effectsOf(node).length) {
        const result = editor.effectImage(node);
        if (!result) continue;
        target.globalAlpha = alpha; target.globalCompositeOperation = operation;
        target.drawImage(this.canvasFor(result.image), result.x, result.y);
      } else if (isFolder(node)) {
        // A folder only needs its own group when something inside blends, or it is translucent or blended itself.
        const grouped = alpha < 1 || operation !== 'source-over' || node.children.some((child) => child.entry.visible && (child.entry.blend ?? 'normal') !== 'normal');
        if (!grouped) { this.nodes(target, node.children, place, clip, depth, smooth); continue; }
        const group = this.group(depth, clip);
        this.nodes(group.context, node.children, offset(place, clip), { x: 0, y: 0, width: clip.width, height: clip.height }, depth + 1, smooth);
        this.composite(target, group, clip, alpha, operation);
        this.place(target, place, smooth);
      } else if (node.raster) {
        target.globalAlpha = alpha; target.globalCompositeOperation = operation;
        this.drawRaster(target, node.raster, place, clip);
        const lifted = session?.targets.find((item) => item.layer === node && item.image);
        if (lifted) this.drawTransformed(target, lifted);
      } else if (node.vector) {
        if (alpha >= 1 && operation === 'source-over') { target.globalAlpha = 1; target.globalCompositeOperation = operation; this.drawVector(target, node, 1); }
        else {
          // Strokes of one layer combine normally; the finished layer is then blended as a whole.
          const group = this.group(depth, clip);
          this.place(group.context, offset(place, clip), smooth);
          this.drawVector(group.context, node, 1);
          this.composite(target, group, clip, alpha, operation);
          this.place(target, place, smooth);
        }
      }
    }
    target.globalAlpha = 1; target.globalCompositeOperation = 'source-over';
  }

  /** A cleared canvas covering `clip` for compositing at `depth`, in its own pixels. Canvases only grow, so a moving clip does not reallocate. */
  private group(depth: number, clip: Box) {
    let group = this.groups[depth];
    if (!group) { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 0; group = this.groups[depth] = { canvas, context: canvas.getContext('2d')! }; }
    const { canvas, context } = group, round = (value: number) => Math.ceil(value / 256) * 256;
    if (canvas.width < clip.width || canvas.height < clip.height) {
      // Resizing resets the context's state.
      canvas.width = Math.max(canvas.width, round(clip.width)); canvas.height = Math.max(canvas.height, round(clip.height));
    }
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.globalCompositeOperation = 'source-over';
    context.clearRect(0, 0, clip.width, clip.height);
    return group;
  }
  private composite(target: Canvas2D, group: Chunk, clip: Box, alpha: number, operation: GlobalCompositeOperation) {
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.globalAlpha = alpha; target.globalCompositeOperation = operation;
    target.drawImage(group.canvas, 0, 0, clip.width, clip.height, clip.x, clip.y, clip.width, clip.height);
  }

  private drawRaster(target: Canvas2D, surface: TiledSurface, place: Placement, clip: Box) {
    const backing = backingOf(surface);
    backing.sync();
    if (!backing.chunks.size) return;
    const { scale, x, y } = place, right = clip.x + clip.width, bottom = clip.y + clip.height;
    target.save();
    target.setTransform(1, 0, 0, 1, 0, 0);
    for (const [key, chunk] of backing.chunks) {
      const left = tileX(key) * CHUNK, top = tileY(key) * CHUNK;
      // Rounded edges: neighbouring chunks share their boundary pixels exactly.
      const x0 = Math.round(left * scale + x), x1 = Math.round((left + CHUNK) * scale + x);
      const y0 = Math.round(top * scale + y), y1 = Math.round((top + CHUNK) * scale + y);
      if (x1 <= clip.x || y1 <= clip.y || x0 >= right || y0 >= bottom || x1 <= x0 || y1 <= y0) continue;
      target.drawImage(chunk.canvas, x0, y0, x1 - x0, y1 - y0);
    }
    target.restore();
  }

  private path(stroke: VectorStroke) {
    const cached = this.paths.get(stroke);
    // Lines and shapes replace their points while dragging; freehand strokes append to them.
    if (cached && cached.points === stroke.points && cached.length === stroke.points.length) return cached.path;
    const path = new Path2D();
    if (stroke.fill) {
      for (const ring of fillRings(stroke)) { ring.forEach(([x, y], i) => i ? path.lineTo(x, y) : path.moveTo(x, y)); path.closePath(); }
      this.paths.set(stroke, { points: stroke.points, length: stroke.points.length, path });
      return path;
    }
    const { circles, quads } = strokeOutline(stroke);
    for (const [x, y, r] of circles) { path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); }
    for (const q of quads) { path.moveTo(q[0], q[1]); path.lineTo(q[2], q[3]); path.lineTo(q[4], q[5]); path.lineTo(q[6], q[7]); path.closePath(); }
    this.paths.set(stroke, { points: stroke.points, length: stroke.points.length, path });
    return path;
  }
  private drawVector(context: Canvas2D, layer: Layer, alpha: number) {
    for (const stroke of layer.vector!.strokes) {
      context.globalAlpha = alpha * stroke.opacity; context.fillStyle = this.editor.resolveColor(stroke.color);
      context.fill(this.path(stroke), stroke.fill ? 'evenodd' : 'nonzero');
    }
  }

  private canvasFor(image: RGBAImage) {
    let canvas = this.sources.get(image);
    if (!canvas) {
      canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      canvas.getContext('2d')!.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), 0, 0);
      this.sources.set(image, canvas);
    }
    return canvas;
  }

  /** Lifted pixels under the session transform: GPU for affine quads, CPU warp for perspective. */
  private drawTransformed(context: Canvas2D, target: TransformTarget) {
    const session = this.editor.transform!, quad = this.editor.transformQuadFor(target.rect)!, image = target.image!, r = target.rect;
    const [q0, q1, q2, q3] = quad;
    const affine = Math.abs(q0[0] + q2[0] - q1[0] - q3[0]) < 0.01 && Math.abs(q0[1] + q2[1] - q1[1] - q3[1]) < 0.01;
    if (affine) {
      const a = (q1[0] - q0[0]) / r.width, b = (q1[1] - q0[1]) / r.width, c = (q3[0] - q0[0]) / r.height, d = (q3[1] - q0[1]) / r.height;
      context.save();
      context.transform(a, b, c, d, q0[0] - a * r.x - c * r.y, q0[1] - b * r.x - d * r.y);
      context.drawImage(this.canvasFor(image), r.x, r.y);
      context.restore();
      return;
    }
    let cached = this.warped.get(target);
    if (!cached || cached.version !== session.version) {
      const result = warpImage(image, r, quad);
      if (!result) return;
      const canvas = cached?.canvas ?? document.createElement('canvas');
      canvas.width = result.image.width; canvas.height = result.image.height;
      canvas.getContext('2d')!.putImageData(new ImageData(result.image.data as Uint8ClampedArray<ArrayBuffer>, result.image.width, result.image.height), 0, 0);
      cached = { version: session.version, canvas, rect: result.rect };
      this.warped.set(target, cached);
    }
    context.drawImage(cached.canvas, cached.rect.x, cached.rect.y);
  }
}

// ------------------------------------------------------------------ renderer
/** The document composite is kept at up to this many pixels (iPad Safari's largest canvas is 16,777,216). */
const MAX_CACHE_PIXELS = 16_000_000;
/** Target pixels a changed area is grown by: smoothing reads the neighbours of each pixel. */
const DIRTY_MARGIN = 2;
interface Composite { canvas: HTMLCanvasElement; context: Canvas2D; rect: Rect; scale: number; valid: boolean }

/**
 * Canvas 2D compositor. Raster layers are GPU chunks updated per changed tile, and only what changed is
 * redrawn: a brush dab recomposites the few pixels under it, not every layer. While the document is shown
 * at its own resolution or less, its composite is kept as one image, so panning and zooming draw a single
 * image whatever the layer count. A frame is drawn at most once per animation frame, and not at all when
 * nothing visible changed (choosing a tool or moving a reference photo draws nothing).
 */
export class CanvasRenderer {
  options: RendererOptions;
  private context: Canvas2D;
  private painter: Painter;
  private frame = 0;
  private checker?: CanvasPattern;
  private unsubscribe: () => void;
  /** What the drawn pixels depend on besides raster tiles, compared by identity between frames. */
  private content: unknown[] = [];
  private shown = '';
  private full = true;
  /** A transform preview was drawn: the frame after it is redrawn whole. */
  private transforming = false;
  /** Document area of raster tiles changed since the last frame. */
  private dirty?: Rect;
  private surfaces = new Map<TiledSurface, { off: () => void; effects: boolean }>();
  private cache?: Composite;
  private cacheDisabled = false;
  private cacheRect: Rect = { x: 0, y: 0, width: 1, height: 1 };
  private vectorBounds = new WeakMap<VectorLayerData, { version: number; rect?: Rect }>();
  /** Extra drawing in document space after layers (selection outlines, cursors). */
  overlay?: (context: Canvas2D, view: ViewTransform) => void;

  constructor(readonly canvas: HTMLCanvasElement, readonly editor: VisualEditor, readonly view: ViewTransform, options: Partial<RendererOptions> = {}) {
    this.options = { checker: ['#ffffff', '#e3e3e3'], border: 'rgba(0,0,0,.35)', devicePixelRatio: globalThis.devicePixelRatio || 1, page: false, ...options };
    this.context = canvas.getContext('2d', { alpha: true })!;
    this.painter = new Painter(editor);
    live.set(editor, (live.get(editor) ?? 0) + 1);
    this.unsubscribe = editor.on(() => this.request());
  }

  destroy() {
    cancelAnimationFrame(this.frame); this.unsubscribe();
    for (const { off } of this.surfaces.values()) off();
    this.surfaces.clear();
    if (this.cache) { this.cache.canvas.width = this.cache.canvas.height = 0; this.cache = undefined; }
    this.painter.release();
    live.set(this.editor, Math.max(0, (live.get(this.editor) ?? 1) - 1));
    releaseBackings(this.editor);
  }

  /** Resize the display canvas to CSS size × device pixel ratio. */
  resize(width: number, height: number, devicePixelRatio = this.options.devicePixelRatio) {
    this.options.devicePixelRatio = devicePixelRatio;
    this.canvas.width = Math.max(1, Math.round(width * devicePixelRatio));
    this.canvas.height = Math.max(1, Math.round(height * devicePixelRatio));
    this.view.resize(width, height);
    this.full = true;
    this.render();
  }

  request() { if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); }); }
  /** Redraw everything on the next frame, after a change the renderer cannot see. */
  invalidate() { this.full = true; if (this.cache) this.cache.valid = false; this.request(); }
  setOptions(patch: Partial<RendererOptions>) { Object.assign(this.options, patch); this.invalidate(); }

  private get nodeList() { return this.options.nodes?.() ?? this.editor.root; }

  /** Everything drawn depends on, except raster tiles (which are followed per tile). */
  private contentKey() {
    const { editor } = this, key: unknown[] = [editor.width, editor.height, editor.doc.config.background, editor.ink, this.options.page, this.options.pageColor];
    const visit = (nodes: LayerNode[]) => {
      key.push(nodes);
      for (const node of nodes) {
        key.push(node, node.entry, node.previewEffects);
        if (isFolder(node)) { key.push(node.children); visit(node.children); }
        else key.push(node.missing, node.raster, node.vector, node.vector?.version, node.vector?.strokes);
      }
    };
    visit(this.nodeList);
    return key;
  }

  /** Follow the raster layers being drawn (their changed tiles are the areas to redraw), and find what the composite must cover. */
  private watch() {
    const seen = new Set<TiledSurface>();
    let rect: Rect = { x: 0, y: 0, width: this.editor.width, height: this.editor.height };
    const visit = (nodes: LayerNode[], margin: number) => {
      for (const node of nodes) {
        if (!node.entry.visible) continue;
        const own = this.editor.effectsOf(node).reduce((sum, effect) => sum + effectMargin(effect), margin);
        if (isFolder(node)) { visit(node.children, own); continue; }
        let bounds: Rect | undefined;
        if (node.raster) {
          const surface = node.raster, effects = own > 0 || this.editor.effectsOf(node).length > 0, watched = this.surfaces.get(surface);
          seen.add(surface);
          if (watched) watched.effects = effects;
          else this.surfaces.set(surface, { effects, off: surface.onChange((keys) => this.changed(surface, keys)) });
          bounds = tilesRect(surface.tiles.keys());
        } else if (node.vector) bounds = this.boundsOf(node.vector);
        if (bounds) rect = unionRect(rect, own ? expandRect(bounds, own) : bounds)!;
      }
    };
    visit(this.nodeList, 0);
    for (const [surface, { off }] of this.surfaces) if (!seen.has(surface)) { off(); this.surfaces.delete(surface); }
    const x = Math.floor(rect.x), y = Math.floor(rect.y);
    this.cacheRect = { x, y, width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y };
  }
  private boundsOf(vector: VectorLayerData) {
    const cached = this.vectorBounds.get(vector);
    if (cached?.version === vector.version) return cached.rect;
    const rect = vector.bounds();
    this.vectorBounds.set(vector, { version: vector.version, rect });
    return rect;
  }
  private changed(surface: TiledSurface, keys: Iterable<number>) {
    const rect = tilesRect(keys);
    // An effect can carry a change anywhere in its layer.
    if (this.surfaces.get(surface)?.effects) { this.full = true; if (this.cache) this.cache.valid = false; }
    // Content beyond the composite (pasted or moved outside the canvas) needs a larger one.
    else if (rect && !contains(this.cacheRect, rect)) { this.full = true; this.content = []; }
    else this.dirty = unionRect(this.dirty, rect);
  }

  render() {
    const { context, canvas, editor, view } = this, dpr = this.options.devicePixelRatio;
    const key = this.contentKey(), changed = key.length !== this.content.length || key.some((item, index) => item !== this.content[index]);
    if (changed) { this.content = key; this.watch(); if (this.cache) this.cache.valid = false; }
    const screen: Placement = { scale: view.zoom * dpr, x: view.panX * dpr, y: view.panY * dpr };
    const shown = `${screen.scale},${screen.x},${screen.y},${canvas.width},${canvas.height}`;
    // Overlays and transform previews are redrawn whole.
    const full = this.full || changed || shown !== this.shown || !!this.overlay || !!editor.transform || this.transforming, dirty = this.dirty;
    this.full = false; this.dirty = undefined; this.shown = shown; this.transforming = !!editor.transform;
    const whole: Box = { x: 0, y: 0, width: canvas.width, height: canvas.height };

    const cache = this.composite(screen);
    if (cache) {
      const updated = this.updateComposite(cache, dirty);
      const clip = full ? whole : updated && dirty ? intersect(boxOf(dirty, screen, DIRTY_MARGIN), whole) : undefined;
      if (!clip) return;
      this.base(clip, screen, full);
      const k = screen.scale / cache.scale;
      context.imageSmoothingEnabled = true;
      context.drawImage(cache.canvas, cache.rect.x * screen.scale + screen.x, cache.rect.y * screen.scale + screen.y, cache.canvas.width * k, cache.canvas.height * k);
      this.finish(full);
      return;
    }

    // Drawn without the composite: it misses these changes.
    if (this.cache && dirty) this.cache.valid = false;
    const clip = full ? whole : dirty && intersect(boxOf(dirty, screen, DIRTY_MARGIN), whole);
    if (!clip) return;
    this.base(clip, screen, full);
    const nodes = this.nodeList, smooth = view.zoom < 2;
    // Blend modes mix with the nodes below them, not with the checkerboard: isolate the root on a transparent group.
    const isolate = !editor.doc.config.background && nodes.some((node) => node.entry.visible && (node.entry.blend ?? 'normal') !== 'normal');
    if (isolate) this.painter.isolated(context, nodes, screen, clip, smooth);
    else this.painter.nodes(context, nodes, screen, clip, 0, smooth);
    this.finish(full);
  }

  /** Clear `clip` and draw what lies under the layers there: the checkerboard, the document background or the page color. Ends with `finish`. */
  private base(clip: Box, screen: Placement, full: boolean) {
    const { context, editor } = this;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.globalCompositeOperation = 'source-over';
    if (!full) { context.beginPath(); context.rect(clip.x, clip.y, clip.width, clip.height); context.clip(); }
    context.clearRect(clip.x, clip.y, clip.width, clip.height);
    const docRect = [screen.x, screen.y, editor.width * screen.scale, editor.height * screen.scale] as const;
    if (this.options.page && this.options.pageColor) { context.fillStyle = this.options.pageColor; context.fillRect(...docRect); }
    if (!this.options.page) {
      // Checkerboard in screen space so it stays crisp at every zoom.
      if (editor.doc.config.background) { context.fillStyle = editor.doc.config.background; }
      else { this.checker ??= this.makeChecker(); context.fillStyle = this.checker ?? this.options.checker[0]; }
      context.fillRect(...docRect);
    }
  }
  private finish(full: boolean) {
    const { context, editor, view } = this, dpr = this.options.devicePixelRatio;
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.globalCompositeOperation = 'source-over';
    if (!this.options.page) {
      const [sx, sy] = view.toScreen(0, 0), width = editor.width * view.zoom * dpr, height = editor.height * view.zoom * dpr;
      context.strokeStyle = this.options.border; context.lineWidth = 1;
      context.strokeRect(Math.round(sx * dpr) + 0.5, Math.round(sy * dpr) + 0.5, Math.round(width) - 1, Math.round(height) - 1);
    }
    context.restore();
    if (full && this.overlay) {
      context.save(); context.setTransform(dpr * view.zoom, 0, 0, dpr * view.zoom, dpr * view.panX, dpr * view.panY);
      this.overlay(context, view); context.restore();
    }
  }

  /** The kept document composite, when the screen shows the document at no more than its resolution. */
  private composite(screen: Placement) {
    if (this.cacheDisabled || this.options.nodes || this.options.page || this.overlay || this.editor.transform) return undefined;
    const rect = this.cacheRect, scale = Math.min(1, Math.sqrt(MAX_CACHE_PIXELS / (rect.width * rect.height)));
    if (screen.scale > scale * 1.0001) return undefined;
    let cache = this.cache;
    if (!cache || cache.scale !== scale || !sameRect(cache.rect, rect)) {
      const canvas = cache?.canvas ?? document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(rect.width * scale)); canvas.height = Math.max(1, Math.ceil(rect.height * scale));
      const context = canvas.getContext('2d');
      // A canvas the device could not allocate: draw the layers directly instead.
      if (!context || canvas.width * canvas.height <= 1) { this.cacheDisabled = true; this.cache = undefined; return undefined; }
      cache = this.cache = { canvas, context, rect: { ...rect }, scale, valid: false };
    }
    return cache;
  }
  /** Bring the composite up to date: whole when its content changed, otherwise only the changed area. */
  private updateComposite(cache: Composite, dirty: Rect | undefined) {
    const place: Placement = { scale: cache.scale, x: -cache.rect.x * cache.scale, y: -cache.rect.y * cache.scale };
    const whole: Box = { x: 0, y: 0, width: cache.canvas.width, height: cache.canvas.height };
    const clip = !cache.valid ? whole : dirty && intersect(boxOf(dirty, place, DIRTY_MARGIN), whole);
    if (!clip) return false;
    const { context } = cache, background = this.editor.doc.config.background;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = 1; context.globalCompositeOperation = 'source-over';
    if (cache.valid) { context.beginPath(); context.rect(clip.x, clip.y, clip.width, clip.height); context.clip(); }
    context.clearRect(clip.x, clip.y, clip.width, clip.height);
    // Blend modes mix with the document background; without one the composite is isolated on transparency.
    if (background) { context.fillStyle = background; context.fillRect(place.x, place.y, this.editor.width * cache.scale, this.editor.height * cache.scale); }
    this.painter.nodes(context, this.nodeList, place, clip, 0, true);
    context.restore();
    cache.valid = true;
    return true;
  }

  private makeChecker() {
    const size = 8 * this.options.devicePixelRatio, tile = document.createElement('canvas');
    tile.width = tile.height = size * 2;
    const c = tile.getContext('2d')!;
    c.fillStyle = this.options.checker[0]; c.fillRect(0, 0, size * 2, size * 2);
    c.fillStyle = this.options.checker[1]; c.fillRect(0, 0, size, size); c.fillRect(size, size, size, size);
    return this.context.createPattern(tile, 'repeat') ?? undefined;
  }
}

/**
 * The visible document composited on the GPU into a new canvas at `scale` (1 = document pixels), over
 * `background` when given. Much faster than `VisualEditor.flatten`, which composites on the CPU for exact
 * pixels; use it for previews and thumbnails.
 */
export function renderDocument(editor: VisualEditor, options: { scale?: number; background?: string } = {}) {
  const scale = options.scale ?? 1, canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(editor.width * scale)); canvas.height = Math.max(1, Math.round(editor.height * scale));
  const context = canvas.getContext('2d')!;
  if (options.background) { context.fillStyle = options.background; context.fillRect(0, 0, canvas.width, canvas.height); }
  const painter = new Painter(editor);
  try { painter.nodes(context, editor.root, { scale, x: 0, y: 0 }, { x: 0, y: 0, width: canvas.width, height: canvas.height }, 0, scale < 2); }
  finally { painter.release(); releaseBackings(editor); }
  return canvas;
}

function tilesRect(keys: Iterable<number>): Rect | undefined {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const key of keys) { const x = tileX(key), y = tileY(key); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x0 === Infinity ? undefined : { x: x0 * TILE, y: y0 * TILE, width: (x1 - x0 + 1) * TILE, height: (y1 - y0 + 1) * TILE };
}
const offset = (place: Placement, clip: Box): Placement => ({ scale: place.scale, x: place.x - clip.x, y: place.y - clip.y });
/** Whole target pixels covering a document rectangle, grown by `margin`. */
function boxOf(rect: Rect, place: Placement, margin: number): Box {
  const x0 = Math.floor(rect.x * place.scale + place.x) - margin, y0 = Math.floor(rect.y * place.scale + place.y) - margin;
  const x1 = Math.ceil((rect.x + rect.width) * place.scale + place.x) + margin, y1 = Math.ceil((rect.y + rect.height) * place.scale + place.y) + margin;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
function intersect(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const contains = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
