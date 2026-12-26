import type { Component, Snippet } from 'svelte';
import type { Shortcut, SubKeyframeContext } from '@legitminh/keyflow';

export interface ToolPaneProps {
  label: string;
  /** Bindable. */
  open?: boolean;
  /** Stay open while the person draws outside the pane. */
  persistent?: boolean;
  disabled?: boolean;
  /** Escape leaves the pane; null while a tool in the pane is in hand and owns Escape. */
  exitTrigger?: Shortcut | null;
  onopen?: () => void;
  onclose?: () => void;
  children: Snippet<[SubKeyframeContext]>;
}

export interface ToolPaneController {
  enter(): Promise<void>;
  exit(): void;
  toggle(): Promise<void>;
}

/** The pane of options of one tool, over the toolbar: an exit on top, and one after the content if and only if it scrolls. */
declare const ToolPane: Component<ToolPaneProps, ToolPaneController, 'open'>;

export default ToolPane;
