import type { Component } from 'svelte';

/** The palette always has this many slots, and the recent list shows at most this many colors. */
export declare const PALETTE_SLOTS: 8;
/** Pad or trim a palette to exactly PALETTE_SLOTS colors, filling gaps from `fallback`. */
export declare function fitPalette(palette: readonly string[], fallback: readonly string[]): string[];

export interface ColorPaletteProps {
  /** PALETTE_SLOTS colors; `ink` entries show as the theme's ink. */
  palette: readonly string[];
  /** The selected slot (the tool's color); -1 when the color is not a palette color (see `value`). */
  selected: number;
  /** A color kept apart from the palette: slots and the setter change it, not the palette. */
  value?: string;
  /** Colors drawn with, newest first; the selected color is left out. */
  recent?: readonly string[];
  /** The ink token (a color that follows the theme), when the host offers ink. */
  ink?: string;
  /** What ink looks like now. */
  inkPreview?: string;
  glide?: boolean;
  onselect: (index: number) => void;
  /** Set the selected slot's color (or `value`). */
  onset: (color: string) => void;
}
/** Palette, recent colors and the color setter, as inline items for a `.tool-stream`. */
declare const ColorPalette: Component<ColorPaletteProps>;
export default ColorPalette;
