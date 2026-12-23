import type { Component, Snippet } from 'svelte';
import type { TransformAxis } from '../transform/homography';

export interface TransformToolsProps {
  /** How far the selection is turned, in degrees clockwise. */
  angle: number;
  /** Bindable: turn by 45° (the default), or freely. */
  snap?: boolean;
  /** Whether the selection can be scaled in one direction only. */
  stretch?: boolean;
  /** Whether it has its keys (the default), where several editors share the screen. */
  registered?: boolean;
  onturn: (angle: number) => void;
  onsize: (axis: TransformAxis, up: boolean) => void;
  onreset: () => void;
  /** Put the tool away and keep the result. */
  onexit: () => void;
  /** The host's own control for snapping, instead of the one here. */
  snapping?: Snippet;
  /** The host's further actions, last. */
  children?: Snippet;
}

/** The toolbar of the transform tool: exit, reset, rotate, scale. */
declare const TransformTools: Component<TransformToolsProps, {}, 'snap'>;

export default TransformTools;
