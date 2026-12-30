import { dabParams, defaultBrush, type Brush } from './brush/brush';
import { DEFAULT_BRUSH, DEFAULT_ERASER } from './brush/presets';
import { decodeInto, encodePngOffThread } from './codec/offload';
import { defaultDocument, normalizeView, parseDocument, serializeDocument, type ColorSampleSource, type DocNode, type EditorState, type FolderEntry, type LayerEntry, type LayerKind, type ReferenceEntry, type ReferenceSource, type VisualDocument } from './document/model';
import { compound, History, type HistoryCommand } from './history';
import { blendPixels, type BlendMode } from './render/blend';
import { applyLayerEffect, effectMargin, expandRect, type LayerEffect } from './raster/effects';
import { paintMask, parseColor, polygonMask, RasterStroke, ringsMask, type ClipMask } from './raster/paint';
import { clearMasked, extractMasked, stampImage } from './raster/selection';
import { TiledSurface, TileRecorder, unionRect, type Rect, type RGBAImage } from './raster/surface';
import { applyMatrix, isConvex, quadBounds, rectQuad, rectToQuad, warpImage, type Matrix3, type Quad } from './transform/homography';
import { INK, defaultPaint, fillable, isPaintTool, shapePoints, type PaintSettings, type PaintTool } from './vector/shapes';
import { growMask, matchArea, traceMask } from './vector/trace';
import { normalizeRuler, RulerGuide, type Ruler } from './ruler/ruler';
import { DEFAULT_COMPRESSION, fillContains, fillRings, simplifyStroke, strokeId, appendPoint, hitsStroke, isVectorFile, newStroke, parseVector, strokeInPolygon, replaceStrokes, serializeVector, strokeBounds, VectorLayerData, type VectorStroke } from './vector/vector';

export interface Layer {
  id: string;
  entry: LayerEntry;
  raster?: TiledSurface;
  vector?: VectorLayerData;
  /** The referenced file could not be found; the entry is kept so the link is not lost. */
  missing: boolean;
  error?: string;
  savedVersion: number;
  /** Effects shown instead of `entry.effects` while they are being edited (not saved, not undoable). */
  previewEffects?: LayerEffect[];
}
/** A folder draws as one layer: its children composited on their own, then blended into its parent. */
export interface Folder {
  id: string;
  entry: FolderEntry;
  /** Bottom to top. */
  children: LayerNode[];
  previewEffects?: LayerEffect[];
}
export type LayerNode = Layer | Folder;
export const isFolder = (node: LayerNode): node is Folder => node.entry.kind === 'folder';
/** An image layer (`image` at `x, y`) or a folder (`children`, bottom to top) to build an editor from. */
export interface ImportNode { name: string; visible: boolean; opacity: number; blend?: BlendMode; x?: number; y?: number; image?: RGBAImage; children?: ImportNode[] }
/** A layer (`image` at `x, y`) or folder (`children`, bottom to top) prepared for a layered export. */
export interface ExportNode { name: string; visible: boolean; opacity: number; blend: BlendMode; x?: number; y?: number; image?: RGBAImage; children?: ExportNode[] }
/** An effect result in document space. */
export interface EffectImage { image: RGBAImage; x: number; y: number }
type NodePatch = Partial<Pick<LayerEntry, 'name' | 'visible' | 'opacity' | 'blend' | 'locked' | 'effects'>>;
interface TreeSnapshot { root: LayerNode[]; nodes: Map<LayerNode, { entry: LayerEntry | FolderEntry; children?: LayerNode[] }>; active: string }
function walk(nodes: LayerNode[], visit: (node: LayerNode, parent: Folder | undefined) => void, parent?: Folder) {
  for (const node of nodes) { visit(node, parent); if (isFolder(node)) walk(node.children, visit, node); }
}

export interface LayerIO {
  /** Read a layer asset by its reference in the main file. Resolve to undefined when it does not exist. */
  read(reference: string): Promise<Blob | undefined>;
}

/** A non-exported reference photograph and its persisted viewport settings. */
export interface ReferenceAsset {
  entry: ReferenceEntry;
  blob?: Blob;
  missing: boolean;
  error?: string;
  version: number;
  savedVersion: number;
}
export interface NewReference {
  blob: Blob;
  width: number;
  height: number;
  name?: string;
  source?: ReferenceSource;
  creator?: string;
  license?: string;
  landing?: string;
}

export interface Selection {
  layerId: string;
  path: [number, number][];
  rect: Rect;
  clip?: ClipMask;
  strokeIds?: Set<string>;
}
export interface TransformTarget {
  layer: Layer;
  /** Source rectangle of this layer's lifted content. */
  rect: Rect;
  image?: RGBAImage;
  recorder?: TileRecorder;
  strokes?: VectorStroke[];
  others?: VectorStroke[];
  before?: VectorStroke[];
}
export interface TransformSession { from: Rect; quad: Quad; targets: TransformTarget[]; allLayers: boolean; version: number }

export interface SavedFile { name: string; data: Uint8Array | string; kind: LayerKind | 'reference' }
export interface SaveResult { main: string; files: SavedFile[] }
export type EditorChange = 'layers' | 'content' | 'history' | 'state' | 'selection' | 'brushes' | 'references';
export type ActiveTool = 'brush' | 'eraser' | PaintTool;

const MAX_LAYERS = 200;
/** Id of the root folder. */
export const ROOT_ID = 'root';
/** Names never start or end with spaces; an empty name means unnamed. */
const cleanName = (name: string | undefined) => name?.trim() || undefined;
let layerSequence = 0;
const layerId = () => `L${(++layerSequence).toString(36)}`;
let referenceSequence = 0;
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'layer';

/**
 * The editing core: owns the document model, layer pixels/strokes, history and tool state.
 * Hosts provide file IO and UI; renderers subscribe to changes. No DOM is required.
 */
export class VisualEditor {
  /** The root folder: the whole document. It can be selected (to add into or transform everything) but not moved, edited or deleted. */
  readonly top: Folder = { id: ROOT_ID, entry: { kind: 'folder', name: 'root', visible: true, opacity: 1, locked: false }, children: [] };
  /** Root children of the layer tree, bottom to top. */
  get root() { return this.top.children; }
  set root(nodes: LayerNode[]) { this.top.children = nodes; }
  private effectCache = new WeakMap<LayerNode, { key: string; result?: EffectImage }>();
  readonly history: History;
  /** Brush palette: reference (as written in the document) → brush. */
  readonly brushes = new Map<string, Brush>();
  /** Reference photographs are visible only in the editor UI, never in flatten/export. */
  references: ReferenceAsset[] = [];
  activeLayerId = '';
  selection?: Selection;
  transform?: TransformSession;
  private stroke?: { layer: Layer; raster?: RasterStroke; vector?: VectorStroke; erased?: Set<string>; vectorBefore?: VectorStroke[]; erase: boolean;
    color?: string;
    /** Shapes (lines among them): where the drag started, and whether the shape is filled. */
    figure?: { origin: [number, number]; end: [number, number]; filled: boolean;
      raster?: { brush: Brush; color: string; opacity: number; clip?: ClipMask; limit: Rect; fill?: TileRecorder } };
    /** Freehand strokes against the ruler. */
    guide?: RulerGuide; tool: ActiveTool };
  private rulerValue?: Ruler;
  /**
   * The ruler laid on the canvas, if any: freehand strokes (brush, eraser, highlighter) cannot go inside it and
   * follow its edge instead. It is an editor aid, never saved; set undefined to put it away.
   */
  get ruler() { return this.rulerValue; }
  set ruler(ruler: Ruler | undefined) { this.rulerValue = ruler && normalizeRuler(ruler); }
  /** The color `currentColor` strokes are drawn with; hosts may follow their theme. */
  ink = '#202733';
  private listeners = new Set<(change: EditorChange) => void>();
  private savedSignature = '';
  /** When false (flat images), tool/colour choices do not make the document dirty. */
  persistState = true;
  /** How strongly vector strokes are simplified when finished and saved, 0 (every sample) to 1 (strongest). */
  compression = DEFAULT_COMPRESSION;
  private names: Set<string>;

  private constructor(public doc: VisualDocument, public base: string, existing: Iterable<string> = []) {
    this.history = new History({ frames: doc.config.history, bytes: doc.config.historyMb * 1024 * 1024 });
    this.names = new Set([...existing].map((name) => name.toLowerCase()));
  }

  // ---------------------------------------------------------------- creation
  /** Open a document from its main-file text, loading every layer through `io`. */
  static async open(text: string, io: LayerIO, options: { base: string; existing?: Iterable<string> }) {
    const editor = new VisualEditor(parseDocument(text), options.base, options.existing);
    editor.root = await editor.loadNodes(editor.doc.layers, io);
    editor.references = await Promise.all(editor.doc.references.map((reference) => editor.loadReference(reference, io)));
    if (!editor.references.some((reference) => reference.entry.id === editor.doc.state.reference)) editor.doc.state.reference = editor.references[0]?.entry.id;
    const nodes = editor.nodes;
    editor.activeLayerId = (nodes[editor.doc.state.layer ?? -1] ?? editor.layers.at(-1))?.id ?? '';
    if (!editor.layers.length) editor.addLayerInternal('raster', 'Layer 1');
    editor.savedSignature = editor.signature();
    return editor;
  }

  /** A page of vector strokes (a standalone SVG drawing): one vector layer, opened as saved. Tool choices are not part of it. */
  static vectorPage(base: string, width: number, height: number, strokes: VectorStroke[]) {
    const editor = new VisualEditor(defaultDocument(width, height), base);
    const layer = editor.addLayerInternal('vector', 'ink');
    layer.vector!.strokes = strokes;
    layer.savedVersion = layer.vector!.version;
    editor.persistState = false;
    editor.savedSignature = editor.signature();
    return editor;
  }

  /** A new, empty document with one raster layer. Its files are produced by the first `save()`. */
  static create(base: string, width: number, height: number, existing: Iterable<string> = []) {
    const editor = new VisualEditor(defaultDocument(width, height), base, existing);
    editor.addLayerInternal('raster', 'Layer 1');
    editor.savedSignature = '';
    return editor;
  }

  /**
   * Wrap images as an in-memory document: layers bottom to top, folders with `children` (ORA groups).
   * Plain images never write layer files. With `document`, the result is a new visual document instead:
   * layer files are named after `base` and the first `save()` writes them all.
   */
  static fromImages(base: string, width: number, height: number, images: ImportNode[], options: { document?: boolean; existing?: Iterable<string> } = {}) {
    const editor = new VisualEditor(defaultDocument(width, height), base, options.existing);
    editor.persistState = !!options.document;
    const build = (items: ImportNode[]): LayerNode[] => items.map((item): LayerNode => {
      const props = { name: cleanName(item.name), visible: item.visible, opacity: item.opacity, ...(item.blend && item.blend !== 'normal' ? { blend: item.blend } : {}), locked: false };
      if (item.children) return { id: layerId(), entry: { kind: 'folder', ...props }, children: build(item.children) };
      const raster = new TiledSurface();
      if (item.image) raster.write(item.x ?? 0, item.y ?? 0, item.image);
      raster.prune();
      const file = options.document ? editor.layerFileName('raster', item.name || 'layer') : `${slug(item.name)}.png`;
      return { id: layerId(), entry: { kind: 'raster', file, x: 0, y: 0, ...props }, raster, missing: false, savedVersion: options.document ? -1 : raster.version };
    });
    editor.root = build(images);
    if (!editor.layers.length) editor.addLayerInternal('raster', 'Layer 1');
    editor.activeLayerId = editor.layers.at(-1)!.id;
    editor.savedSignature = options.document ? '' : editor.signature();
    return editor;
  }

  private async loadNodes(nodes: DocNode[], io: LayerIO): Promise<LayerNode[]> {
    return Promise.all(nodes.map(async (node): Promise<LayerNode> => {
      if (node.kind !== 'folder') return this.loadLayer(node, io);
      const { children, ...entry } = node;
      return { id: layerId(), entry, children: await this.loadNodes(children, io) };
    }));
  }
  private async loadLayer(entry: LayerEntry, io: LayerIO): Promise<Layer> {
    const layer: Layer = { id: layerId(), entry, missing: false, savedVersion: 0 };
    this.names.add(entry.file.replace(/^.*\//, '').toLowerCase());
    let blob: Blob | undefined;
    try { blob = await io.read(entry.file); }
    catch (error) { layer.error = error instanceof Error ? error.message : String(error); }
    if (!blob) {
      layer.missing = true;
      if (entry.kind === 'raster') layer.raster = new TiledSurface(); else layer.vector = new VectorLayerData();
      return layer;
    }
    try {
      if (entry.kind === 'raster') {
        layer.raster = new TiledSurface();
        await decodeInto(layer.raster, blob, entry.x, entry.y);
        layer.savedVersion = layer.raster.version;
      } else {
        const text = await blob.text();
        if (!isVectorFile(text)) throw new Error(`“${entry.file}” is not a vector layer.`);
        layer.vector = parseVector(text, entry.x, entry.y);
        layer.savedVersion = layer.vector.version;
      }
    } catch (error) {
      layer.missing = true; layer.error = error instanceof Error ? error.message : String(error);
      layer.raster ??= entry.kind === 'raster' ? new TiledSurface() : undefined;
      layer.vector ??= entry.kind === 'vector' ? new VectorLayerData() : undefined;
    }
    return layer;
  }
  private async loadReference(entry: ReferenceEntry, io: LayerIO): Promise<ReferenceAsset> {
    this.names.add(entry.file.replace(/^.*\//, '').toLowerCase());
    try {
      const blob = await io.read(entry.file);
      return blob ? { entry, blob, missing: false, version: 0, savedVersion: 0 }
        : { entry, missing: true, version: 0, savedVersion: 0 };
    } catch (error) {
      return { entry, missing: true, error: error instanceof Error ? error.message : String(error), version: 0, savedVersion: 0 };
    }
  }

  // ---------------------------------------------------------------- events
  on(listener: (change: EditorChange) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private emit(...changes: EditorChange[]) { for (const change of changes) for (const listener of this.listeners) listener(change); }

  // ---------------------------------------------------------------- accessors
  get width() { return this.doc.config.width; }
  get height() { return this.doc.config.height; }
  get state() { return this.doc.state; }
  /** Every layer (not folder), bottom to top in drawing order. */
  get layers(): Layer[] { const out: Layer[] = []; walk(this.root, (node) => { if (!isFolder(node)) out.push(node); }); return out; }
  /** Every layer and folder, depth first from the bottom; a folder comes before its children. */
  get nodes(): LayerNode[] { const out: LayerNode[] = []; walk(this.root, (node) => out.push(node)); return out; }
  /** The tree as a list from the top, starting with the root folder at depth 0, for layer pickers. Folded folders hide their children unless `all`. */
  outline(all = false): { node: LayerNode; depth: number }[] {
    const out: { node: LayerNode; depth: number }[] = [{ node: this.top, depth: 0 }];
    const visit = (nodes: LayerNode[], depth: number) => { for (const node of [...nodes].reverse()) { out.push({ node, depth }); if (isFolder(node) && (all || !node.entry.folded)) visit(node.children, depth + 1); } };
    if (all || !this.top.entry.folded) visit(this.root, 1);
    return out;
  }
  node(id: string) { return id === ROOT_ID ? this.top : this.nodes.find((node) => node.id === id); }
  /** Every layer inside a folder (or the node itself when it is a layer). */
  layersIn(node: LayerNode): Layer[] { const out: Layer[] = []; walk([node], (item) => { if (!isFolder(item)) out.push(item); }); return out; }
  parentOf(id: string) { let found: Folder | undefined; walk(this.root, (node, parent) => { if (node.id === id) found = parent; }); return found; }
  /** The array holding a node: its parent's children, or the root. */
  private siblingsOf(id: string) { return this.parentOf(id)?.children ?? this.root; }
  /** Whether `id` is `ancestor` or inside it. */
  contains(ancestor: LayerNode, id: string) { let found = false; walk([ancestor], (node) => { if (node.id === id) found = true; }); return found; }
  /** The active layer or folder. */
  get activeNode() { return this.node(this.activeLayerId) ?? this.layers.at(-1); }
  /** The active layer; undefined while a folder is active (painting needs a layer). */
  get activeLayer(): Layer | undefined { const node = this.activeNode; return node && !isFolder(node) ? node : undefined; }
  get missingLayers() { return this.layers.filter((layer) => layer.missing); }
  /** Visible here and in every enclosing folder. */
  isShown(id: string): boolean { const node = this.node(id), parent = this.parentOf(id); return !!node && node.entry.visible && (!parent || this.isShown(parent.id)); }
  /** Locked here or in any enclosing folder. */
  isLocked(id: string): boolean { const node = this.node(id), parent = this.parentOf(id); return !!node && (node.entry.locked || (!!parent && this.isLocked(parent.id))); }
  get canUndo() { return this.history.canUndo && !this.stroke && !this.transform; }
  get canRedo() { return this.history.canRedo && !this.stroke && !this.transform; }
  get busy() { return !!this.stroke || !!this.transform; }
  layer(id: string) { return this.layers.find((layer) => layer.id === id); }
  effectsOf(node: LayerNode) { return node.previewEffects ?? node.entry.effects ?? []; }

  /** Resolve a brush reference; falls back to the built-in Krita basic presets. */
  brush(reference?: string, eraser = false): Brush {
    return (reference && this.brushes.get(reference)) || (eraser ? DEFAULT_ERASER : DEFAULT_BRUSH);
  }
  get currentBrush() { return this.brush(this.state.brush); }
  get currentEraser() { return this.brush(this.state.eraser, true); }
  get activeReference() { return this.references.find((reference) => reference.entry.id === this.state.reference) ?? this.references[0]; }
  brushSize(tool: ActiveTool) {
    if (isPaintTool(tool)) return this.paint(tool).size;
    return tool === 'eraser' ? this.state.eraserSize ?? this.currentEraser.size : this.state.brushSize ?? this.currentBrush.size;
  }
  /** Highlighter, line and shape settings. */
  paint(tool: PaintTool): PaintSettings { return { ...defaultPaint(tool), ...this.state.paints?.[tool] }; }
  setPaint(tool: PaintTool, patch: Partial<PaintSettings>) { this.setState({ paints: { ...this.state.paints, [tool]: { ...this.paint(tool), ...patch } } }); }
  /** A stroke color as drawn: `currentColor` is the ink. */
  resolveColor(color: string) { return color === INK ? this.ink : color; }
  /** Sample the displayed color of the active layer/folder or the composited document. Transparent pixels have no color. */
  sampleColor(x: number, y: number, source: ColorSampleSource = this.state.eyedropper ?? 'all') {
    const px = Math.floor(x), py = Math.floor(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return undefined;
    const rect = { x: px, y: py, width: 1, height: 1 }, node = this.activeNode;
    const data = source === 'layer' && node ? this.flattenNode(node, rect).data : this.flatten(rect).data;
    if (!data[3]) return undefined;
    return `#${[data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  }
  /** Sample and make that color current. Picking a color does not add it to recent drawing colors. */
  pickColor(x: number, y: number, source?: ColorSampleSource) {
    const color = this.sampleColor(x, y, source);
    if (color) this.setState({ color });
    return color;
  }
  /** Whether the active layer accepts this drawing tool. */
  canPaint(tool: ActiveTool) { return !isPaintTool(tool) || !!this.activeLayer; }
  /** Grow or shrink the canvas without an undo step (pages that extend as they are drawn on). */
  resizeCanvas(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.doc.config.width = width; this.doc.config.height = height;
    this.emit('layers');
  }

  // ---------------------------------------------------------------- state & brushes
  setState(patch: Partial<EditorState>) {
    Object.assign(this.doc.state, patch);
    this.emit('state');
  }
  /** Recent colors are colors that were drawn with: picking or previewing a color does not add one. */
  private useColor(color: string) {
    if (color === INK || this.state.recentColors[0] === color) return;
    this.state.recentColors = [color, ...this.state.recentColors.filter((item) => item !== color)].slice(0, 12);
    this.emit('state');
  }
  /** Register a brush. With `reference` in the palette it is persisted in the main file. */
  addBrush(reference: string, brush: Brush, inPalette = true) {
    this.brushes.set(reference, brush);
    if (inPalette && !this.doc.brushes.includes(reference)) this.doc.brushes.push(reference);
    this.emit('brushes', 'state');
  }
  removeBrush(reference: string) {
    this.doc.brushes = this.doc.brushes.filter((item) => item !== reference);
    this.emit('brushes', 'state');
  }
  setConfig(patch: Partial<VisualDocument['config']>) {
    Object.assign(this.doc.config, patch);
    this.history.configure({ frames: this.doc.config.history, bytes: this.doc.config.historyMb * 1024 * 1024 });
    this.emit('state');
  }

  // ---------------------------------------------------------------- references
  private referenceFileName(name = 'reference') {
    for (let i = 0; ; i++) {
      const file = `${this.base}.${slug(name)}${i ? `-${i + 1}` : ''}.png`;
      if (!this.names.has(file.toLowerCase())) { this.names.add(file.toLowerCase()); return file; }
    }
  }
  private nextReferenceId() {
    let id: string;
    do id = `ref-${(++referenceSequence).toString(36)}`; while (this.references.some((reference) => reference.entry.id === id));
    return id;
  }
  /** Add a cropped reference photograph and select it. */
  addReference(reference: NewReference) {
    const id = this.nextReferenceId();
    const entry: ReferenceEntry = { id, file: this.referenceFileName(reference.name), width: reference.width, height: reference.height,
      x: 0.68, y: 0.08, scale: 1, ...(reference.name ? { name: reference.name } : {}),
      ...(reference.source ? { source: reference.source } : {}), ...(reference.creator ? { creator: reference.creator } : {}),
      ...(reference.license ? { license: reference.license } : {}), ...(reference.landing ? { landing: reference.landing } : {}) };
    const asset: ReferenceAsset = { entry, blob: reference.blob, missing: false, version: 1, savedVersion: 0 };
    this.references.push(asset); this.state.reference = id; this.emit('references', 'state');
    return asset;
  }
  /** Replace the selected reference's pixels while keeping its position and id. A new image is shown whole. */
  replaceReference(id: string, reference: NewReference) {
    const asset = this.references.find((item) => item.entry.id === id);
    if (!asset) return undefined;
    const { view: _view, ...entry } = asset.entry;
    asset.entry = { ...entry, width: reference.width, height: reference.height,
      ...(reference.name ? { name: reference.name } : {}), ...(reference.source ? { source: reference.source } : {}),
      creator: reference.creator, license: reference.license, landing: reference.landing };
    asset.blob = reference.blob; asset.missing = false; asset.error = undefined; asset.version++;
    this.state.reference = id; this.emit('references', 'state');
    return asset;
  }
  /** Move, zoom or crop (`view`, never touching the image) a reference using normalized viewport coordinates. */
  updateReference(id: string, patch: Partial<Pick<ReferenceEntry, 'x' | 'y' | 'scale' | 'name' | 'view'>>) {
    const asset = this.references.find((item) => item.entry.id === id);
    if (!asset) return false;
    const { view: _view, ...entry } = asset.entry, view = 'view' in patch ? normalizeView(patch.view) : asset.entry.view;
    const { view: _patchView, ...rest } = patch;
    asset.entry = { ...entry, ...rest, ...(view ? { view } : {}),
      ...(patch.x === undefined ? {} : { x: Math.max(0, Math.min(1, patch.x)) }),
      ...(patch.y === undefined ? {} : { y: Math.max(0, Math.min(1, patch.y)) }),
      ...(patch.scale === undefined ? {} : { scale: Math.max(0.2, Math.min(8, patch.scale)) }) };
    // Dragged on every pointer move: only reference panes follow this, the drawing does not change.
    this.emit('references'); return true;
  }
  selectReference(id: string) {
    if (!this.references.some((reference) => reference.entry.id === id)) return false;
    this.state.reference = id; this.emit('references', 'state'); return true;
  }
  removeReference(id: string) {
    const index = this.references.findIndex((reference) => reference.entry.id === id);
    if (index < 0) return false;
    this.references.splice(index, 1);
    if (this.state.reference === id) this.state.reference = this.references[Math.min(index, this.references.length - 1)]?.entry.id;
    this.emit('references', 'state'); return true;
  }

  // ---------------------------------------------------------------- history
  private record(command: HistoryCommand | undefined, ...changes: EditorChange[]) {
    if (!command) return false;
    this.history.push(command); this.emit('history', ...changes);
    return true;
  }
  undo() { if (!this.canUndo) return false; this.selection = undefined; this.history.undo(); this.repairActive(); this.emit('history', 'content', 'layers', 'selection'); return true; }
  redo() { if (!this.canRedo) return false; this.selection = undefined; this.history.redo(); this.repairActive(); this.emit('history', 'content', 'layers', 'selection'); return true; }
  private repairActive() { if (!this.node(this.activeLayerId)) this.activeLayerId = this.layers.at(-1)?.id ?? ''; }

  // ---------------------------------------------------------------- strokes
  /** Begin painting at document coordinates. Returns false when the active layer cannot be edited. */
  beginStroke(x: number, y: number, pressure: number, tool: ActiveTool) {
    this.cancelStroke();
    const layer = this.activeLayer;
    if (!layer || layer.missing || this.isLocked(layer.id) || !this.isShown(layer.id)) return false;
    const guide = tool !== 'shape' && this.ruler ? new RulerGuide(this.ruler) : undefined;
    if (guide) [x, y] = guide.constrain(x, y, this.tipRadius(tool, pressure));
    if (isPaintTool(tool)) {
      const paint = this.paint(tool);
      const figure = tool === 'highlighter' ? undefined : { origin: [x, y] as [number, number], end: [x, y] as [number, number], filled: !!this.state.shapeFill && fillable(this.state.shape ?? 'rectangle') };
      if (layer.raster) {
        const clip = this.selection?.layerId === layer.id ? this.selection.clip : undefined;
        const limit = { x: 0, y: 0, width: this.width, height: this.height };
        const brush = defaultBrush({ size: paint.size, minSize: 1, sizePressure: false, opacity: paint.opacity, spacing: 0.05, smoothing: 0 });
        const color = this.resolveColor(paint.color), raster = new RasterStroke(layer.raster, brush, color, false, undefined, clip, limit);
        // A filled shape paints only its inside, from its first move.
        if (!figure?.filled) raster.add({ x, y, pressure: 1 });
        this.stroke = { layer, erase: false, raster, color: paint.color, guide, tool,
          figure: figure && { ...figure, raster: { brush, color, opacity: paint.opacity, clip, limit } } };
      } else if (layer.vector) {
        const stroke: VectorStroke = { id: strokeId(), points: [], color: paint.color, size: paint.size, minSize: 1, sizePressure: false, opacity: paint.opacity, pressureGamma: 1,
          ...(figure?.filled ? { fill: true, size: 0 } : {}) };
        appendPoint(stroke, x, y, 1);
        this.stroke = { layer, erase: false, vector: stroke, vectorBefore: layer.vector.strokes, figure, guide, tool };
        layer.vector.strokes = [...layer.vector.strokes, stroke]; layer.vector.touch();
      }
      this.emit('content');
      return true;
    }
    const brush = tool === 'eraser' ? this.currentEraser : this.currentBrush;
    const erase = tool === 'eraser' || brush.eraser, size = this.brushSize(tool);
    const clip = this.selection?.layerId === layer.id ? this.selection.clip : undefined;
    if (layer.raster) {
      const limit = { x: 0, y: 0, width: this.width, height: this.height };
      this.stroke = { layer, erase, guide, tool, raster: new RasterStroke(layer.raster, { ...brush, opacity: tool === 'brush' ? (this.state.brushOpacity ?? brush.opacity) : brush.opacity }, this.resolveColor(this.state.color), erase, size, clip, limit) };
      this.stroke.raster!.add({ x, y, pressure });
    } else if (layer.vector) {
      if (erase) {
        this.stroke = { layer, erase, erased: new Set(), vectorBefore: layer.vector.strokes, guide, tool };
        this.eraseVector(x, y, size / 2);
      } else {
        const stroke = newStroke(brush, this.state.color, size);
        stroke.opacity = this.state.brushOpacity ?? brush.opacity;
        appendPoint(stroke, x, y, pressure);
        this.stroke = { layer, erase, vector: stroke, vectorBefore: layer.vector.strokes, guide, tool };
        layer.vector.strokes = [...layer.vector.strokes, stroke]; layer.vector.touch();
      }
    }
    this.emit('content');
    return true;
  }
  /** `snap` keeps lines at 45° steps. */
  strokeTo(x: number, y: number, pressure: number, snap = false) {
    const stroke = this.stroke;
    if (!stroke) return;
    if (stroke.guide) [x, y] = stroke.guide.constrain(x, y, this.tipRadius(stroke.tool, pressure));
    if (stroke.figure) {
      const { origin, filled } = stroke.figure;
      let points = shapePoints(this.state.shape ?? 'rectangle', origin, [x, y], snap);
      // A filled shape is its inside: the closed outline, without the repeated first point.
      if (filled) points = points.slice(0, -1);
      stroke.figure.end = [x, y];
      if (stroke.vector) {
        stroke.vector.points = points.flatMap(([px, py]) => [px, py, 1]);
        stroke.layer.vector!.touch();
      } else if (stroke.raster && stroke.figure.raster) {
        const figure = stroke.figure.raster, surface = stroke.layer.raster!;
        stroke.raster.cancel(); figure.fill?.restore();
        stroke.raster = new RasterStroke(surface, figure.brush, figure.color, false, undefined, figure.clip, figure.limit);
        if (filled) {
          figure.fill = new TileRecorder(surface);
          const area = ringsMask([points], figure.limit);
          if (area) paintMask(surface, figure.fill, area, figure.color, figure.opacity, figure.clip);
        } else for (const [px, py] of points) stroke.raster.add({ x: px, y: py, pressure: 1 });
      }
    } else if (stroke.raster) stroke.raster.add({ x, y, pressure });
    else if (stroke.erased) this.eraseVector(x, y, this.brushSize('eraser') / 2);
    else if (stroke.vector) { appendPoint(stroke.vector, x, y, pressure); stroke.layer.vector!.touch(); }
    this.emit('content');
  }
  private eraseVector(x: number, y: number, radius: number) {
    const stroke = this.stroke!, vector = stroke.layer.vector!;
    const hit = vector.strokes.filter((item) => hitsStroke(item, x, y, radius));
    if (!hit.length) return;
    for (const item of hit) stroke.erased!.add(item.id);
    vector.strokes = vector.strokes.filter((item) => !stroke.erased!.has(item.id)); vector.touch();
  }
  endStroke() {
    const stroke = this.stroke;
    if (!stroke) return false;
    this.stroke = undefined;
    // A shape needs an area; a click with the shape tool draws nothing.
    if (stroke.figure && (this.state.shape ?? 'rectangle') !== 'line') {
      const [x, y] = stroke.figure.origin, [endX, endY] = stroke.figure.end;
      if (Math.abs(endX - x) < 1 && Math.abs(endY - y) < 1) {
        if (stroke.raster) { stroke.raster.cancel(); stroke.figure.raster?.fill?.restore(); }
        else { stroke.layer.vector!.strokes = stroke.vectorBefore!; stroke.layer.vector!.touch(); }
        this.emit('content');
        return false;
      }
    }
    let recorded: boolean;
    if (stroke.raster) {
      const fill = stroke.figure?.raster?.fill?.command('fill shape'), outline = stroke.raster.finish();
      recorded = this.record(fill && outline ? compound('add shape', [fill, outline]) : fill ?? outline, 'content');
    } else {
      const vector = stroke.layer.vector!;
      if (stroke.erased && !stroke.erased.size) return false;
      // A finished freehand stroke keeps only the samples its shape needs; lines and shapes are already minimal.
      const after = stroke.vector && !stroke.figure ? vector.strokes.map((item) => item === stroke.vector ? simplifyStroke(item, this.compression) : item) : vector.strokes;
      vector.strokes = stroke.vectorBefore!;
      recorded = this.record(replaceStrokes(vector, after, stroke.erased ? 'erase strokes' : 'add stroke'), 'content');
    }
    if (recorded && !stroke.erase) this.useColor(stroke.vector?.color ?? stroke.color ?? this.state.color);
    return recorded;
  }
  cancelStroke() {
    const stroke = this.stroke;
    if (!stroke) return;
    this.stroke = undefined;
    if (stroke.raster) { stroke.raster.cancel(); stroke.figure?.raster?.fill?.restore(); }
    else { stroke.layer.vector!.strokes = stroke.vectorBefore!; stroke.layer.vector!.touch(); }
    this.emit('content');
  }
  /** How far the tool's ink reaches from the pen at this pressure: what rests against the ruler's edge. */
  tipRadius(tool: ActiveTool, pressure = 1) {
    if (isPaintTool(tool)) return this.paint(tool).size / 2;
    const brush = tool === 'eraser' ? this.currentEraser : this.currentBrush;
    if (tool === 'eraser' && this.activeLayer?.vector) return this.brushSize('eraser') / 2;
    return dabParams(brush, pressure, this.brushSize(tool)).radius;
  }

  // ---------------------------------------------------------------- paint bucket
  /**
   * Fill the area around (x, y) whose color is alike, on the active layer, in `color` (by default the current
   * color) at `opacity` (by default the brush's). The area is read from `image`, by default the whole picture as
   * shown, so lines on any layer bound it. On a raster layer the fill reaches a little under the soft edges of the
   * lines around it, inside the selection if there is one. On a vector layer it becomes a filled outline below the
   * strokes around it; an area that runs off the canvas is `open` there and is not filled. One undo step.
   */
  fillAt(x: number, y: number, options: { image?: RGBAImage; color?: string; opacity?: number; tolerance?: number } = {}): 'filled' | 'nothing' | 'open' | 'locked' {
    const layer = this.activeLayer, px = Math.floor(x), py = Math.floor(y), { width, height } = this;
    if (!layer || layer.missing || this.isLocked(layer.id) || !this.isShown(layer.id) || this.busy) return 'locked';
    if (px < 0 || py < 0 || px >= width || py >= height) return 'nothing';
    const clip = this.selection?.layerId === layer.id ? this.selection.clip : undefined;
    if (clip && !insideClip(clip, px, py)) return 'nothing';
    const image = options.image ?? this.flatten(), color = options.color ?? this.state.color;
    const opacity = options.opacity ?? this.state.brushOpacity ?? this.currentBrush.opacity;
    const { mask, open, area } = matchArea(image, px, py, { tolerance: options.tolerance });
    if (!area) return 'nothing';
    let recorded = false;
    if (layer.raster) {
      // The area itself, painted over; and a rim around it, painted under what is there.
      const reach = Math.max(1, Math.round(Math.max(width, height) / 1400)), grown = growMask(mask, image.width, image.height, reach);
      const full = new Uint8Array(grown.length);
      for (let i = 0; i < grown.length; i++) full[i] = mask[i] ? 255 : grown[i] ? 1 : 0;
      const recorder = new TileRecorder(layer.raster);
      if (!paintMask(layer.raster, recorder, { rect: { x: 0, y: 0, width: image.width, height: image.height }, mask: full }, this.resolveColor(color), opacity, clip, true)) return 'nothing';
      recorded = this.record(recorder.command('fill'), 'content');
    } else if (layer.vector) {
      if (open) return 'open';
      const points: number[] = [], breaks: number[] = [];
      for (const ring of traceMask(growMask(mask, image.width, image.height, 2), image.width, image.height)) {
        if (points.length) breaks.push(points.length / 3);
        for (const [rx, ry] of ring) points.push(Math.round(rx * 10) / 10, Math.round(ry * 10) / 10, 1);
      }
      if (!points.length) return 'nothing';
      const vector = layer.vector, strokes = vector.strokes;
      const fill: VectorStroke = { id: strokeId(), points, ...(breaks.length ? { breaks } : {}), fill: true, color, size: 0, minSize: 0, sizePressure: false, opacity, pressureGamma: 1 };
      // Over the fill that was there, but under the lines around it.
      const under = strokes.findLastIndex((stroke) => stroke.fill && fillContains(stroke, x, y));
      recorded = this.record(replaceStrokes(vector, [...strokes.slice(0, under + 1), fill, ...strokes.slice(under + 1)], 'fill'), 'content');
    }
    if (!recorded) return 'nothing';
    this.useColor(color);
    return 'filled';
  }

  // ---------------------------------------------------------------- selection
  /** Lasso-select on the active layer (pixels for raster, whole strokes for vector). */
  lasso(path: [number, number][]) {
    const layer = this.activeLayer, folder = this.activeNode;
    this.selection = undefined;
    if (!layer && folder && isFolder(folder) && path.length >= 3) {
      // A folder's lasso is a region: transforming it moves that region of every layer inside.
      const clip = polygonMask(path, { x: 0, y: 0, width: this.width, height: this.height });
      if (clip) this.selection = { layerId: folder.id, path, rect: clip.rect };
      this.emit('selection');
      return this.selection;
    }
    if (!layer || layer.missing || path.length < 3) { this.emit('selection'); return undefined; }
    if (layer.raster) {
      const clip = polygonMask(path, { x: 0, y: 0, width: this.width, height: this.height });
      if (clip) this.selection = { layerId: layer.id, path, rect: clip.rect, clip };
    } else if (layer.vector) {
      // Only strokes entirely inside the lasso are selected.
      const ids = new Set(layer.vector.strokes.filter((stroke) => strokeInPolygon(stroke, path)).map((stroke) => stroke.id));
      if (ids.size) {
        const rect = layer.vector.strokes.filter((stroke) => ids.has(stroke.id)).map(strokeBounds).reduce((a, b) => unite(a, b));
        this.selection = { layerId: layer.id, path, rect, strokeIds: ids };
      }
    }
    this.emit('selection');
    return this.selection;
  }
  deselect() { this.cancelTransform(); this.selection = undefined; this.emit('selection'); }
  /** Delete the selected pixels or strokes. */
  clearSelection() {
    const selection = this.selection, scope = selection && this.node(selection.layerId), layer = selection && this.layer(selection.layerId);
    if (!selection || !scope || this.busy) return false;
    this.selection = undefined;
    if (isFolder(scope)) {
      const commands: HistoryCommand[] = [];
      for (const item of this.layersIn(scope)) {
        if (item.missing || this.isLocked(item.id) || !this.isShown(item.id)) continue;
        if (item.raster) { const clip = polygonMask(selection.path); const command = clip && clearMasked(item.raster, clip).command('clear selection'); if (command) commands.push(command); }
        else if (item.vector) {
          const inside = (stroke: VectorStroke) => strokeInPolygon(stroke, selection.path);
          if (item.vector.strokes.some(inside)) commands.push(replaceStrokes(item.vector, item.vector.strokes.filter((stroke) => !inside(stroke)), 'delete strokes'));
        }
      }
      if (!commands.length) { this.emit('selection'); return false; }
      return this.record(compound('clear selection', commands), 'content', 'selection');
    }
    if (!layer) return false;
    if (layer.raster && selection.clip) return this.record(clearMasked(layer.raster, selection.clip).command('clear selection'), 'content', 'selection');
    if (layer.vector && selection.strokeIds) return this.record(replaceStrokes(layer.vector, layer.vector.strokes.filter((stroke) => !selection.strokeIds!.has(stroke.id)), 'delete strokes'), 'content', 'selection');
    return false;
  }
  // ---------------------------------------------------------------- transform
  /**
   * Begin a transform session. With a lasso selection only the selected pixels (raster) or the strokes
   * fully inside it (vector) move; otherwise whole layers do. `allLayers` applies it to every editable
   * layer instead of just the active one. The session's quad is edited freely (move, corner stretch/shear,
   * edge scale, rotate, scale) and committed as one undo step.
   */
  beginTransformSession(allLayers = false) {
    if (this.busy) return false;
    const selection = this.selection;
    // A folder (or the root) transforms every editable layer inside it, as one session.
    const scope = allLayers ? this.top : (selection && this.node(selection.layerId)) ?? this.activeNode;
    const layers = !scope ? [] : isFolder(scope) ? this.layersIn(scope).filter((layer) => !layer.missing && !this.isLocked(layer.id) && this.isShown(layer.id))
      : [scope].filter((layer) => !layer.missing && !this.isLocked(layer.id));
    const targets: TransformTarget[] = [];
    let from: Rect | undefined;
    for (const layer of layers) {
      if (layer.raster) {
        let clip: ClipMask | undefined;
        if (selection?.clip && layer.id === selection.layerId) clip = selection.clip;
        else if (selection) clip = polygonMask(selection.path);
        else {
          const bounds = layer.raster.bounds();
          if (bounds) clip = { rect: bounds, mask: new Uint8Array(bounds.width * bounds.height).fill(255) };
        }
        if (!clip) continue;
        const image = extractMasked(layer.raster, clip);
        if (!image.data.some((value, index) => index % 4 === 3 && value > 0)) continue;
        const recorder = clearMasked(layer.raster, clip);
        targets.push({ layer, rect: clip.rect, image, recorder });
        from = unionRect(from, clip.rect);
      } else if (layer.vector) {
        const before = layer.vector.strokes;
        const inside = (stroke: VectorStroke) => !selection || !stroke.points.length || strokeInPolygon(stroke, selection.path);
        const strokes = before.filter(inside);
        if (!strokes.length) continue;
        const rect = strokes.map(strokeBounds).reduce((a, b) => unite(a, b));
        targets.push({ layer, rect, strokes, before, others: before.filter((stroke) => !inside(stroke)) });
        from = unionRect(from, rect);
      }
    }
    if (!targets.length || !from) return false;
    this.transform = { from, quad: rectQuad(from), targets, allLayers, version: 0 };
    this.emit('selection', 'content');
    return true;
  }
  /** Replace the session's corner quad. Self-intersecting quads are rejected. */
  setTransformQuad(quad: Quad) {
    const session = this.transform;
    if (!session || !isConvex(quad)) return false;
    session.quad = quad.map((p) => [p[0], p[1]]) as Quad; session.version++;
    const matrix = rectToQuad(session.from, session.quad), scale = Math.sqrt(Math.abs(quadArea(session.quad) / Math.max(1e-9, session.from.width * session.from.height)));
    for (const target of session.targets) {
      if (!target.strokes || !target.layer.vector) continue;
      target.layer.vector.strokes = [...target.others!, ...target.strokes.map((stroke) => mapStroke(stroke, matrix, scale))];
      target.layer.vector.touch();
    }
    this.emit('selection', 'content');
    return true;
  }
  /** True when transformed content would extend past the canvas edges. */
  transformOutsideCanvas() {
    const session = this.transform;
    if (!session) return false;
    // Turning there and back leaves rounding errors, which are not outside.
    const by = 1e-3;
    return session.quad.some(([x, y]) => x < -by || y < -by || x > this.width + by || y > this.height + by);
  }
  /** Commit as one undoable step. `keepOutside: false` crops transformed content to the canvas. */
  commitTransformSession(keepOutside = true) {
    const session = this.transform;
    if (!session) return false;
    this.transform = undefined;
    const canvas = { x: 0, y: 0, width: this.width, height: this.height };
    const commands: HistoryCommand[] = [];
    const matrix = rectToQuad(session.from, session.quad), scale = Math.sqrt(Math.abs(quadArea(session.quad) / Math.max(1e-9, session.from.width * session.from.height)));
    for (const target of session.targets) {
      if (target.image && target.recorder && target.layer.raster) {
        const warped = warpImage(target.image, target.rect, targetQuad(matrix, target.rect), keepOutside ? undefined : canvas);
        if (warped) stampImage(target.layer.raster, warped.image, warped.rect, target.recorder);
        const command = target.recorder.command('transform');
        if (command) commands.push(command);
      } else if (target.strokes && target.layer.vector) {
        const vector = target.layer.vector;
        let moved = target.strokes.map((stroke) => mapStroke(stroke, matrix, scale));
        if (!keepOutside) moved = moved.filter((stroke) => intersects(strokeBounds(stroke), canvas));
        vector.strokes = target.before!;
        commands.push(replaceStrokes(vector, [...target.others!, ...moved], 'transform strokes'));
      }
    }
    this.selection = undefined;
    if (!commands.length) { this.emit('selection', 'content'); return false; }
    return this.record(compound('transform', commands), 'content', 'selection');
  }
  cancelTransformSession() {
    const session = this.transform;
    if (!session) return;
    this.transform = undefined;
    for (const target of session.targets) {
      target.recorder?.restore();
      if (target.before && target.layer.vector) { target.layer.vector.strokes = target.before; target.layer.vector.touch(); }
    }
    this.emit('selection', 'content');
  }
  /** Target corner quad for a sub-rectangle of the session (used to warp each layer's pixels). */
  transformQuadFor(rect: Rect): Quad | undefined {
    const session = this.transform;
    return session && targetQuad(rectToQuad(session.from, session.quad), rect);
  }

  // Rectangle move/resize of the lasso selection, expressed as a transform session.
  /** Lift the selection so it can be moved/resized; preview via `transform`. */
  beginTransform() { return !!this.selection && this.beginTransformSession(false); }
  setTransform(box: Rect) { this.setTransformQuad(rectQuad({ ...box, width: Math.max(1, box.width), height: Math.max(1, box.height) })); }
  commitTransform() { return this.commitTransformSession(true); }
  cancelTransform() { this.cancelTransformSession(); }
  /** Bounding box of the transformed content while a session is active. */
  get floating() { const session = this.transform; return session ? { from: session.from, box: quadBounds(session.quad) } : undefined; }

  // ---------------------------------------------------------------- layers
  /** A filename for a new layer asset, unique among known files. */
  private layerFileName(kind: LayerKind, name: string): string {
    const extension = kind === 'raster' ? '.png' : '.svg';
    for (let i = 0; ; i++) {
      const file = `${this.base}.${slug(name)}${i ? `-${i + 1}` : ''}${extension}`;
      if (!this.names.has(file.toLowerCase())) { this.names.add(file.toLowerCase()); return file; }
    }
  }
  /**
   * Fold or unfold a folder in layer pickers. Saved with the document (so it reopens the same way)
   * but not an undo step: it changes how the list looks, not the image.
   */
  setFolded(id: string, folded: boolean) {
    const node = this.node(id);
    if (!node || !isFolder(node) || !!node.entry.folded === folded) return false;
    const entry: FolderEntry = { ...node.entry, folded };
    if (!folded) delete entry.folded;
    node.entry = entry;
    this.emit('layers', 'state');
    return true;
  }
  /** Insert a node just above the active node, in the same folder (at the top when the root is active). */
  private insertAboveActive(node: LayerNode) {
    const active = this.node(this.activeLayerId), siblings = active ? this.siblingsOf(active.id) : this.root;
    const index = active ? siblings.indexOf(active) : -1;
    siblings.splice(index < 0 ? siblings.length : index + 1, 0, node);
    this.activeLayerId = node.id;
  }
  private addLayerInternal(kind: LayerKind, name: string) {
    name = cleanName(name) ?? (kind === 'raster' ? 'layer' : 'ink');
    const layer: Layer = { id: layerId(), missing: false, savedVersion: -1,
      entry: { kind, file: this.layerFileName(kind, name), x: 0, y: 0, name, visible: true, opacity: 1, locked: false },
      raster: kind === 'raster' ? new TiledSurface() : undefined, vector: kind === 'vector' ? new VectorLayerData() : undefined };
    this.insertAboveActive(layer);
    return layer;
  }
  private newFolder(children: LayerNode[] = []): Folder {
    const names = new Set(this.nodes.filter(isFolder).map((folder) => folder.entry.name));
    let n = 1; while (names.has(`folder ${n}`)) n++;
    return { id: layerId(), entry: { kind: 'folder', name: `folder ${n}`, visible: true, opacity: 1, locked: false }, children };
  }
  private snapshot(): TreeSnapshot {
    const nodes: TreeSnapshot['nodes'] = new Map();
    walk(this.root, (node) => nodes.set(node, { entry: { ...node.entry }, children: isFolder(node) ? [...node.children] : undefined }));
    return { root: [...this.root], nodes, active: this.activeLayerId };
  }
  private restore(snapshot: TreeSnapshot) {
    this.root = [...snapshot.root];
    for (const [node, saved] of snapshot.nodes) {
      node.entry = { ...saved.entry } as never;
      if (saved.children) (node as Folder).children = [...saved.children];
    }
    this.activeLayerId = snapshot.active;
  }
  /** Run a structure or property change as one undo step. */
  private changeLayers(label: string, change: () => void, active?: string) {
    const before = this.snapshot();
    change();
    if (active) this.activeLayerId = active;
    const after = this.snapshot();
    this.record({ label, bytes: 256, undo: () => this.restore(before), redo: () => this.restore(after) }, 'layers', 'content');
  }
  addLayer(kind: LayerKind, name = `${kind === 'raster' ? 'Layer' : 'Ink'} ${this.layers.length + 1}`) {
    if (this.nodes.length >= MAX_LAYERS || this.busy) return undefined;
    let layer: Layer | undefined;
    this.deselect();
    this.changeLayers(`add ${kind} layer`, () => { layer = this.addLayerInternal(kind, name); });
    return layer;
  }
  /** An empty folder just above the active node. */
  addFolder() {
    if (this.nodes.length >= MAX_LAYERS || this.busy) return undefined;
    const folder = this.newFolder();
    this.deselect();
    this.changeLayers('add folder', () => this.insertAboveActive(folder));
    return folder;
  }
  /** Delete a layer or a folder with everything in it. At least one layer always remains. */
  removeLayer(id = this.activeLayerId) {
    const node = this.node(id);
    if (!node || id === ROOT_ID || this.busy || this.layers.every((layer) => this.contains(node, layer.id))) return false;
    const siblings = this.siblingsOf(id), index = siblings.indexOf(node), parent = this.parentOf(id);
    this.deselect();
    this.changeLayers('delete layer', () => {
      siblings.splice(index, 1);
      this.activeLayerId = (siblings[index - 1] ?? siblings[index] ?? parent ?? this.layers.at(-1))?.id ?? '';
    });
    return true;
  }
  /** Move toward the top (+1) or bottom (-1) of its folder. */
  moveLayer(id: string, direction: 1 | -1) {
    const node = this.node(id);
    if (!node || id === ROOT_ID || this.busy) return false;
    const siblings = this.siblingsOf(id), index = siblings.indexOf(node), target = index + direction;
    if (target < 0 || target >= siblings.length) return false;
    this.changeLayers('reorder layer', () => { [siblings[index], siblings[target]] = [siblings[target], siblings[index]]; });
    return true;
  }
  /** Put a node in a new folder that takes its place. */
  enfolder(id: string) {
    const node = this.node(id);
    if (!node || id === ROOT_ID || this.busy || this.nodes.length >= MAX_LAYERS) return undefined;
    const folder = this.newFolder([node]);
    this.changeLayers('put in folder', () => { const siblings = this.siblingsOf(id); siblings[siblings.indexOf(node)] = folder; });
    return folder;
  }
  /** Move a node out of its folder, just above that folder. */
  defolder(id: string) {
    const node = this.node(id), parent = this.parentOf(id);
    if (!node || !parent || this.busy) return false;
    this.changeLayers('move out of folder', () => {
      const outer = this.siblingsOf(parent.id);
      parent.children = parent.children.filter((child) => child !== node);
      outer.splice(outer.indexOf(parent) + 1, 0, node);
    });
    return true;
  }
  /**
   * Move a node to a new parent: the top of a folder, or the top of the root when `targetId` is undefined.
   * When the target is a layer, a new folder takes the target's place holding both; `first` says which
   * of the two is listed first (drawn on top).
   */
  relocate(id: string, targetId: string | undefined, first: 'target' | 'moved' = 'target') {
    const node = this.node(id), target = targetId === undefined ? undefined : this.node(targetId);
    if (!node || id === ROOT_ID || this.busy || (targetId !== undefined && !target) || (target && this.contains(node, target.id))) return false;
    if (target && !isFolder(target) && this.nodes.length >= MAX_LAYERS) return false;
    this.changeLayers('relocate layer', () => {
      const from = this.siblingsOf(id);
      from.splice(from.indexOf(node), 1);
      if (!target) this.root.push(node);
      else if (isFolder(target)) target.children.push(node);
      else {
        const siblings = this.siblingsOf(target.id);
        siblings[siblings.indexOf(target)] = this.newFolder(first === 'target' ? [node, target] : [target, node]);
      }
    });
    return true;
  }
  /** Change a layer's or folder's properties as one undo step. */
  updateLayer(id: string, patch: NodePatch) {
    const node = this.node(id);
    if (!node || id === ROOT_ID || this.busy) return false;
    this.changeLayers('layer properties', () => {
      const entry = { ...node.entry, ...patch };
      if ('name' in patch) entry.name = cleanName(patch.name);
      if (!entry.name) delete entry.name;
      if (entry.blend === 'normal') delete entry.blend;
      if (!entry.effects?.length) delete entry.effects;
      node.entry = entry as never;
    });
    return true;
  }
  /**
   * Turn a vector layer into a raster layer of the same look, as one undo step: its strokes are painted with
   * the raster brush engine (as flattening and export draw them), and its name, visibility, opacity, blend,
   * lock and effects are kept. Returns the new layer.
   */
  rasterizeLayer(id = this.activeLayerId) {
    const layer = this.layer(id);
    if (!layer?.vector || layer.missing || this.busy) return undefined;
    const bounds = layer.vector.bounds(), canvas = { x: 0, y: 0, width: this.width, height: this.height };
    const area = bounds ? unionRect(canvas, { x: Math.floor(bounds.x), y: Math.floor(bounds.y), width: Math.ceil(bounds.width) + 2, height: Math.ceil(bounds.height) + 2 })! : canvas;
    const raster = new TiledSurface();
    if (bounds) { raster.write(area.x, area.y, this.layerPixels(layer, area)); raster.prune(); }
    const { file: _file, ...entry } = layer.entry;
    const result: Layer = { id: layerId(), missing: false, savedVersion: -1, raster,
      entry: { ...entry, kind: 'raster', file: this.layerFileName('raster', entry.name ?? 'layer'), x: 0, y: 0 } };
    this.deselect();
    this.changeLayers('convert to raster', () => {
      const siblings = this.siblingsOf(id);
      siblings[siblings.indexOf(layer)] = result;
    }, result.id);
    return result;
  }
  // ---------------------------------------------------------------- effects
  /** Show effects on a layer or folder while they are edited; no effects ends the preview. */
  previewEffects(id: string, effects?: LayerEffect[]) {
    const node = this.node(id);
    if (!node) return false;
    node.previewEffects = effects;
    this.emit('content');
    return true;
  }
  /** Write one effect into a raster layer's pixels as one undo step (flat image formats, which cannot keep live effects). */
  applyEffect(id: string, effect: LayerEffect) {
    const layer = this.layer(id), raster = layer?.raster, bounds = raster?.bounds();
    if (!layer || !raster || layer.missing || this.busy) return false;
    layer.previewEffects = undefined;
    if (!bounds) { this.emit('content'); return false; }
    const rect = expandRect(bounds, effectMargin(effect)), image = applyLayerEffect(raster.read(rect), effect);
    const recorder = new TileRecorder(raster);
    recorder.captureRect(rect);
    raster.write(rect.x, rect.y, image);
    const applied = this.record(recorder.command(`${effect.kind} effect`), 'content');
    if (!applied) this.emit('content');
    return applied;
  }
  setActiveLayer(id: string) { if (this.node(id) && !this.busy) { this.deselect(); this.activeLayerId = id; this.emit('layers', 'state'); } }

  // ---------------------------------------------------------------- persistence
  serialize(compact = false) {
    const toDoc = (nodes: LayerNode[]): DocNode[] => nodes.map((node) => isFolder(node) ? { ...node.entry, children: toDoc(node.children) } : node.entry);
    this.doc.layers = toDoc(this.root);
    this.doc.references = this.references.map((reference) => reference.entry);
    this.doc.state.layer = Math.max(0, this.nodes.findIndex((node) => node.id === this.activeLayerId));
    return serializeDocument(this.doc, { compact });
  }
  layerVersion(layer: Layer) { return layer.raster?.version ?? layer.vector?.version ?? 0; }
  isLayerDirty(layer: Layer) { return !layer.missing && this.layerVersion(layer) !== layer.savedVersion; }
  private signature() {
    return this.persistState ? this.serialize() : JSON.stringify(this.nodes.map((node) => [node.id, node.entry, isFolder(node) ? node.children.map((child) => child.id) : []]));
  }
  get dirty() { return this.layers.some((layer) => this.isLayerDirty(layer)) || this.references.some((reference) => reference.version !== reference.savedVersion) || this.signature() !== this.savedSignature; }

  /**
   * Produce the main text plus every changed layer file. Raster layers are cropped to their content,
   * and their offsets recorded in the main file. Call `markSaved(result)` once the host has written them.
   */
  async save(): Promise<SaveResult & { versions: Map<string, number> }> {
    if (this.stroke) this.endStroke();
    if (this.transform) this.commitTransformSession(true);
    const files: SavedFile[] = [], versions = new Map<string, number>();
    // Raster layers are encoded in parallel off the main thread; each is read now, so later edits do not leak in.
    const encoded: Promise<void>[] = [];
    for (const layer of this.layers) {
      if (!this.isLayerDirty(layer)) continue;
      versions.set(layer.id, this.layerVersion(layer));
      if (layer.raster) {
        const raster = layer.raster, bounds = raster.bounds() ?? { x: 0, y: 0, width: 1, height: 1 }, file: SavedFile = { name: layer.entry.file, kind: 'raster', data: '' };
        layer.entry = { ...layer.entry, x: bounds.x, y: bounds.y };
        const snapshot = raster.read(bounds);
        let first = true;
        files.push(file);
        encoded.push(encodePngOffThread(() => { if (first) { first = false; return snapshot; } return raster.read(bounds); }).then((data) => { file.data = data; }));
      } else if (layer.vector) {
        layer.entry = { ...layer.entry, x: 0, y: 0 };
        files.push({ name: layer.entry.file, kind: 'vector', data: serializeVector(layer.vector, this.width, this.height, this.compression) });
      }
    }
    await Promise.all(encoded);
    for (const reference of this.references) {
      if (!reference.blob || reference.version === reference.savedVersion) continue;
      versions.set(reference.entry.id, reference.version);
      files.push({ name: reference.entry.file, kind: 'reference', data: new Uint8Array(await reference.blob.arrayBuffer()) });
    }
    return { main: this.serialize(), files, versions };
  }
  /**
   * Every file of the document, for copying it elsewhere (a zip of its page folder): the main text
   * plus each layer file, raster layers cropped to their content. Nothing is marked saved.
   */
  async exportFiles(): Promise<SaveResult> {
    const files: SavedFile[] = [], offsets = new Map<Layer, { x: number; y: number }>();
    for (const layer of this.layers) {
      if (layer.missing) continue;
      if (layer.raster) {
        const bounds = layer.raster.bounds() ?? { x: 0, y: 0, width: 1, height: 1 };
        offsets.set(layer, { x: bounds.x, y: bounds.y });
        const raster = layer.raster;
        files.push({ name: layer.entry.file, kind: 'raster', data: await encodePngOffThread(() => raster.read(bounds)) });
      } else if (layer.vector) {
        offsets.set(layer, { x: 0, y: 0 });
        files.push({ name: layer.entry.file, kind: 'vector', data: serializeVector(layer.vector, this.width, this.height, this.compression) });
      }
    }
    for (const reference of this.references) if (reference.blob && !reference.missing)
      files.push({ name: reference.entry.file, kind: 'reference', data: new Uint8Array(await reference.blob.arrayBuffer()) });
    const toDoc = (nodes: LayerNode[]): DocNode[] => nodes.map((node) => isFolder(node) ? { ...node.entry, children: toDoc(node.children) } : { ...node.entry, ...offsets.get(node) });
    const main = serializeDocument({ ...this.doc, references: this.references.map((reference) => reference.entry), layers: toDoc(this.root), state: { ...this.doc.state, layer: Math.max(0, this.nodes.findIndex((node) => node.id === this.activeLayerId)) } });
    return { main, files };
  }
  markSaved(result: { main: string; versions: Map<string, number> }) {
    for (const layer of this.layers) { const version = result.versions.get(layer.id); if (version !== undefined) layer.savedVersion = version; }
    for (const reference of this.references) { const version = result.versions.get(reference.entry.id); if (version !== undefined) reference.savedVersion = version; }
    this.savedSignature = this.persistState ? result.main : this.signature();
    this.emit('references', 'state');
  }

  // ---------------------------------------------------------------- flattening
  /** Rasterize a layer into the given rectangle (vector strokes are rendered with the raster brush engine). */
  layerPixels(layer: Layer, rect: Rect = { x: 0, y: 0, width: this.width, height: this.height }): RGBAImage {
    if (layer.raster) return layer.raster.read(rect);
    const surface = new TiledSurface();
    for (const stroke of layer.vector?.strokes ?? []) {
      if (stroke.fill) {
        const area = ringsMask(fillRings(stroke), rect);
        if (area) paintMask(surface, new TileRecorder(surface), area, this.resolveColor(stroke.color), stroke.opacity);
        continue;
      }
      const painter = new RasterStroke(surface, defaultBrush({ size: stroke.size, minSize: stroke.minSize, sizePressure: stroke.sizePressure, pressureGamma: stroke.pressureGamma, opacity: stroke.opacity, spacing: 0.05 }), this.resolveColor(stroke.color), false, undefined, undefined, rect);
      for (let i = 0; i < stroke.points.length; i += 3) painter.add({ x: stroke.points[i], y: stroke.points[i + 1], pressure: stroke.points[i + 2] });
      painter.finish();
    }
    return surface.read(rect);
  }
  /** Composite the visible tree (straight alpha) — for export, thumbnails and flat image formats. */
  flatten(rect: Rect = { x: 0, y: 0, width: this.width, height: this.height }, background?: string): RGBAImage {
    const out = new Uint8ClampedArray(rect.width * rect.height * 4);
    if (background) { const [r, g, b] = parseColor(background); for (let i = 0; i < out.length; i += 4) { out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255; } }
    this.composeNodes(this.root, rect, out);
    return { width: rect.width, height: rect.height, data: out };
  }
  /** One layer or folder on its own (its effects and opacity, not its blend mode), for exporting part of a document. */
  flattenNode(node: LayerNode, rect: Rect = { x: 0, y: 0, width: this.width, height: this.height }, background?: string): RGBAImage {
    if (node === this.top) return this.flatten(rect, background);
    const out = new Uint8ClampedArray(rect.width * rect.height * 4);
    if (background) { const [r, g, b] = parseColor(background); for (let i = 0; i < out.length; i += 4) { out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255; } }
    if (node.entry.visible && (isFolder(node) || !node.missing)) blendPixels(out, this.nodePixels(node, rect), 'normal', node.entry.opacity);
    return { width: rect.width, height: rect.height, data: out };
  }
  /**
   * The tree as a layer stack for layered formats (OpenRaster). Layers and folders keep their name,
   * visibility, opacity and blend mode; live effects cannot be stored there, so a layer is exported
   * with its effects applied, and a folder with effects becomes one layer of its composite.
   */
  exportStack(nodes: LayerNode[] = this.root): ExportNode[] {
    return nodes.flatMap((node): ExportNode[] => {
      if (!isFolder(node) && node.missing) return [];
      const props = { name: node.entry.name ?? (isFolder(node) ? 'folder' : 'layer'), visible: node.entry.visible, opacity: node.entry.opacity, blend: node.entry.blend ?? 'normal' as BlendMode };
      if (isFolder(node) && !this.effectsOf(node).length) return [{ ...props, children: this.exportStack(node.children) }];
      const rect = this.nodeBounds(node) ?? { x: 0, y: 0, width: 1, height: 1 };
      return [{ ...props, x: rect.x, y: rect.y, image: { width: rect.width, height: rect.height, data: this.nodePixels(node, rect) } }];
    });
  }
  /** Blend nodes, bottom to top, onto `out` (covering `rect`). */
  private composeNodes(nodes: LayerNode[], rect: Rect, out: Uint8ClampedArray) {
    for (const node of nodes) {
      if (!node.entry.visible || node.entry.opacity <= 0 || (!isFolder(node) && node.missing)) continue;
      blendPixels(out, this.nodePixels(node, rect), node.entry.blend, node.entry.opacity);
    }
  }
  /** A node as drawn (effects applied, folder composited) inside `rect`, before its own opacity and blend. */
  private nodePixels(node: LayerNode, rect: Rect): Uint8ClampedArray {
    if (this.effectsOf(node).length) {
      const result = this.effectImage(node);
      return result ? crop(result, rect) : new Uint8ClampedArray(rect.width * rect.height * 4);
    }
    if (!isFolder(node)) return this.layerPixels(node, rect).data;
    const out = new Uint8ClampedArray(rect.width * rect.height * 4);
    this.composeNodes(node.children, rect, out);
    return out;
  }
  /** Bounds of a node's drawn content, effects included; undefined when empty. */
  nodeBounds(node: LayerNode): Rect | undefined {
    let bounds: Rect | undefined;
    if (isFolder(node)) { for (const child of node.children) if (child.entry.visible) bounds = unionRect(bounds, this.nodeBounds(child)); }
    else if (node.raster) bounds = node.raster.bounds();
    else if (node.vector?.strokes.length) bounds = node.vector.strokes.map(strokeBounds).reduce((a, b) => unite(a, b));
    if (!bounds) return undefined;
    const margin = this.effectsOf(node).reduce((sum, effect) => sum + effectMargin(effect), 0);
    return margin ? expandRect(bounds, margin) : bounds;
  }
  /** What a node's effects depend on, so cached results are reused until something changes. */
  private nodeKey(node: LayerNode): string {
    const own = `${node.id}:${JSON.stringify(node.entry)}:${JSON.stringify(node.previewEffects ?? null)}`;
    return isFolder(node) ? `${own}[${node.children.map((child) => this.nodeKey(child)).join(',')}]` : `${own}:${this.layerVersion(node)}`;
  }
  /** A node with live effects, rendered on the CPU in document space and cached. Undefined when it is empty. */
  effectImage(node: LayerNode): EffectImage | undefined {
    const key = this.nodeKey(node), cached = this.effectCache.get(node);
    if (cached?.key === key) return cached.result;
    const rect = this.nodeBounds(node);
    let result: EffectImage | undefined;
    if (rect) {
      let image: RGBAImage;
      if (isFolder(node)) { const data = new Uint8ClampedArray(rect.width * rect.height * 4); this.composeNodes(node.children, rect, data); image = { width: rect.width, height: rect.height, data }; }
      else image = this.layerPixels(node, rect);
      for (const effect of this.effectsOf(node)) image = applyLayerEffect(image, effect);
      result = { image, x: rect.x, y: rect.y };
    }
    this.effectCache.set(node, { key, result });
    return result;
  }
}

/** The part of a document-space image inside `rect` (transparent elsewhere). */
function crop(source: EffectImage, rect: Rect) {
  const out = new Uint8ClampedArray(rect.width * rect.height * 4), { image } = source;
  const x0 = Math.max(rect.x, source.x), x1 = Math.min(rect.x + rect.width, source.x + image.width);
  if (x1 <= x0) return out;
  for (let y = Math.max(rect.y, source.y); y < Math.min(rect.y + rect.height, source.y + image.height); y++) {
    const from = ((y - source.y) * image.width + (x0 - source.x)) * 4;
    out.set(image.data.subarray(from, from + (x1 - x0) * 4), ((y - rect.y) * rect.width + (x0 - rect.x)) * 4);
  }
  return out;
}

const quadArea = (q: Quad) => Math.abs(q.reduce((sum, p, i) => { const n = q[(i + 1) % 4]; return sum + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const targetQuad = (matrix: Matrix3, rect: Rect): Quad => rectQuad(rect).map(([x, y]) => applyMatrix(matrix, x, y)) as Quad;
function mapStroke(stroke: VectorStroke, matrix: Matrix3, scale: number): VectorStroke {
  const points = stroke.points.slice();
  for (let i = 0; i < points.length; i += 3) { const [x, y] = applyMatrix(matrix, points[i], points[i + 1]); points[i] = Math.round(x * 100) / 100; points[i + 1] = Math.round(y * 100) / 100; }
  return { ...stroke, points, size: Math.max(0.25, stroke.size * scale) };
}
const unite = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

export { compound };

function insideClip(clip: ClipMask, x: number, y: number) {
  const { rect } = clip;
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height && clip.mask[(y - rect.y) * rect.width + x - rect.x] > 0;
}
