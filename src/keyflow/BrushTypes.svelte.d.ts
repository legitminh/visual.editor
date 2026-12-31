import type { Component } from 'svelte';

/** How many brush types show on the panel; the rest are in the "…" list. */
export declare const SHOWN_BRUSH_TYPES: 4;
/** Brush types brought onto the panel, newest first, kept in this browser. */
export declare function recentBrushTypes(kind: 'brush' | 'eraser', prefix?: string): string[];
/** Put `reference` first, followed by the types that were on the row (so the oldest of them drops off). */
export declare function rememberBrushType(kind: 'brush' | 'eraser', reference: string, row?: readonly string[], prefix?: string): string[];

export interface BrushTypesProps {
  kind: 'brush' | 'eraser';
  /** Every type of this kind, in menu order. */
  types: readonly { reference: string; name: string }[];
  /** The reference of the type in use. */
  current: string | undefined;
  onchoose: (reference: string) => void;
  /** Pick a brush file to import; leave out where importing is not offered. */
  onimport?: () => void;
  importDisabled?: boolean;
  /** Put before the browser storage key of the recent types, for a host that names its own. */
  storagePrefix?: string;
}
/** The brush type row: four recent types, then every type behind "…". */
declare const BrushTypes: Component<BrushTypesProps>;
export default BrushTypes;
