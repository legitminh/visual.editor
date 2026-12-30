import type { Component } from 'svelte';
import type { Ruler } from '../ruler/ruler';

export interface RulerBarProps {
  /** Bindable: the ruler being set. */
  ruler?: Ruler;
  /** Whether it has its keys (the default), where several editors share the screen. */
  registered?: boolean;
  /** Close the bar; the ruler stays. */
  onexit: () => void;
  /** Put the ruler away. */
  onhide: () => void;
}
/** The toolbar while the ruler is being set: its kind, turn and size. */
declare const RulerBar: Component<RulerBarProps, {}, 'ruler'>;
export default RulerBar;
