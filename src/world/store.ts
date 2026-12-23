import type { Rect } from '../raster/surface';
import { pointInPolygon, strokeBounds } from '../vector/vector';
import { applyMat, placementMat } from './view';
import { emptyWorld, ROOT, rootRecord, type LayerRecord, type ObjectRecord, type StrokeRecord, type WorldOp, type WorldRecord } from './model';

/** Levels of objects, the world included. */
const MAX_DEPTH = 32;
export const joinRect = (a: Rect | undefined, b: Rect): Rect => {
  if (!a) return b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
/** An object is one unit wide, around its own origin, however much is drawn beyond that. */
export const UNIT: Rect = { x: -0.5, y: -0.5, width: 1, height: 1 };

/**
 * A grid for each power-of-two item size, so a dust speck and a continent are both found by looking at a few cells.
 * Items sit in the cell of their center; a lookup reaches one cell further on every side.
 */
export class SizeGrid {
  private levels = new Map<number, Map<string, Set<string>>>();
  private where = new Map<string, { level: number; cell: string }>();
  private static level(rect: Rect) { return Math.ceil(Math.log2(Math.max(rect.width, rect.height, 1e-9))); }
  set(id: string, rect: Rect) {
    this.delete(id);
    const level = SizeGrid.level(rect), size = 2 ** level, cell = `${Math.floor((rect.x + rect.width / 2) / size)},${Math.floor((rect.y + rect.height / 2) / size)}`;
    let cells = this.levels.get(level); if (!cells) this.levels.set(level, cells = new Map());
    let ids = cells.get(cell); if (!ids) cells.set(cell, ids = new Set());
    ids.add(id); this.where.set(id, { level, cell });
  }
  delete(id: string) {
    const at = this.where.get(id); if (!at) return;
    this.where.delete(id);
    const cells = this.levels.get(at.level)!, ids = cells.get(at.cell)!;
    ids.delete(id);
    if (!ids.size) { cells.delete(at.cell); if (!cells.size) this.levels.delete(at.level); }
  }
  /** Ids that may touch `rect`, skipping items smaller than `minSize`. */
  query(rect: Rect, minSize = 0): string[] {
    const out: string[] = [];
    for (const [level, cells] of this.levels) {
      const size = 2 ** level;
      if (size < minSize) continue;
      const x0 = Math.floor(rect.x / size) - 1, x1 = Math.floor((rect.x + rect.width) / size) + 1, y0 = Math.floor(rect.y / size) - 1, y1 = Math.floor((rect.y + rect.height) / size) + 1;
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > cells.size) {
        for (const [cell, ids] of cells) { const [x, y] = cell.split(',').map(Number); if (x >= x0 && x <= x1 && y >= y0 && y <= y1) out.push(...ids); }
      } else for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const ids = cells.get(`${x},${y}`); if (ids) out.push(...ids); }
    }
    return out;
  }
}

/** Every record of a world, with its tree. Pure data: it runs in the page, in workers and on the server. */
export class WorldStore {
  private records = new Map<string, WorldRecord>();
  private children = new Map<string, Set<string>>();
  private sorted = new Map<string, WorldRecord[]>();
  private grids = new Map<string, SizeGrid>();
  private boxes = new Map<string, Rect>();
  private strokeBoxes = new WeakMap<StrokeRecord, Rect>();
  private listeners = new Set<(changed: ReadonlySet<string> | 'all') => void>();
  version = 0;

  constructor(records: Iterable<WorldRecord> = emptyWorld()) { this.load(records); }

  get size() { return this.records.size; }
  get root() { return this.records.get(ROOT) as ObjectRecord; }
  get(id: string) { return this.records.get(id); }
  object(id: string) { const record = this.records.get(id); return record?.kind === 'object' ? record : undefined; }
  layer(id: string) { const record = this.records.get(id); return record?.kind === 'layer' ? record : undefined; }
  /** Every record, parents before their children, siblings bottom to top. */
  all(): WorldRecord[] {
    const out: WorldRecord[] = [], stack: WorldRecord[] = [this.root];
    while (stack.length) { const record = stack.pop()!; out.push(record); stack.push(...this.childrenOf(record.id).slice().reverse()); }
    return out;
  }
  on(listener: (changed: ReadonlySet<string> | 'all') => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }

  /** Replace the whole world. Records whose parent is missing are dropped. */
  load(records: Iterable<WorldRecord>) {
    this.records.clear(); this.children.clear(); this.sorted.clear(); this.grids.clear(); this.boxes.clear();
    const list = [...records];
    this.records.set(ROOT, list.find((record): record is ObjectRecord => record.id === ROOT && record.kind === 'object') ?? rootRecord());
    // Parents may come later in the list: objects first (repeated until none fits), then layers, then strokes.
    let objects = list.filter((record) => record.kind === 'object' && record.id !== ROOT);
    for (let left = Infinity; objects.length && objects.length < left;) { left = objects.length; objects = objects.filter((record) => !this.valid(record) || !this.insert(record)); }
    for (const kind of ['layer', 'stroke']) for (const record of list) if (record.kind === kind && this.valid(record)) this.insert(record);
    this.version++;
    for (const listener of this.listeners) listener('all');
  }

  /** Direct children, bottom to top. */
  childrenOf(id: string): readonly WorldRecord[] {
    let list = this.sorted.get(id);
    if (!list) {
      list = [...this.children.get(id) ?? []].map((child) => this.records.get(child)!).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
      this.sorted.set(id, list);
    }
    return list;
  }
  layersOf(object: string) { return this.childrenOf(object).filter((record): record is LayerRecord => record.kind === 'layer'); }
  objectsOf(object: string) { return this.childrenOf(object).filter((record): record is ObjectRecord => record.kind === 'object'); }
  /** The layer an object is on in its parent; undefined when the parent has none. */
  layerFor(object: ObjectRecord): LayerRecord | undefined {
    const own = this.layer(object.layer ?? '');
    return own?.parent === object.parent ? own : object.parent === null ? undefined : this.layersOf(object.parent).at(-1);
  }
  /** Direct objects in the order they are drawn, bottom to top, without those on hidden layers. */
  shownObjects(object: string): ObjectRecord[] {
    const layers = this.layersOf(object), objects = this.objectsOf(object);
    if (!objects.length || !layers.length) return objects;
    const at = new Map(layers.map((layer, index) => [layer.id, index])), place = (item: ObjectRecord) => at.get(item.layer ?? '') ?? layers.length - 1;
    return objects.filter((item) => { const layer = layers[place(item)]; return layer.visible && layer.opacity > 0; }).sort((a, b) => place(a) - place(b));
  }
  strokesOf(layer: string) { return this.childrenOf(layer) as readonly StrokeRecord[]; }

  /** The object a record is in: its own id for an object. */
  ownerOf(record: WorldRecord): string | undefined {
    if (record.kind === 'object') return record.id;
    if (record.kind === 'layer') return record.parent;
    return this.layer(record.parent)?.parent;
  }
  /** From the root to the object itself. */
  pathOf(object: string): ObjectRecord[] {
    const path: ObjectRecord[] = [];
    for (let record = this.object(object); record; record = record.parent === null ? undefined : this.object(record.parent)) path.unshift(record);
    return path;
  }

  /** How many levels of objects are inside an object. */
  private depthOf(object: string): number { return this.objectsOf(object).reduce((most, child) => Math.max(most, 1 + this.depthOf(child.id)), 0); }
  /** Whether a record fits the tree as it is now. */
  valid(record: WorldRecord) {
    const existing = this.records.get(record.id);
    if (existing && existing.kind !== record.kind) return false;
    if (record.kind === 'object') {
      if (record.id === ROOT) return record.parent === null;
      if (record.parent === null || !this.object(record.parent)) return false;
      const path = this.pathOf(record.parent);
      // What is inside comes along, and has to fit too.
      const depth = existing && existing.parent !== record.parent ? this.depthOf(record.id) : 0;
      return path.length + depth < MAX_DEPTH && !path.some((item) => item.id === record.id);
    }
    return record.kind === 'layer' ? !!this.object(record.parent) : !!this.layer(record.parent);
  }

  /** Apply operations in order, skipping ones that do not fit. Returns what was done and how to undo it. */
  apply(ops: readonly WorldOp[]) {
    const done: WorldOp[] = [], inverse: WorldOp[] = [], changed = new Set<string>();
    for (const op of ops) {
      if ('put' in op) {
        if (!this.valid(op.put)) continue;
        const before = this.records.get(op.put.id);
        if (before) this.detach(before);
        this.insert(op.put);
        inverse.unshift(before ? { put: before } : { del: op.put.id });
        changed.add(op.put.id);
      } else {
        const record = this.records.get(op.del);
        if (!record || record.id === ROOT) continue;
        // Children go with their parent; undoing puts parents back first.
        const removed: WorldRecord[] = [], stack = [record];
        while (stack.length) { const next = stack.pop()!; removed.push(next); stack.push(...this.childrenOf(next.id)); }
        for (const item of removed.toReversed()) { this.detach(item); this.records.delete(item.id); this.children.delete(item.id); this.sorted.delete(item.id); this.grids.delete(item.id); this.boxes.delete(item.id); changed.add(item.id); }
        inverse.unshift(...removed.map((item) => ({ put: item })));
      }
      done.push(op);
    }
    if (done.length) { this.version++; for (const listener of this.listeners) listener(changed); }
    return { done, inverse };
  }
  private insert(record: WorldRecord) {
    this.records.set(record.id, record);
    if (record.parent !== null) {
      let siblings = this.children.get(record.parent); if (!siblings) this.children.set(record.parent, siblings = new Set());
      siblings.add(record.id);
      this.touch(record);
      if (record.kind === 'stroke') this.grids.get(record.parent)?.set(record.id, this.strokeBox(record));
    }
    return true;
  }
  private detach(record: WorldRecord) {
    if (record.parent === null) return;
    this.children.get(record.parent)?.delete(record.id);
    this.touch(record);
    if (record.kind === 'stroke') this.grids.get(record.parent)?.delete(record.id);
  }
  /** Forget what was derived from a record's siblings and from every object around it. */
  private touch(record: WorldRecord) {
    this.sorted.delete(record.parent!);
    let object = record.kind === 'stroke' ? this.layer(record.parent)?.parent : record.parent;
    while (object) { this.boxes.delete(object); object = this.object(object)?.parent ?? null!; }
  }

  // ---------------------------------------------------------------- geometry
  /** A stroke's bounds in its object's coordinates. */
  strokeBox(stroke: StrokeRecord): Rect {
    let box = this.strokeBoxes.get(stroke);
    if (!box) { const raw = strokeBounds(stroke.fill ? { ...stroke, size: 0 } : stroke); this.strokeBoxes.set(stroke, box = { ...raw, x: raw.x + stroke.x, y: raw.y + stroke.y }); }
    return box;
  }
  /** Strokes of a layer that may touch `rect`, bottom to top. */
  strokesIn(layer: string, rect: Rect, minSize = 0): StrokeRecord[] {
    let grid = this.grids.get(layer);
    if (!grid) { this.grids.set(layer, grid = new SizeGrid()); for (const stroke of this.strokesOf(layer)) grid.set(stroke.id, this.strokeBox(stroke)); }
    return grid.query(rect, minSize).map((id) => this.records.get(id) as StrokeRecord).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  }
  /** What an object covers in its own coordinates: its unit square and everything drawn or placed in it. */
  bounds(object: string): Rect {
    let box = this.boxes.get(object);
    if (box) return box;
    box = UNIT;
    for (const child of this.childrenOf(object)) {
      if (child.kind === 'layer') for (const stroke of this.strokesOf(child.id)) box = joinRect(box, this.strokeBox(stroke));
      else if (child.kind === 'object') box = joinRect(box, this.placedBounds(child));
    }
    this.boxes.set(object, box);
    return box;
  }
  /** An object's bounds in its parent's coordinates. */
  placedBounds(object: ObjectRecord): Rect {
    const { x, y, width, height } = this.bounds(object.id), m = placementMat(object);
    let box: Rect | undefined;
    for (const [px, py] of [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]) { const [a, b] = applyMat(m, px, py); box = joinRect(box, { x: a, y: b, width: 0, height: 0 }); }
    return box!;
  }
  /** An order just above `below` (or under everything when undefined) among `parent`'s children. */
  orderAbove(parent: string, below?: string) {
    const list = this.childrenOf(parent), index = below ? list.findIndex((record) => record.id === below) : -1;
    const low = list[index]?.order, high = list[index + 1]?.order;
    return low === undefined ? (high ?? 1) - 1 : high === undefined ? low + 1 : (low + high) / 2;
  }
  topOrder(parent: string) { return (this.childrenOf(parent).at(-1)?.order ?? 0) + 1; }
}

/** Whether a filled area covers a point given relative to its anchor. */
export function fillContains(stroke: StrokeRecord, x: number, y: number) {
  let inside = false;
  for (const ring of ringsOf(stroke)) if (pointInPolygon(x, y, ring)) inside = !inside;
  return inside;
}
export function ringsOf(stroke: StrokeRecord): [number, number][][] {
  const rings: [number, number][][] = [], starts = [0, ...stroke.breaks ?? [], stroke.points.length / 3];
  for (let i = 0; i + 1 < starts.length; i++) {
    const ring: [number, number][] = [];
    for (let p = starts[i]; p < starts[i + 1]; p++) ring.push([stroke.points[p * 3], stroke.points[p * 3 + 1]]);
    rings.push(ring);
  }
  return rings;
}
