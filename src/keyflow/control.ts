import { getContext, setContext, type Component, type Snippet } from 'svelte';
import type { Shortcut } from '@legitminh/keyflow';
import SharedControl from './Control.svelte';

export interface ControlProps {
  children?: Snippet;
  onclick: () => void;
  disabled?: boolean;
  keys?: Shortcut;
  /** `hold`: the key only shows as pressed here while a HoldLayer handles it; `onclick` is for the pointer. */
  fire?: 'hold';
  /** Lower numbers get their shortcuts first, wherever they are on the page. */
  priority?: number;
  glide?: boolean;
  terminal?: boolean;
  /** Only for the pointer: no key of its own and none shown, for what has a well-known shortcut elsewhere. */
  bare?: boolean;
  class?: string;
  'aria-label'?: string;
  'aria-pressed'?: boolean;
  title?: string;
}

const CONTROL = Symbol('visual.editor control');
/**
 * Give the drawing panels under this component the host's own button, for a host whose buttons do more than `Control`
 * (Notework's follow its dialogs). It must take `ControlProps`. Call it while the component initializes.
 */
export function setControl(control: Component<ControlProps>) { setContext(CONTROL, control); }
export function getControl(): Component<ControlProps> { return getContext<Component<ControlProps> | undefined>(CONTROL) ?? SharedControl as Component<ControlProps>; }
