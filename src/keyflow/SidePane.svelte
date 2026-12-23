<script lang="ts">
  /**
   * A pane beside the canvas (settings, layers), which leaves the toolbar and the canvas in use while it is open.
   * It keeps the rule of every sub pane: an exit on top, and one after the content if and only if the pane scrolls.
   * Escape is the host's, which decides what it leaves first; the exits are for the pointer.
   * The host gives it its place and size through `class`.
   */
  import { untrack, type Snippet } from 'svelte';
  import { ExitButton, pane_scrolls } from '@legitminh/keyflow';

  let { label, onback, class: className = '', children }: { label: string; onback: () => void; class?: string; children: Snippet } = $props();
  let panel = $state<HTMLElement>(), world = $state<HTMLElement>(), repeated = $state<HTMLElement>(), scrolls = $state(false);
  $effect(() => {
    if (!panel || !world) return;
    const box = panel, content = world, look = () => { scrolls = pane_scrolls(box, content, repeated); };
    let frame = 0;
    // On the next frame: the exit changes the size that is being reported.
    const sizes = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(look); });
    sizes.observe(box); sizes.observe(content); untrack(look);
    return () => { sizes.disconnect(); cancelAnimationFrame(frame); };
  });
</script>

<aside class={className} aria-label={label} bind:this={panel}>
  <div class="side-pane-world" bind:this={world}>
    <div class="side-pane-back"><ExitButton keys={null} on_close={onback} /></div>
    {@render children()}
    {#if scrolls}<div class="side-pane-back" bind:this={repeated}><ExitButton keys={null} on_close={onback} /></div>{/if}
  </div>
</aside>

<style>
  aside { box-sizing: border-box; overflow: auto; overscroll-behavior: contain; }
  /* No margin of the content gets out of its height. */
  .side-pane-world { display: flow-root; position: relative; }
  .side-pane-back { width: fit-content; }
</style>
