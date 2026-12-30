import type { Component } from 'svelte';
import type { Ruler } from '../ruler/ruler';

export declare const RULER_TEXT: { done: string; straight: string; circle: string; ellipse: string; rotate: string; rotateLeft: string; rotateRight: string; angle: string;
  level: string; length: string; diameter: string; width: string; height: string; smaller: string; larger: string; hide: string };
export type RulerText = typeof RULER_TEXT;

export interface RulerBarProps {
  /** Bindable: the ruler being set. */
  ruler?: Ruler;
  /** Whether it has its keys (the default), where several editors share the screen. */
  registered?: boolean;
  /** Its words in the host's language; English by default. */
  text?: Partial<RulerText>;
  /** Close the bar; the ruler stays. */
  onexit: () => void;
  /** Put the ruler away. */
  onhide: () => void;
}
/** The toolbar while the ruler is being set: its kind, turn and size. */
declare const RulerBar: Component<RulerBarProps, {}, 'ruler'>;
export default RulerBar;
