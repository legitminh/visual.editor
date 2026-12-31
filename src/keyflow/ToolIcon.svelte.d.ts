import type { Component } from 'svelte';

export type ToolIconName = 'brush' | 'highlighter' | 'line' | 'square' | 'rectangle' | 'circle' | 'oval' | 'eraser' | 'fill' | 'lasso' | 'transform' | 'undo' | 'redo' | 'layer' | 'export' | 'settings'
  | 'flip' | 'ruler' | 'ruler-straight' | 'ruler-circle' | 'ruler-ellipse' | 'shape-fill' | 'eye' | 'hidden' | 'lock' | 'unlock';

/** A compact line icon of the drawing toolbars, the same in every editor. Decorative: the button carries the name. */
declare const ToolIcon: Component<{ name: ToolIconName }>;
export default ToolIcon;
