<script lang="ts">
  /**
   * What the toolbar holds while the transform tool is in hand, the same in every editor. The host shows it in place
   * of its other tools, inside its `<div class="drawing-bar">`, so these fixed keys are free. Every action can be held.
   */
  import type { Snippet } from 'svelte';
  import { Button, ExitButton, HorizontalSlider, Icon, resize_pause, StaticButton } from '@legitminh/keyflow';
  import { ANGLE_SNAP, nextAngle, type TransformAxis } from '../transform/homography';

  let { angle, snap = $bindable(true), stretch = true, registered = true, onturn, onsize, onreset, onexit, snapping, children }: {
    /** How far the selection is turned, in degrees clockwise. */
    angle: number;
    /** Bindable: turn by 45°, or freely. */
    snap?: boolean;
    /** Whether the selection can be scaled in one direction only. */
    stretch?: boolean;
    /** Whether it has its keys, where several editors share the screen. */
    registered?: boolean;
    onturn: (angle: number) => void;
    onsize: (axis: TransformAxis, up: boolean) => void;
    onreset: () => void;
    /** Put the tool away and keep the result. */
    onexit: () => void;
    /** The host's own control for snapping, instead of the one here. */
    snapping?: Snippet;
    /** The host's further actions, last. */
    children?: Snippet;
  } = $props();
  // Free turning is smooth; snapped turning leaves time to let go at the right angle.
  const turning = $derived({ interval: snap ? 250 : 16 }), sizing = { interval: 90 };
  const step = $derived(snap ? ANGLE_SNAP : 1);
  const SIZES = [
    { name: 'upscale', up: true, keys: { all: 'k', horizontal: 'd', vertical: 'w' }, labels: { all: 'larger', horizontal: 'wider', vertical: 'taller' } },
    { name: 'downscale', up: false, keys: { all: 'j', horizontal: 'a', vertical: 's' }, labels: { all: 'smaller', horizontal: 'narrower', vertical: 'shorter' } }
  ] as const;
</script>

<ExitButton {registered} label="finish the transform" on_close={onexit} />
<Button {registered} on_close={onreset}><Icon name="reset" /> reset</Button>
<span class="transform-group" role="group" aria-label="rotate">
  <StaticButton {registered} keys="h" repeat={turning} label="rotate left" on_close={() => onturn(nextAngle(angle, -1, snap))}><Icon name="rotate-left" /></StaticButton>
  <!-- The slider only knows angles it can show, once each, and never moves the selection by itself. -->
  <HorizontalSlider glide terminal bind:value={() => Math.round(angle / step) * step, onturn} min={step - 180} max={180} {step} speed={90} label="rotate" />
  <StaticButton {registered} keys="l" repeat={turning} label="rotate right" on_close={() => onturn(nextAngle(angle, 1, snap))}><Icon name="rotate-right" /></StaticButton>
  <span class="transform-angle" use:resize_pause>{Math.round(angle * 10) / 10}°</span>
</span>
{#if snapping}{@render snapping()}{:else}
  <Button {registered} on_close={() => { snap = !snap; }}><Icon name={snap ? 'magnet-filled' : 'magnet'} label={snap ? 'snap to 45°: on' : 'snap to 45°: off'} /></Button>
{/if}
{#each SIZES as { name, up, keys, labels } (name)}
  <span class="transform-group" role="group" aria-label={name}>
    <span class="stream-label">{name}</span>
    <StaticButton {registered} keys={keys.all} repeat={sizing} label={labels.all} on_close={() => onsize('all', up)}>all</StaticButton>
    <StaticButton {registered} keys={keys.horizontal} repeat={sizing} disabled={!stretch} label={labels.horizontal} on_close={() => onsize('horizontal', up)}><Icon name="horizontal" /></StaticButton>
    <StaticButton {registered} keys={keys.vertical} repeat={sizing} disabled={!stretch} label={labels.vertical} on_close={() => onsize('vertical', up)}><Icon name="vertical" /></StaticButton>
  </span>
{/each}
{@render children?.()}

<style>
  .transform-group { display: inline-flex; flex-wrap: wrap; max-width: 100%; align-items: center; gap: 0 .4ch; }
  .transform-group :global(.keyflow-slider) { padding: 0; gap: .3ch; --slider-length: 10rem; }
  .transform-group :global(button:disabled) { opacity: .4; }
  .transform-angle { display: inline-block; min-width: 5ch; }
</style>
