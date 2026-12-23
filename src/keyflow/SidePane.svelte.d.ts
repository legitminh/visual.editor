import type { Component, Snippet } from 'svelte';

export interface SidePaneProps {
  label: string;
  /** Close the pane. */
  onback: () => void;
  class?: string;
  children: Snippet;
}

/** A pane beside the canvas: an exit on top, and one after the content if and only if it scrolls. */
declare const SidePane: Component<SidePaneProps>;

export default SidePane;
