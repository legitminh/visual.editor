<script lang="ts">
  /**
   * The pane of options of one tool (brush, eraser, layers, view), the same in every editor. It opens over the
   * toolbar in place, so the drawing does not move, fills the toolbar's width and grows down with its content as far
   * as there is room; only then does it scroll. Its exit is always on top, and follows the content too if and only if
   * the pane scrolls: that rule is Keyflow's (`SubKeyframe`), so no editor decides it for itself.
   *
   * The host puts it inside its toolbar, `<div class="drawing-bar">`, and opens it with `enter()` or `bind:open`.
   * Options flow in `<div class="tool-stream">`; `stream-break` starts a new line.
   */
  import type { Snippet } from 'svelte';
  import { SubKeyframe, type Shortcut, type SubKeyframeContext, type SubKeyframeController } from '@legitminh/keyflow';

  let { label, open = $bindable(false), persistent = false, disabled = false, exitTrigger = 'escape', onopen, onclose, children }: {
    label: string; open?: boolean;
    /** Escape leaves the pane; null while a tool in the pane is in hand and owns Escape (Keyflow's tree editor while moving). */
    exitTrigger?: Shortcut | null;
    /** Stay open while the person draws outside the pane. */
    persistent?: boolean;
    disabled?: boolean; onopen?: () => void; onclose?: () => void;
    children: Snippet<[SubKeyframeContext]>;
  } = $props();
  let menu = $state<SubKeyframeController>();
  export function enter() { return menu?.enter() ?? Promise.resolve(); }
  export function exit() { menu?.exit(); }
  export function toggle() { return menu?.toggle() ?? Promise.resolve(); }
</script>

<SubKeyframe bind:this={menu} bind:open presentation="inline" {label} {disabled} {exitTrigger} {onopen} {onclose} {children}
  showTrigger={false} enterTrigger={null} closeOnOutside={!persistent} class="drawing-menu" />

<style>
  /* Doubled class: Keyflow's scoped `.keyflow-subkeyframe { position: relative }` has equal specificity and can load
     later, which would put closed panes in the toolbar's flow and make it two rows tall. */
  :global(.drawing-bar .drawing-menu.drawing-menu) { position: absolute; top: 0; left: 0; right: 0; z-index: 10; }
  /* The height is left to Keyflow, which stops at the usable viewport and only then scrolls. */
  :global(.drawing-bar .drawing-menu .subkeyframe-panel) { width: 100%; box-sizing: border-box; overflow: auto; background: var(--background); border-bottom: 1px solid var(--tertiary); }

  /* A stream of options: they wrap like text, and a break starts a new line. */
  :global(.tool-stream) { display: flex; flex-wrap: wrap; align-items: center; gap: 0 .6ch; }
  :global(.tool-stream > *) { flex: none; }
  /* The color panel takes its own full line: the wheel on the left, the channels wrapping to its right. */
  :global(.tool-stream > .color-wheel-panel.color-wheel-panel) { flex: 1 1 100%; min-width: 0; }
  :global(.stream-label) { white-space: nowrap; }
  /* A label stays on the same line as its value box. */
  :global(.pair) { display: inline-flex; align-items: center; gap: .6ch; white-space: nowrap; }
  :global(.stream-break) { flex-basis: 100% !important; height: 0; }
  :global(.tool-stream .keyflow-slider) { padding: 0; gap: .3ch; --slider-length: 10rem; }

  /* Drag frames: press opens, or hold, slide and release on a choice. A drop-down (color schema) lists its choices
     under the trigger; an inline frame (recent colors, all brush types) replaces its trigger with them, in the row. */
  :global(.tool-stream .keyflow-subkeyframe:is(.stream-dropdown, .stream-inline, .brush-config-menu)) { flex-basis: auto !important; }
  :global(.tool-stream .keyflow-subkeyframe.brush-config-menu:has(.subkeyframe-panel)) { flex-basis: 100% !important; }
  :global(.drawing-bar .drawing-menu .stream-dropdown .subkeyframe-panel) { position: absolute; top: 100%; left: 0; z-index: 30; width: max-content; min-width: 100%;
    max-width: min(24rem, 90vw); border: 1px solid var(--tertiary); }
  /* An open drop-down hangs over the canvas, unless the pane scrolls: then it scrolls along, as all of the pane would spill out. */
  :global(.drawing-bar .drawing-menu > .subkeyframe-panel:not(:has(> .subkeyframe-viewport > .subkeyframe-world > .subkeyframe-back-bottom)):has(.stream-dropdown .subkeyframe-panel)),
  :global(.drawing-bar .drawing-menu > .subkeyframe-panel > .subkeyframe-viewport:not(:has(> .subkeyframe-world > .subkeyframe-back-bottom)):has(.stream-dropdown .subkeyframe-panel)) { overflow: visible; }
  :global(.tool-stream .keyflow-subkeyframe.stream-inline:has(.subkeyframe-panel)) { flex: 0 1 auto !important; min-width: 0; }
  :global(.stream-inline:has(.subkeyframe-panel) > .subkeyframe-trigger) { display: none; }
  :global(.drawing-bar .drawing-menu .stream-inline .subkeyframe-panel) { width: auto; padding: 0; border: 0; background: transparent; overflow: visible; }
  :global(.drawing-bar .stream-inline .subkeyframe-panel .subkeyframe-world),
  :global(.drawing-bar .stream-inline .subkeyframe-panel .subkeyframe-items) { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 0 .6ch; }
  :global(.stream-inline .subkeyframe-title) { display: none; }
</style>
