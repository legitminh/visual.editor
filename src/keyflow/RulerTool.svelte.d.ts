import type { Component } from 'svelte';
import type { VisualEditor } from '../editor';
import type { ViewTransform } from '../input/view';
import type { Ruler, RulerKind } from '../ruler/ruler';

export interface RulerToolProps {
  editor: VisualEditor;
  view: ViewTransform;
  /** Changes whenever the view pans, zooms or flips, so the ruler follows. */
  viewVersion?: number;
  /** Bindable: the ruler on the canvas, or undefined while it is put away. */
  ruler?: Ruler;
  /** Bindable: whether its config bar (`RulerBar`) is open. */
  editing?: boolean;
  disabled?: boolean;
  /** The names of its button in the host's language. */
  text?: { configure?: string; close?: string };
}
export interface RulerToolExports {
  /** Lay a ruler in the middle of what is in view (by default of the kind used last). */
  show(kind?: RulerKind): void;
  hide(): void;
  toggle(): void;
}
/** The ruler on the canvas: liquid glass that strokes trace around. Drag, pinch, pull its handles, tap to configure. */
declare const RulerTool: Component<RulerToolProps, RulerToolExports, 'ruler' | 'editing'>;
export default RulerTool;
