import type { Brush } from '../brush/brush';
import { DEFAULT_BRUSH } from '../brush/presets';
import type { RGBAImage } from '../raster/surface';
import { growMask, matchArea, simplify, traceMask } from '../vector/trace';
import { hitsStroke } from '../vector/vector';
import { lineEnd, shapePoints, type ShapeKind } from '../vector/shapes';
import { layerRecord, MAX_POINTS, newId, ROOT, turnedTo, type LayerRecord, type ObjectRecord, type StrokeRecord, type WorldGeometry, type WorldOp } from './model';
import { fillContains, UNIT, WorldStore } from './store';
import { feelsPressure, tipOf } from './tip';
import { applyMat, invertMat, matScale, mulMat, placementMat, scaleMat, type Chart, type Mat, type Pose, type WorldView } from './view';

export type WorldTool = 'select' | 'brush' | 'highlighter' | 'eraser' | 'line' | 'shape' | 'fill' | 'eyedropper';
export const DRAWING_TOOLS: readonly WorldTool[] = ['brush', 'highlighter', 'eraser', 'line', 'shape', 'fill'];
/** Sizes are in screen pixels, so a brush draws as it looks at any zoom. */
export interface WorldToolState { tool: WorldTool; color: string; size: number; opacity: number; eraserSize: number; shape: ShapeKind; filled: boolean;
  /** The kind of brush the brush tool uses. Its size and opacity are the ones above. */
  brush: Brush;
  /** Whether brushes react to how hard a pen is pressed. */
  pressure: boolean;
  /** Whether moved objects, lines and shapes go to the nearest grid intersection. */
  snap: boolean }
export const defaultTools = (): WorldToolState => ({ tool: 'select', color: '#202733', size: 6, opacity: 1, eraserSize: 24, shape: 'rectangle', filled: false, brush: DEFAULT_BRUSH, pressure: true, snap: false });

/** Where an object's coordinates are: a chart of the world, and the map from the object into that chart. */
export interface Frame { chart: Chart; m: Mat }
export type WorldChange = 'content' | 'live' | 'history' | 'state' | 'active';
export type FillResult = 'filled' | 'open' | 'nothing' | 'locked';

const HISTORY = 200;
const SMOOTH = 0.25;

/** Editing one world: tools, the open object, its active layer, and this person's own undo history. */
export class WorldEditor {
  tools = defaultTools();
  /** The object whose inside is being looked at and drawn on; the root is the world itself. */
  active: string = ROOT;
  /** The stroke being drawn, not yet part of the world. */
  live?: StrokeRecord;
  /** Called with every edit made here, to send to others. */
  onops?: (ops: WorldOp[]) => void;
  /** Whether this person may change an object's contents. */
  may: (object: string) => boolean = () => true;
  private layers = new Map<string, string>();
  private undos: WorldOp[][] = [];
  private redos: WorldOp[][] = [];
  private listeners = new Set<(change: WorldChange) => void>();
  private gesture?: { kind: 'draw' | 'figure'; origin: [number, number]; raw: number[] } | { kind: 'erase'; inverse: WorldOp[]; last: [number, number] }
    | { kind: 'move'; before: ObjectRecord; grab: [number, number]; sent: number };

  constructor(readonly store: WorldStore, readonly view: WorldView) {
    store.on(() => { if (!store.object(this.active)) this.open(this.nearestOpen()); this.emit('content'); });
  }
  on(listener: (change: WorldChange) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(...changes: WorldChange[]) { for (const change of changes) for (const listener of this.listeners) listener(change); }
  setTools(patch: Partial<WorldToolState>) { this.tools = { ...this.tools, ...patch }; this.emit('state'); }

  // ---------------------------------------------------------------- the open object
  private trail: string[] = [ROOT];
  private nearestOpen() { return this.trail.findLast((id) => this.store.object(id)) ?? ROOT; }
  open(object: string) {
    if (!this.store.object(object)) return;
    this.cancel();
    this.active = object; this.trail = this.store.pathOf(object).map((item) => item.id);
    this.emit('active');
  }
  /** Go up one object. Returns false at the root. */
  close() { const parent = this.store.object(this.active)?.parent; if (!parent) return false; this.open(parent); return true; }
  /** The layer new strokes go to: the chosen one, or the object's top layer. */
  get layer(): LayerRecord | undefined {
    const chosen = this.store.layer(this.layers.get(this.active) ?? '');
    return chosen?.parent === this.active ? chosen : this.store.layersOf(this.active).at(-1);
  }
  selectLayer(id: string) { const layer = this.store.layer(id); if (layer) { this.layers.set(layer.parent, id); this.emit('state'); } }
  /** Why the tools cannot draw here, or undefined when they can. */
  get blocked(): 'geometry' | 'permission' | 'layer' | undefined {
    if (!this.view.editable) return 'geometry';
    if (!this.may(this.active)) return 'permission';
    const layer = this.layer;
    return layer && (layer.locked || !layer.visible) ? 'layer' : undefined;
  }

  // ---------------------------------------------------------------- coordinates
  /** How an object sits in the world; undefined for the root, whose items each have their own chart. */
  frameOf(object: string): Frame | undefined {
    const [, first, ...rest] = this.store.pathOf(object);
    if (!first) return undefined;
    return { chart: chartOf(first, this.view.geometry), m: rest.reduce((m, item) => mulMat(m, placementMat(item)), scaleMat(first)) };
  }
  /** A screen point in an object's coordinates. */
  toLocal(object: string, sx: number, sy: number): [number, number] | undefined {
    const frame = this.frameOf(object);
    if (!frame) return this.view.locate(sx, sy);
    const at = this.view.toChart(frame.chart, sx, sy);
    return at && applyMat(invertMat(frame.m), ...at);
  }
  /** Screen pixels per unit inside an object. */
  pixelsPerUnit(object = this.active) { const frame = this.frameOf(object); return this.view.zoom * (frame ? matScale(frame.m) : 1); }
  /**
   * The space between grid lines: one unit in the world, and a tenth inside an object, which is one unit across.
   * It belongs to the place and never depends on the zoom.
   */
  get gridGap() { return this.active === ROOT ? 1 : 0.1; }
  /** On the surface of a globe, whose squares are those of `globe.ts`. */
  private get onGlobe() { return this.active === ROOT && this.view.geometry === 'sphere'; }
  /** The grid intersection nearest to a point of the open object. The grid starts at its center. */
  snapped([x, y]: readonly [number, number]): [number, number] {
    if (this.onGlobe) return this.view.corner(x, y);
    const lines = Math.round(1 / this.gridGap), to = (value: number) => Math.round(value * lines) / lines + 0;
    return [to(x), to(y)];
  }
  /** A screen point relative to an anchor in the open object. */
  private relative(anchor: { x: number; y: number }, sx: number, sy: number): [number, number] | undefined {
    if (this.active === ROOT) return this.view.toChart(anchor, sx, sy);
    const at = this.toLocal(this.active, sx, sy);
    return at && [at[0] - anchor.x, at[1] - anchor.y];
  }
  /** The camera that shows an object upright and filling most of the screen. */
  poseFor(object: string, margin = 0.7, box = this.store.bounds(object)): Pose {
    const path = this.store.pathOf(object), pose = this.view.pose;
    if (path.length < 2) {
      const zoom = Math.min(this.view.width / box.width, this.view.height / box.height) * margin;
      return this.view.geometry === 'plane' ? { ...pose, x: box.x + box.width / 2, y: box.y + box.height / 2, angle: 0, zoom: Math.min(zoom, 1024) } : { ...pose, x: 0, y: 0, angle: 0, zoom: Math.min(this.view.width, this.view.height) * 0.42 / this.view.radius };
    }
    const { chart, m } = this.frameOf(object)!, [u, v] = applyMat(m, box.x + box.width / 2, box.y + box.height / 2), scale = matScale(m), size = Math.max(box.width, box.height) * scale;
    if (this.view.geometry === 'space') return { ...pose, x: chart.x + u, y: chart.y + size * 1.4 + 0.5, height: Math.max(0.2, chart.stand! - v), pitch: 0, angle: 0 };
    const zoom = Math.min(this.view.width / box.width, this.view.height / box.height) * margin / scale;
    return { x: chart.x + u, y: chart.y + v, zoom, angle: -Math.atan2(m[1], m[0]) };
  }

  /**
   * The camera over an object's own center: the point its place in its parent refers to, and that it scales
   * around. For the root that is the world's origin.
   */
  centerPose(object: string): Pose {
    if (this.store.pathOf(object).length > 1) return this.poseFor(object, 0.7, UNIT);
    const now = this.view.pose; this.view.home();
    const pose = this.view.pose; this.view.pose = now;
    return pose;
  }

  // ---------------------------------------------------------------- edits and history
  /** Make an edit, remember how to undo it and tell others. */
  commit(ops: WorldOp[]) {
    const { done, inverse } = this.store.apply(ops);
    if (done.length) { this.remember(inverse); this.onops?.(done); }
    return done.length > 0;
  }
  private remember(inverse: WorldOp[]) {
    this.undos.push(inverse); if (this.undos.length > HISTORY) this.undos.shift();
    this.redos = []; this.emit('history');
  }
  get canUndo() { return this.undos.length > 0; }
  get canRedo() { return this.redos.length > 0; }
  undo() { return this.step(this.undos, this.redos); }
  redo() { return this.step(this.redos, this.undos); }
  private step(from: WorldOp[][], to: WorldOp[][]) {
    this.cancel();
    const ops = from.pop();
    if (!ops) return false;
    const { done, inverse } = this.store.apply(ops);
    if (done.length) { to.push(inverse); this.onops?.(done); }
    this.emit('history');
    return done.length > 0;
  }
  clearHistory() { this.undos = []; this.redos = []; this.emit('history'); }

  // ---------------------------------------------------------------- strokes
  /** Start using the current drawing tool at a screen point. */
  begin(sx: number, sy: number, pressure: number) {
    this.cancel();
    const { tool } = this.tools;
    if (tool === 'eraser') {
      if (this.blocked) return false;
      this.gesture = { kind: 'erase', inverse: [], last: [sx, sy] };
      this.erase(sx, sy);
      return true;
    }
    if (this.blocked || !['brush', 'highlighter', 'line', 'shape'].includes(tool)) return false;
    const at = this.toLocal(this.active, sx, sy);
    if (!at) return false;
    const scale = this.pixelsPerUnit(), step = 2 ** Math.round(Math.log2(0.125 / scale)), { color, size, opacity } = this.tools, thin = tool === 'highlighter';
    // Only the brush tool has a kind of brush; lines, shapes and the highlighter are even.
    const brush = tool === 'brush' ? this.tools.brush : undefined, presses = !!brush && this.tools.pressure, tip = brush && tipOf(brush, presses), sizePressure = presses && brush.sizePressure;
    const layer = this.layer ?? (this.commit([{ put: layerRecord(this.active) }]), this.layer!);
    this.live = { kind: 'stroke', id: newId('s'), parent: layer.id, order: this.store.topOrder(layer.id), x: round(at[0], step), y: round(at[1], step), step, points: [0, 0, feelsPressure({ sizePressure, tip }) ? pressure : 1],
      color, size: size / scale, minSize: brush?.minSize ?? 0, sizePressure, opacity: thin ? Math.min(opacity, 0.4) : opacity, pressureGamma: presses ? brush.pressureGamma : 1, fine: true, ...(tip ? { tip } : {}) };
    this.gesture = { kind: tool === 'line' || tool === 'shape' ? 'figure' : 'draw', origin: [sx, sy], raw: this.live.points };
    this.emit('live');
    return true;
  }
  move(sx: number, sy: number, pressure: number, constrain = false) {
    const { gesture, live } = this;
    if (gesture?.kind === 'move') { this.dragTo(sx, sy); return; }
    if (gesture?.kind === 'erase') { this.eraseTo(sx, sy); return; }
    if (!gesture || !live) return;
    if (gesture.kind === 'figure') { this.live = this.figure(live, gesture.origin, [sx, sy], constrain); this.emit('live'); return; }
    const at = this.relative(live, sx, sy);
    if (!at) return;
    const { points } = live, n = points.length, near = 0.5 / this.pixelsPerUnit();
    if (n >= MAX_POINTS * 3 || Math.hypot(at[0] - points[n - 3], at[1] - points[n - 2]) < near) return;
    points.push(at[0], at[1], feelsPressure(live) ? pressure : 1);
    this.live = { ...live };
    this.emit('live');
  }
  /** Lines and shapes are laid out in screen pixels, then brought into the world. Snapped ones are laid out along the grid. */
  private figure(live: StrokeRecord, from: [number, number], to: [number, number], constrain: boolean): StrokeRecord {
    // A line is one of the shapes, as in the drawing editors; `line` is also a tool of its own for hosts that keep it.
    const { shape, snap } = this.tools, tool = this.tools.tool === 'shape' && shape === 'line' ? 'line' : this.tools.tool, start = this.toLocal(this.active, ...from), end = this.toLocal(this.active, ...to);
    if (!start) return live;
    const anchor = snap ? this.snapped(start) : [round(start[0], live.step), round(start[1], live.step)], base = { ...live, x: anchor[0], y: anchor[1] }, scale = this.pixelsPerUnit();
    let dx = to[0] - from[0], dy = to[1] - from[1];
    if (snap) {
      if (!end) return live;
      const [x, y] = this.snapped(end);
      if (this.onGlobe && tool === 'shape') {
        // Along the squares, which bend with the globe: laid out in squares, with points close enough to follow them.
        const bent = this.view.alongSquares(base, { x, y }, (di, dj) => {
          const corners = shapePoints(shape, [0, 0], [di * 100, dj * 100]).map(([a, b]) => [a / 100, b / 100] as const), out = [corners[0]];
          for (let i = 1; i < corners.length; i++) { const [ax, ay] = corners[i - 1], [bx, by] = corners[i], parts = Math.min(1000, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 4))); for (let k = 1; k <= parts; k++) out.push([ax + (bx - ax) * k / parts, ay + (by - ay) * k / parts]); }
          return out;
        });
        return { ...base, points: bent.flatMap(([u, v]) => [u, v, 1]), sizePressure: false, ...(this.tools.filled ? { fill: true, size: 0 } : {}) };
      }
      const [u, v] = this.active === ROOT ? this.view.worldToChart(base, x, y) : [x - base.x, y - base.y];
      dx = u * scale; dy = v * scale;
    }
    const corners = tool === 'line' ? [[0, 0], lineEnd([0, 0], [dx, dy], constrain)] : shapePoints(shape, [0, 0], [dx, dy]), points: number[] = [];
    for (const [x, y] of corners) { const at = snap ? [x / scale, y / scale] : this.relative(base, from[0] + x, from[1] + y); if (at) points.push(at[0], at[1], 1); }
    return points.length ? { ...base, points, sizePressure: false, ...(tool === 'shape' && this.tools.filled ? { fill: true, size: 0 } : {}) } : live;
  }
  /** Finish the gesture; a stroke becomes part of the world. */
  end() {
    const { gesture, live } = this;
    this.gesture = undefined; this.live = undefined;
    if (gesture?.kind === 'erase') { if (gesture.inverse.length) this.remember(gesture.inverse); return; }
    if (gesture?.kind === 'move') {
      const now = this.store.object(gesture.before.id);
      if (now && (now.x !== gesture.before.x || now.y !== gesture.before.y)) { this.remember([{ put: gesture.before }]); this.onops?.([{ put: now }]); }
      return;
    }
    if (!gesture || !live) return;
    const scale = this.pixelsPerUnit();
    if (gesture.kind === 'figure' && spread(live.points) * scale < 2) { this.emit('live'); return; }
    const points = gesture.kind === 'draw' ? simplify(live.points, SMOOTH / scale, 3, [live.size]) : live.points;
    this.commit([{ put: { ...live, points: points.map((value, index) => index % 3 === 2 ? Math.round(value * 64) / 64 : round(value, live.step)) } }]);
    this.emit('live');
  }
  cancel() {
    const { gesture } = this;
    this.gesture = undefined; this.live = undefined;
    if (gesture?.kind === 'erase' && gesture.inverse.length) this.remember(gesture.inverse);
    if (gesture?.kind === 'move') { this.store.apply([{ put: gesture.before }]); this.onops?.([{ put: gesture.before }]); }
    if (gesture) this.emit('live');
  }
  get busy() { return !!this.gesture; }

  private eraseTo(sx: number, sy: number) {
    const gesture = this.gesture as { last: [number, number] }, [x, y] = gesture.last, gap = Math.max(2, this.tools.eraserSize / 3), steps = Math.max(1, Math.ceil(Math.hypot(sx - x, sy - y) / gap));
    for (let i = 1; i <= steps; i++) this.erase(x + (sx - x) * i / steps, y + (sy - y) * i / steps);
    gesture.last = [sx, sy];
  }
  /** Remove whole strokes under the eraser. */
  private erase(sx: number, sy: number) {
    const gesture = this.gesture, layer = this.layer, scale = this.pixelsPerUnit();
    if (gesture?.kind !== 'erase' || !layer) return;
    const hits = this.strokesAt(layer.id, sx, sy, this.tools.eraserSize / 2 / scale);
    if (!hits.length) return;
    const { done, inverse } = this.store.apply(hits.map((stroke) => ({ del: stroke.id })));
    gesture.inverse.unshift(...inverse); this.onops?.(done);
  }
  /** Strokes of a layer in the open object within `radius` units of a screen point, bottom to top. */
  strokesAt(layer: string, sx: number, sy: number, radius: number): StrokeRecord[] {
    const at = this.toLocal(this.active, sx, sy);
    if (!at) return [];
    const round = this.active === ROOT && this.view.geometry === 'sphere';
    const near = round ? this.store.strokesOf(layer) : this.store.strokesIn(layer, { x: at[0] - radius, y: at[1] - radius, width: radius * 2, height: radius * 2 });
    return near.filter((stroke) => { const p = this.relative(stroke, sx, sy); return !!p && ((stroke.fill && fillContains(stroke, ...p)) || hitsStroke(stroke, p[0], p[1], radius)); });
  }

  // ---------------------------------------------------------------- paint bucket
  /**
   * Fill the area around a screen point with the current color. `image` is the open object's content as shown on
   * screen, on a clear background, one pixel per screen pixel. The area becomes a filled outline, so it stays sharp
   * at any zoom. Inside an object the unit square bounds it, so an empty object fills as a square.
   */
  fillAt(sx: number, sy: number, image: RGBAImage): FillResult {
    if (this.blocked) return 'locked';
    const x = Math.floor(sx), y = Math.floor(sy);
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 'nothing';
    const at = this.toLocal(this.active, sx, sy);
    if (!at) return 'nothing';
    let allowed: ((px: number, py: number) => boolean) | undefined, border = false;
    if (this.active !== ROOT && Math.abs(at[0]) < 0.5 && Math.abs(at[1]) < 0.5) {
      // Corners of the unit square on the screen give the map back into it.
      const frame = this.frameOf(this.active)!, place = this.view.matrix(frame.chart);
      if (place) { const back = invertMat(mulMat(place.m, frame.m)); allowed = (px, py) => { const [u, v] = applyMat(back, px + 0.5, py + 0.5); return Math.abs(u) <= 0.5 && Math.abs(v) <= 0.5; }; }
    } else if (this.view.geometry === 'sphere') { allowed = (px, py) => { const hit = !!this.view.locate(px + 0.5, py + 0.5); if (!hit) border = true; return hit; }; }
    const { mask, open, area } = matchArea(image, x, y, { allowed });
    if (!area) return 'nothing';
    if (open || border) return 'open';
    const scale = this.pixelsPerUnit(), step = 2 ** Math.round(Math.log2(0.125 / scale)), anchor = { x: round(at[0], step), y: round(at[1], step) };
    const points: number[] = [], breaks: number[] = [];
    for (const ring of traceMask(growMask(mask, image.width, image.height, 2), image.width, image.height)) {
      const start = points.length;
      for (const [px, py] of ring) { const p = this.relative(anchor, px, py); if (p) points.push(round(p[0], step), round(p[1], step), 1); }
      if (points.length - start < 9) points.length = start; else if (start) breaks.push(start / 3);
    }
    if (!points.length || points.length > MAX_POINTS * 3) return 'nothing';
    const layer = this.layer ?? (this.commit([{ put: layerRecord(this.active) }]), this.layer!);
    // Over the fill that was there, but under the lines around it.
    const under = this.strokesAt(layer.id, sx, sy, 0).findLast((stroke) => stroke.fill);
    return this.commit([{ put: { kind: 'stroke', id: newId('s'), parent: layer.id, order: this.store.orderAbove(layer.id, under?.id), ...anchor, step, points, ...(breaks.length ? { breaks } : {}), fill: true,
      color: this.tools.color, size: 0, minSize: 0, sizePressure: false, opacity: this.tools.opacity, pressureGamma: 1, fine: true } }]) ? 'filled' : 'nothing';
  }

  // ---------------------------------------------------------------- objects
  /** The topmost child of the open object under a screen point. */
  objectAt(sx: number, sy: number): ObjectRecord | undefined {
    for (const child of this.store.shownObjects(this.active).toReversed()) if (this.covers(child.id, sx, sy)) return child;
    return undefined;
  }
  covers(object: string, sx: number, sy: number) {
    const box = this.store.bounds(object);
    let at: [number, number] | undefined;
    if (this.view.geometry === 'space' && object !== ROOT) {
      // Upright panels: test the outline as it is on the screen.
      const frame = this.frameOf(object)!, quad = [[box.x, box.y], [box.x + box.width, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]].map(([u, v]) => this.view.project(frame.chart, ...applyMat(frame.m, u, v)));
      if (!quad.every((point) => point.visible)) return false;
      let sign = 0;
      return quad.every((a, i) => { const b = quad[(i + 1) % 4], side = Math.sign((b.x - a.x) * (sy - a.y) - (b.y - a.y) * (sx - a.x)); if (!sign) sign = side; return side === sign; });
    }
    at = this.toLocal(object, sx, sy);
    return !!at && at[0] >= box.x && at[0] <= box.x + box.width && at[1] >= box.y && at[1] <= box.y + box.height;
  }
  /** Add an empty object at a screen point (the middle by default) of the open object. */
  addObject(name: string, sx = this.view.width / 2, sy = this.view.height / 2) {
    const point = this.toLocal(this.active, sx, sy) ?? [0, 0], at = this.tools.snap ? this.snapped(point) : point, id = newId('o');
    return this.commit([{ put: { kind: 'object', id, parent: this.active, name, x: at[0], y: at[1], scale: 1, ...this.onLayer(this.active), order: this.store.topOrder(this.active) } }, { put: layerRecord(id) }]) ? id : undefined;
  }
  patchObject(id: string, patch: Partial<Omit<ObjectRecord, 'kind' | 'id'>>) { const object = this.store.object(id); return !!object && this.commit([{ put: { ...object, ...patch } }]); }
  patchLayer(id: string, patch: Partial<Omit<LayerRecord, 'kind' | 'id'>>) { const layer = this.store.layer(id); return !!layer && this.commit([{ put: { ...layer, ...patch } }]); }
  remove(id: string) { return this.commit([{ del: id }]); }
  addLayer() {
    const count = this.store.layersOf(this.active).length, layer = layerRecord(this.active, `layer ${count + 1}`, this.store.orderAbove(this.active, this.layer?.id));
    if (this.commit([{ put: layer }])) this.selectLayer(layer.id);
  }
  /** Where a new object in `parent` goes: the layer chosen there, or its top one. */
  private onLayer(parent: string) {
    const chosen = this.store.layer(this.layers.get(parent) ?? ''), layer = chosen?.parent === parent ? chosen : this.store.layersOf(parent).at(-1);
    return { layer: layer?.id };
  }
  /** Put an object on another layer of its parent, in front of what is there. */
  setLayer(id: string, layer: string) {
    const object = this.store.object(id);
    return !!object?.parent && this.store.layer(layer)?.parent === object.parent && this.patchObject(id, { layer, order: this.store.topOrder(object.parent) });
  }
  /** Swap a layer or object with its neighbour of the same kind (and layer): up is drawn later. */
  shift(id: string, up: boolean) {
    const record = this.store.get(id);
    if (!record || record.parent === null || record.kind === 'stroke') return false;
    const peers = this.store.childrenOf(record.parent).filter((item) => item.kind === record.kind && (item.kind !== 'object' || this.store.layerFor(item) === this.store.layerFor(record as ObjectRecord))), other = peers[peers.indexOf(record) + (up ? 1 : -1)];
    return !!other && this.commit([{ put: { ...record, order: other.order } }, { put: { ...other, order: record.order } as typeof other }]);
  }
  setGeometry(geometry: WorldGeometry, radius = this.store.root.radius) { return this.patchObject(ROOT, { geometry, radius }); }

  /** Move an object into another one, in front of what is there. It stays where it is, as large as it is and turned as it is in the world. */
  reparent(id: string, parent: string) {
    const object = this.store.object(id), from = this.frameOf(id);
    if (!object || !from || object.parent === parent || !this.store.object(parent) || this.store.pathOf(parent).some((item) => item.id === id)) return false;
    const to = this.frameOf(parent), world = this.view.fromChart(from.chart, from.m[4], from.m[5]);
    const [x, y] = to ? applyMat(invertMat(to.m), ...this.view.worldToChart(to.chart, ...world)) : world;
    // Its right-hand side, seen from the new parent.
    const side = this.view.fromChart(from.chart, from.m[4] + from.m[0] * 0.01, from.m[5] + from.m[1] * 0.01);
    const [u, v] = to ? applyMat(invertMat(to.m), ...this.view.worldToChart(to.chart, ...side)) : this.view.worldToChart({ x, y }, ...side), right = to ? [u - x, v - y] : [u, v];
    return this.commit([{ put: { ...turnedTo(object, Math.atan2(right[1], right[0]) * 180 / Math.PI), parent, x, y, scale: matScale(from.m) / (to ? matScale(to.m) : 1), ...this.onLayer(parent), order: this.store.topOrder(parent) } }]);
  }
  /** Start dragging a child of the open object. Whoever may edit the child may move it. */
  grab(id: string, sx: number, sy: number) {
    const before = this.store.object(id), at = this.toLocal(this.active, sx, sy);
    if (!before || !at || !this.may(id) || this.store.layerFor(before)?.locked) return false;
    this.gesture = { kind: 'move', before, grab: [before.x - at[0], before.y - at[1]], sent: 0 };
    return true;
  }
  private dragTo(sx: number, sy: number) {
    const gesture = this.gesture, at = this.toLocal(this.active, sx, sy);
    if (gesture?.kind !== 'move' || !at) return;
    const now = this.store.object(gesture.before.id);
    if (!now) { this.gesture = undefined; return; }
    const to: [number, number] = [at[0] + gesture.grab[0], at[1] + gesture.grab[1]], [x, y] = this.tools.snap ? this.snapped(to) : to, put = { ...now, x, y };
    if (x === now.x && y === now.y) return;
    this.store.apply([{ put }]);
    // Others see the move as it happens, a few times a second.
    if (Date.now() - gesture.sent > 80) { gesture.sent = Date.now(); this.onops?.([{ put }]); }
  }
}

const round = (value: number, step: number) => Math.round(value / step) * step;
/** The longer side of what points cover. */
function spread(points: number[]) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < points.length; i += 3) { x0 = Math.min(x0, points[i]); x1 = Math.max(x1, points[i]); y0 = Math.min(y0, points[i + 1]); y1 = Math.max(y1, points[i + 1]); }
  return Math.max(x1 - x0, y1 - y0);
}
/** An object's own chart. In space it stands on the ground. */
export const chartOf = (object: ObjectRecord, geometry: WorldGeometry): Chart => ({ x: object.x, y: object.y, ...(geometry === 'space' ? { stand: object.scale / 2 } : {}) });
