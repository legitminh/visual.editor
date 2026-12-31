import type { Component } from 'svelte';

export type ColorSchema = 'hsv' | 'rgb' | 'oklch' | 'hex';
export declare const COLOR_SCHEMAS: readonly ColorSchema[];
/** Read the chosen schema again, for a host that replaced what the browser keeps (another account's preferences). */
export declare function reloadColorSchema(): void;

export interface ColorWheelProps {
  value: string;
  onchange: (hex: string) => void;
  size?: number;
  glide?: boolean;
  /** Offer "ink", a color that follows the theme. */
  ink?: { active: boolean; choose: () => void };
}
declare const ColorWheel: Component<ColorWheelProps>;
export default ColorWheel;
