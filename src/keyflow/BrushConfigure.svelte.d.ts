import type { Component } from 'svelte';
import type { Brush } from '../brush/brush';

export interface BrushConfigureProps {
  brush: Brush;
  name: string;
  onedit: (patch: Partial<Brush>) => void;
  /** Save the brush file; leave out where brushes can't be saved. */
  onsave?: () => void;
  saveDisabled?: boolean;
}
/** The indented row under the brush types: "configure" (the brush's own settings) and, where offered, "save". */
declare const BrushConfigure: Component<BrushConfigureProps>;
export default BrushConfigure;
