import type { Component } from 'svelte';
import type { ReferenceHost } from '../references';

export interface ReferenceToolProps {
  /** The drawing's editor, or a `ReferenceShelf` where the drawing is not a document. */
  editor: ReferenceHost;
  disabled?: boolean;
  /** Bindable: whether the reference panes are shown. Defaults to shown when the drawing has references. */
  visible?: boolean;
  onnotice?: (message: string) => void;
}

export interface ReferenceToolExports {
  /** Show the panes; with no references, the tools pane (add image, search). */
  open(): void;
  /** Hide every pane. */
  close(): void;
  toggle(): void;
}

declare const ReferenceTool: Component<ReferenceToolProps, ReferenceToolExports, 'visible'>;

export default ReferenceTool;
