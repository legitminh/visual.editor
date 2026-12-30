import { isBlendMode, type BlendMode } from '../render/blend';
import { INK, PAINT_TOOLS, isShapeKind, type PaintSettings, type PaintTool, type ShapeKind } from '../vector/shapes';
import type { LayerEffect } from '../raster/effects';
import { formatCommand, formatValue, keyed, parseBoolean, parseCommands, parseNumber, positional, type Arg, type Command } from './syntax';

export type LayerKind = 'raster' | 'vector';
export type Tool = 'brush' | 'eraser' | 'fill' | 'lasso' | 'pan' | PaintTool;
export type ColorSampleSource = 'all' | 'layer';
export type ReferenceSource = 'upload' | 'openverse' | 'wikimedia';
export interface ReferenceView { x: number; y: number; width: number; height: number }

/** A view rectangle inside the image, or undefined for the whole image. */
export function normalizeView(view: ReferenceView | undefined): ReferenceView | undefined {
  if (!view || ![view.x, view.y, view.width, view.height].every(Number.isFinite)) return undefined;
  const width = Math.max(0.01, Math.min(1, view.width)), height = Math.max(0.01, Math.min(1, view.height));
  const x = Math.max(0, Math.min(1 - width, view.x)), y = Math.max(0, Math.min(1 - height, view.y));
  if (x < 1e-4 && y < 1e-4 && width > 1 - 1e-4 && height > 1 - 1e-4) return undefined;
  return { x, y, width, height };
}

/** A reference photograph displayed over the editor but never included in image exports. */
export interface ReferenceEntry {
  id: string;
  /** Reference image asset, resolved by the host relative to the main file. */
  file: string;
  width: number;
  height: number;
  /** Normalized top-left position in the drawing viewport. */
  x: number;
  y: number;
  /** Viewer scale of the whole image; 1 is the default compact reference window. */
  scale: number;
  /** The part of the image shown, normalized (a crop that keeps the whole image); omitted means all of it. */
  view?: ReferenceView;
  name?: string;
  source?: ReferenceSource;
  creator?: string;
  license?: string;
  landing?: string;
}

/** Properties shared by layers and folders. Everything needed to redraw the document lives in the main file. */
export interface NodeProps {
  name?: string;
  visible: boolean;
  opacity: number;
  /** How the node mixes with the nodes below it in the same folder; omitted means normal. */
  blend?: BlendMode;
  locked: boolean;
  /** Live effects, applied in order when the node is drawn; omitted means none. */
  effects?: LayerEffect[];
}
export interface LayerEntry extends NodeProps {
  kind: LayerKind;
  /** Reference to the layer asset, resolved by the host relative to the main file. */
  file: string;
  x: number;
  y: number;
}
/** A folder draws as one layer: the composite of its children (blend modes inside it stay inside it). */
export interface FolderEntry extends NodeProps {
  kind: 'folder';
  /** Children are collapsed in layer pickers (written as the `folded` flag). */
  folded?: boolean;
}
export interface DocFolder extends FolderEntry { children: DocNode[] }
export type DocNode = LayerEntry | DocFolder;
export const isFolderEntry = (node: { kind: string }): node is FolderEntry => node.kind === 'folder';
/** Every layer (not folder) in the tree, bottom to top. */
export function docLayers(nodes: DocNode[]): LayerEntry[] {
  return nodes.flatMap((node) => node.kind === 'folder' ? docLayers(node.children) : [node]);
}

export interface DocumentConfig {
  width: number;
  height: number;
  /** Undo frames kept in memory. */
  history: number;
  /** Undo memory budget in megabytes. */
  historyMb: number;
  background?: string;
  palette: string[];
}

/** User choices that should survive closing and reopening the document. */
export interface EditorState {
  tool: Tool;
  color: string;
  brush?: string;
  brushSize?: number;
  brushOpacity?: number;
  eraser?: string;
  eraserSize?: number;
  /** What the eyedropper samples; omitted means the composited output of all layers. */
  eyedropper?: ColorSampleSource;
  /** Id of the selected reference photograph. */
  reference?: string;
  /** Highlighter and shape settings; omitted ones use their defaults. */
  paints?: Partial<Record<PaintTool, PaintSettings>>;
  /** The shape the shape tool draws. */
  shape?: ShapeKind;
  /** The shape tool fills what it draws instead of outlining it (lines stay lines). */
  shapeFill?: boolean;
  /** Index of the active layer or folder in the tree, depth first from the bottom (a folder precedes its children). */
  layer?: number;
  recentColors: string[];
}

export interface VisualDocument {
  config: DocumentConfig;
  state: EditorState;
  /** Brush palette: references to brush files, resolved by the host. */
  brushes: string[];
  /** Reference photographs are editor aids and never part of the flattened image. */
  references: ReferenceEntry[];
  /** Root children, bottom to top. In the text file, lower lines are drawn on top of upper lines, in every folder. */
  layers: DocNode[];
  /** Text that is not an image_editor command (comments, notes); preserved at the top of the file. */
  notes: string[];
}

export const DEFAULT_PALETTE = ['#202733', '#ffffff', '#868e96', '#e03131', '#f08c00', '#fcc419', '#2f9e44', '#1c7ed6', '#7048e8', '#c2255c'];
export const VISUAL_EXTENSION = '.visual';

export function defaultDocument(width = 1920, height = 1080): VisualDocument {
  return {
    config: { width, height, history: 100, historyMb: 256, palette: [...DEFAULT_PALETTE] },
    state: { tool: 'brush', color: '#202733', recentColors: [] },
    brushes: [], references: [], layers: [], notes: []
  };
}

const tools: Tool[] = ['brush', 'eraser', 'fill', 'lasso', 'pan', ...PAINT_TOOLS];
const colorPattern = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
/** Drawing colors may also be the host's ink (`currentColor`). */
const inkColor = (value: string | undefined) => value === INK ? INK : value && colorPattern.test(value) ? value.toLowerCase() : undefined;
const colors = (value?: string) => (value ?? '').split(/[\s|;]+/).filter((color) => colorPattern.test(color)).map((color) => color.toLowerCase());

const effectPattern = /^\\(?:image_editor_effect|e)\[/;
/** Split a node's positional arguments into plain values, live effects and a bracketed children list. */
function nodeParts(args: Arg[]) {
  const plain: string[] = [], effects: LayerEffect[] = [];
  let children: string | undefined;
  for (const value of positional(args)) {
    if (effectPattern.test(value)) {
      for (const item of parseCommands(value)) if (item.type === 'command') { const effect = parseEffect(item.command.args); if (effect) effects.push(effect); }
    } else if (value.startsWith('[') && value.endsWith(']')) children = value.slice(1, -1);
    else plain.push(value);
  }
  return { plain, effects, children, options: keyed(args) };
}
function nodeProps(plain: string[], options: Record<string, string>, effects: LayerEffect[]): NodeProps {
  return {
    name: options.name?.trim() || undefined,
    visible: parseBoolean(options.visible, !plain.some((flag) => /^hidden$/i.test(flag))),
    opacity: parseNumber(options.opacity, 1, 0, 1),
    ...(isBlendMode(options.blend) && options.blend !== 'normal' ? { blend: options.blend } : {}),
    locked: parseBoolean(options.locked, plain.some((flag) => /^locked$/i.test(flag))),
    ...(effects.length ? { effects } : {})
  };
}
function layerEntry(kind: LayerKind, args: Arg[]): LayerEntry | undefined {
  const { plain, effects, options } = nodeParts(args), [file, x, y, ...flags] = plain;
  const reference = options.file ?? file;
  if (!reference) return undefined;
  return {
    kind, file: reference,
    x: Math.round(parseNumber(options.x ?? x, 0)), y: Math.round(parseNumber(options.y ?? y, 0)),
    ...nodeProps(flags, options, effects)
  };
}
function folderEntry(args: Arg[]): DocFolder {
  const { plain, effects, children, options } = nodeParts(args);
  // `\image_editor_folder[sky, ...]`: a leading plain value that is not a flag is the folder's name.
  const named = plain[0] !== undefined && !/^(hidden|locked|folded)$/i.test(plain[0]) ? plain[0].trim() || undefined : undefined;
  const props = nodeProps(plain, options, effects), folded = parseBoolean(options.folded, plain.some((flag) => /^folded$/i.test(flag)));
  return { kind: 'folder', ...props, name: props.name ?? named, ...(folded ? { folded } : {}), children: children === undefined ? [] : parseNodes(children) };
}

const colorValue = (value: string | undefined, fallback: string) => value && colorPattern.test(value) ? value.toLowerCase() : fallback;
/** `\image_editor_effect[blur, radius=8]`, `[stroke, width, color, opacity]`, `[shadow, x, y, blur, color, opacity]`, `[color, brightness, contrast, saturation, hue]`. */
export function parseEffect(args: Arg[]): LayerEffect | undefined {
  const [kind] = positional(args), o = keyed(args);
  switch (kind?.toLowerCase()) {
    case 'blur': return { kind: 'blur', radius: parseNumber(o.radius, 8, 0, 500) };
    case 'stroke': return { kind: 'stroke', width: parseNumber(o.width, 4, 0, 500), color: colorValue(o.color, '#000000'), opacity: parseNumber(o.opacity, 1, 0, 1) };
    case 'shadow': return { kind: 'shadow', x: parseNumber(o.x, 8, -4000, 4000), y: parseNumber(o.y, 8, -4000, 4000), blur: parseNumber(o.blur, 8, 0, 500), color: colorValue(o.color, '#000000'), opacity: parseNumber(o.opacity, 0.5, 0, 1) };
    case 'color': return { kind: 'color', brightness: parseNumber(o.brightness, 0, -100, 100), contrast: parseNumber(o.contrast, 0, -100, 100), saturation: parseNumber(o.saturation, 0, -100, 100), hue: parseNumber(o.hue, 0, -180, 180) };
    default: return undefined;
  }
}
export function formatEffect(effect: LayerEffect, compact = false) {
  const { kind, ...values } = effect;
  return formatCommand(compact ? 'e' : 'image_editor_effect', [kind, ...Object.entries(values).map(([key, value]) => [key, typeof value === 'number' ? round(value) : value] as [string, string | number])]);
}

const aliases: Record<string, string> = { r: 'image_editor_raster', v: 'image_editor_vector', f: 'image_editor_folder', q: 'image_editor_reference', c: 'image_editor_config', s: 'image_editor_state', b: 'image_editor_brushes', e: 'image_editor_effect' };
function parseNode(command: Command): DocNode | undefined {
  switch (command.name) {
    case 'image_editor_raster': return layerEntry('raster', command.args);
    case 'image_editor_vector': return layerEntry('vector', command.args);
    case 'image_editor_folder': return folderEntry(command.args);
  }
}
/** A folder's children list: layer and folder commands, full or compact names. */
function parseNodes(body: string): DocNode[] {
  return parseCommands(body).flatMap((item) => {
    if (item.type !== 'command') return [];
    const node = parseNode({ ...item.command, name: aliases[item.command.name] ?? item.command.name });
    return node ? [node] : [];
  });
}

function applyConfig(document: VisualDocument, options: Record<string, string>) {
  const { config } = document;
  config.width = Math.round(parseNumber(options.width ?? options.w, config.width, 1, 16384));
  config.height = Math.round(parseNumber(options.height ?? options.h, config.height, 1, 16384));
  config.history = Math.round(parseNumber(options.history, config.history, 0, 10000));
  config.historyMb = parseNumber(options.history_mb, config.historyMb, 1, 16384);
  if (options.background && colorPattern.test(options.background)) config.background = options.background.toLowerCase();
  // Palette slots may hold the host's ink (`currentColor`), which follows the theme.
  if (options.palette !== undefined) config.palette = (options.palette ?? '').split(/[\s|;]+/).map((color) => inkColor(color)).filter((color): color is string => !!color);
  applyState(document, options);
}

const paintKey = (tool: PaintTool) => tool === 'shape' ? 'shape_paint' : tool;
function applyState(document: VisualDocument, options: Record<string, string>) {
  const { state } = document;
  if (tools.includes(options.tool as Tool)) state.tool = options.tool as Tool;
  // Lines were a tool of their own; they are a shape now.
  else if (options.tool === 'line') { state.tool = 'shape'; state.shape = 'line'; }
  const color = inkColor(options.color);
  if (color) state.color = color;
  if (isShapeKind(options.shape) && options.tool !== 'line') state.shape = options.shape;
  if (options.shape_fill === 'true') state.shapeFill = true;
  for (const tool of PAINT_TOOLS) {
    // `highlighter=20 0.4 #ffd43b`: size, opacity, color.
    // The shape tool's settings have a key of their own (`shape=` is the shape); a line's became the shape's.
    const text = options[paintKey(tool)] ?? (tool === 'shape' ? options.line : options[tool]);
    const [size, opacity, paint] = (text ?? '').trim().split(/\s+/);
    const parsed = inkColor(paint);
    if (!text || !parsed) continue;
    (state.paints ??= {})[tool] = { size: parseNumber(size, 3, 0.5, 5000), opacity: parseNumber(opacity, 1, 0, 1), color: parsed };
  }
  if (options.brush) state.brush = options.brush;
  if (options.eraser) state.eraser = options.eraser;
  if (options.brush_size) state.brushSize = parseNumber(options.brush_size, 10, 0.5, 5000);
  if (options.brush_opacity) state.brushOpacity = parseNumber(options.brush_opacity, 1, 0, 1);
  if (options.eraser_size) state.eraserSize = parseNumber(options.eraser_size, 30, 0.5, 5000);
  if (options.eyedropper === 'layer') state.eyedropper = 'layer';
  if (options.reference) state.reference = options.reference;
  if (options.layer) state.layer = Math.max(0, Math.round(parseNumber(options.layer, 0)));
  if (options.recent !== undefined) state.recentColors = colors(options.recent).slice(0, 16);
}

function viewArg(value: string | undefined) {
  const [x, y, width, height] = (value ?? '').trim().split(/\s+/).map(Number);
  const view = value ? normalizeView({ x, y, width, height }) : undefined;
  return view ? { view } : {};
}
function parseReference(args: Arg[]): ReferenceEntry | undefined {
  const [file] = positional(args), o = keyed(args), reference = o.file ?? file;
  if (!reference) return undefined;
  return {
    id: o.id?.trim() || reference,
    file: reference,
    width: Math.round(parseNumber(o.width ?? o.w, 1, 1, 65535)),
    height: Math.round(parseNumber(o.height ?? o.h, 1, 1, 65535)),
    x: parseNumber(o.x, 0.68, 0, 1), y: parseNumber(o.y, 0.08, 0, 1),
    scale: parseNumber(o.scale, 1, 0.2, 8),
    ...viewArg(o.view),
    ...(o.name?.trim() ? { name: o.name.trim() } : {}),
    ...(['upload', 'openverse', 'wikimedia'].includes(o.source) ? { source: o.source as ReferenceSource } : {}),
    ...(o.creator?.trim() ? { creator: o.creator.trim() } : {}),
    ...(o.license?.trim() ? { license: o.license.trim() } : {}),
    ...(o.landing?.trim() ? { landing: o.landing.trim() } : {})
  };
}

/** Expand the compact domain operator `\image_editor[\r[...]\v[...]\c[...]\b[...]]`. */
function expand(command: Command): Command[] {
  if (command.name !== 'image_editor') return [command];
  return parseCommands(command.body).flatMap((item) => item.type === 'command'
    ? expand({ ...item.command, name: aliases[item.command.name] ?? item.command.name }) : []);
}

export function parseDocument(text: string): VisualDocument {
  const document = defaultDocument();
  for (const item of parseCommands(text.replace(/\r\n?/g, '\n'))) {
    if (item.type === 'text') {
      for (const line of item.text.split('\n')) if (line.trim()) document.notes.push(line.trimEnd());
      continue;
    }
    for (const command of expand(item.command)) {
      const options = keyed(command.args);
      switch (command.name) {
        case 'image_editor_config': applyConfig(document, options); break;
        case 'image_editor_state': applyState(document, options); break;
        case 'image_editor_brushes': document.brushes.push(...positional(command.args)); break;
        case 'image_editor_reference': { const reference = parseReference(command.args); if (reference) document.references.push(reference); break; }
        case 'image_editor_raster': case 'image_editor_vector': case 'image_editor_folder': {
          const node = parseNode(command);
          if (node) document.layers.push(node);
          break;
        }
        default: document.notes.push(`\\${command.name}[${command.body}]`);
      }
    }
  }
  document.brushes = [...new Set(document.brushes)];
  document.references = document.references.filter((reference, index, all) => all.findIndex((item) => item.id === reference.id) === index);
  return document;
}

export function serializeDocument(document: VisualDocument, options: { compact?: boolean } = {}) {
  const { config, state } = document;
  const configArgs: [string, string | number][] = [['width', config.width], ['height', config.height], ['history', config.history], ['history_mb', config.historyMb]];
  if (config.background) configArgs.push(['background', config.background]);
  configArgs.push(['palette', config.palette.join(' ')]);
  const stateArgs: [string, string | number][] = [['tool', state.tool], ['color', state.color]];
  if (state.brush) stateArgs.push(['brush', state.brush]);
  if (state.brushSize !== undefined) stateArgs.push(['brush_size', round(state.brushSize)]);
  if (state.brushOpacity !== undefined) stateArgs.push(['brush_opacity', round(state.brushOpacity)]);
  if (state.eraser) stateArgs.push(['eraser', state.eraser]);
  if (state.eraserSize !== undefined) stateArgs.push(['eraser_size', round(state.eraserSize)]);
  if (state.eyedropper === 'layer') stateArgs.push(['eyedropper', 'layer']);
  if (state.reference) stateArgs.push(['reference', state.reference]);
  if (state.shape) stateArgs.push(['shape', state.shape]);
  if (state.shapeFill) stateArgs.push(['shape_fill', 'true']);
  for (const tool of PAINT_TOOLS) {
    const paint = state.paints?.[tool];
    if (paint) stateArgs.push([paintKey(tool), `${round(paint.size)} ${round(paint.opacity)} ${paint.color}`]);
  }
  if (state.layer !== undefined) stateArgs.push(['layer', state.layer]);
  if (state.recentColors.length) stateArgs.push(['recent', state.recentColors.join(' ')]);
  const compact = !!options.compact;
  if (compact) {
    const inner = [formatCommand('c', configArgs), formatCommand('s', stateArgs),
      ...(document.brushes.length ? [formatCommand('b', document.brushes)] : []),
      ...document.references.map((reference) => formatReference(reference, true)),
      ...document.layers.map((node) => formatNode(node, true, ''))];
    return [...document.notes, `\\image_editor[${inner.join('')}]`].join('\n') + '\n';
  }
  return [
    ...document.notes,
    formatCommand('image_editor_config', configArgs),
    formatCommand('image_editor_state', stateArgs),
    ...(document.brushes.length ? [formatCommand('image_editor_brushes', document.brushes, document.brushes.length > 3)] : []),
    ...document.references.map((reference) => formatReference(reference, false)),
    ...document.layers.map((node) => formatNode(node, false, ''))
  ].join('\n') + '\n';
}

function formatReference(reference: ReferenceEntry, compact: boolean) {
  const args: (string | [string, string | number])[] = [reference.file, ['id', reference.id], ['width', reference.width], ['height', reference.height],
    ['x', round(reference.x)], ['y', round(reference.y)], ['scale', round(reference.scale)]];
  if (reference.view) args.push(['view', [reference.view.x, reference.view.y, reference.view.width, reference.view.height].map(round).join(' ')]);
  if (reference.name) args.push(['name', reference.name]);
  if (reference.source) args.push(['source', reference.source]);
  if (reference.creator) args.push(['creator', reference.creator]);
  if (reference.license) args.push(['license', reference.license]);
  if (reference.landing) args.push(['landing', reference.landing]);
  return formatCommand(compact ? 'q' : 'image_editor_reference', args);
}

/** One layer or folder; a folder's children follow in a bracketed list, one per line and indented. */
function formatNode(node: DocNode, compact: boolean, indent: string): string {
  const props: string[] = [];
  if (node.kind !== 'folder') props.push(formatValue(node.file), String(node.x), String(node.y));
  if (node.name) props.push(`name=${formatValue(node.name)}`);
  if (node.opacity !== 1) props.push(`opacity=${round(node.opacity)}`);
  if (node.blend && node.blend !== 'normal') props.push(`blend=${node.blend}`);
  if (!node.visible) props.push('hidden');
  if (node.locked) props.push('locked');
  if (node.kind === 'folder' && node.folded) props.push('folded');
  for (const effect of node.effects ?? []) props.push(formatEffect(effect, compact));
  if (node.kind !== 'folder') return `\\${compact ? (node.kind === 'raster' ? 'r' : 'v') : `image_editor_${node.kind}`}[${props.join(', ')}]`;
  const inner = indent + '  ';
  const children = !node.children.length ? '[]' : compact ? `[${node.children.map((child) => formatNode(child, true, '')).join('')}]`
    : `[\n${node.children.map((child) => inner + formatNode(child, false, inner)).join('\n')}\n${indent}]`;
  props.push(children);
  return `\\${compact ? 'f' : 'image_editor_folder'}[${props.join(', ')}]`;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

export function isVisualDocumentName(name: string) { return name.toLowerCase().endsWith(VISUAL_EXTENSION); }

/** Quick check used by hosts to decide whether a text file is a visual document. */
export function looksLikeVisualDocument(text: string) { return /\\image_editor(?:_config|_state|_raster|_vector|_folder|_brushes|_reference)?\[/.test(text); }
