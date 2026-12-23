import type { Component, Snippet } from 'svelte';
import type { TransformAxis } from '../transform/homography';

export interface TransformToolsProps {
  /** How far the selection is turned, in degrees clockwise. */
  angle: number;
  /** Whether it snaps now (the default): turning by 45°, sizes and places in whole steps. Without, all of it is smooth. */
  snap?: boolean;
  /** Whether the selection can be scaled in one direction only. */
  stretch?: boolean;
  /** Whether it has its keys (the default), where several editors share the screen. */
  registered?: boolean;
  onturn: (angle: number) => void;
  /** Larger, or smaller below 0, by steps. They are whole with snapping; without, a hold also asks for parts of one. */
  onsize: (axis: TransformAxis, steps: number) => void;
  /** Move right and down by steps, or left and up below 0; whole or not, as with `onsize`. */
  onmove: (right: number, down: number) => void;
  /** Switch snapping. ⌘ or Ctrl does so too, through the host's `HoldLayer` and a `SnapKey`. */
  onsnap?: () => void;
  onreset: () => void;
  /** Put the tool away and keep the result. */
  onexit: () => void;
  /** The host's own control for snapping, instead of the one here. */
  snapping?: Snippet;
  /** The host's further actions, last. */
  children?: Snippet;
}

/** The toolbar of the transform tool: exit, reset, rotate, scale, move. */
declare const TransformTools: Component<TransformToolsProps>;

export default TransformTools;
