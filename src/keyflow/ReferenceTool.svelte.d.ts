import type { Component } from 'svelte';
import type { VisualEditor } from '../index';

export interface ReferenceToolProps {
  editor: VisualEditor;
  disabled?: boolean;
  onnotice?: (message: string) => void;
}

export interface ReferenceToolExports {
  open(): void;
}

declare const ReferenceTool: Component<ReferenceToolProps, ReferenceToolExports>;

export default ReferenceTool;
