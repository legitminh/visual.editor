<script lang="ts">
  /**
   * What the toolbar holds while the transform tool is in hand, the same in every editor. The host shows it in place
   * of its other tools, inside its `<div class="drawing-bar">`, so these fixed keys are free. A tap is one step; held,
   * every action goes on, ever faster. With snapping it goes by whole steps, without it is smooth.
   */
  import type { Snippet } from 'svelte';
  import { Button, ExitButton, format_shortcut, HorizontalSlider, Icon, input_platform, resize_pause, StaticButton, type RepeatOption } from '@legitminh/keyflow';
  import { ANGLE_SNAP, nextAngle, type TransformAxis } from '../transform/homography';

  let { angle, snap = true, stretch = true, registered = true, onturn, onsize, onmove, onsnap, onreset, onexit, snapping, children }: {
    /** How far the selection is turned, in degrees clockwise. */
    angle: number;
    /** Whether it snaps now. */
    snap?: boolean;
    /** Whether the selection can be scaled in one direction only. */
    stretch?: boolean;
    /** Whether it has its keys, where several editors share the screen. */
    registered?: boolean;
    onturn: (angle: number) => void;
    /** Larger, or smaller below 0, by steps. They are whole with snapping; without, a hold also asks for parts of one. */
    onsize: (axis: TransformAxis, steps: number) => void;
    /** Move right and down by steps, or left and up below 0; whole or not, as with `onsize`. */
    onmove: (right: number, down: number) => void;
    /** Switch snapping. */
    onsnap?: () => void;
    onreset: () => void;
    /** Put the tool away and keep the result. */
    onexit: () => void;
    /** The host's own control for snapping, instead of the one here. */
    snapping?: Snippet;
    /** The host's further actions, last. */
    children?: Snippet;
  } = $props();
  /** Whole steps with snapping, starting slower, and smooth without. */
  function hold(act: (steps: number) => void, whole: [interval: number, fastest: number], smooth: [interval: number, fastest: number]): RepeatOption {
    if (snap) return { interval: whole[0], accelerate: whole[1] };
    // Snapping can come on during a hold, which then rests.
    return { interval: smooth[0], accelerate: smooth[1], step: (steps) => { if (!snap || Number.isInteger(steps)) act(steps); } };
  }
  const turn = (steps: number) => onturn(nextAngle(angle, steps, snap));
  const step = $derived(snap ? ANGLE_SNAP : 1);
  const SIZES = [
    { name: 'upscale', way: 1, keys: { all: 'k', horizontal: 'i', vertical: 'o' }, labels: { all: 'larger', horizontal: 'wider', vertical: 'taller' } },
    { name: 'downscale', way: -1, keys: { all: 'j', horizontal: 'u', vertical: 'y' }, labels: { all: 'smaller', horizontal: 'narrower', vertical: 'shorter' } }
  ] as const;
  const MOVES = [['w', 'up', 0, -1], ['a', 'left', -1, 0], ['s', 'down', 0, 1], ['d', 'right', 1, 0]] as const;
</script>

{#snippet turner(key: string, way: 1 | -1, side: 'left' | 'right')}
  <StaticButton {registered} keys={key} repeat={hold((steps) => turn(way * steps), [250, 4], [33, 24])} label={`rotate ${side}`} on_close={() => turn(way)}><Icon name={`rotate-${side}`} /></StaticButton>
{/snippet}
{#snippet sizer(axis: TransformAxis, way: 1 | -1, key: string, label: string)}
  <StaticButton {registered} keys={key} disabled={axis !== 'all' && !stretch} repeat={hold((steps) => onsize(axis, way * steps), [125, 10], [200, 8])} {label} on_close={() => onsize(axis, way)}>
    {#if axis === 'all'}all{:else}<Icon name={axis} />{/if}
  </StaticButton>
{/snippet}

<ExitButton {registered} label="finish the transform" on_close={onexit} />
<Button {registered} on_close={onreset}><Icon name="reset" /> reset</Button>
<span class="transform-group" role="group" aria-label="rotate">
  {@render turner('h', -1, 'left')}
  <!-- The slider only knows angles it can show, once each, and never moves the selection by itself. Its ends meet. -->
  <HorizontalSlider glide terminal loop accelerate={snap ? 4 : 24} bind:value={() => (Math.round(angle / step) * step + 360) % 360, onturn} min={0} max={360} {step} speed={snap ? 180 : 30} label="rotate" />
  {@render turner('l', 1, 'right')}
  <span class="transform-angle" use:resize_pause>{(Math.round(angle * 10) / 10 + 360) % 360}°</span>
</span>
{#if snapping}{@render snapping()}{:else if onsnap}
  <StaticButton {registered} keys="mod" fire="hold" label={`snapping: ${snap ? 'on' : 'off'} · tap ${format_shortcut('mod', $input_platform)} to switch it, hold for the opposite`} on_close={onsnap}><Icon name={snap ? 'magnet-filled' : 'magnet'} /></StaticButton>
{/if}
{#each SIZES as { name, way, keys, labels } (name)}
  <span class="transform-group" role="group" aria-label={name}>
    <span class="stream-label">{name}</span>
    {@render sizer('all', way, keys.all, labels.all)}
    {@render sizer('horizontal', way, keys.horizontal, labels.horizontal)}
    {@render sizer('vertical', way, keys.vertical, labels.vertical)}
  </span>
{/each}
<span class="transform-group" role="group" aria-label="move">
  <span class="stream-label">move</span>
  <!-- Held keys of their own, so that two of them go diagonally. -->
  {#each MOVES as [key, side, right, down] (key)}
    <StaticButton {registered} keys={key} fire="hold" repeat={hold((steps) => onmove(right * steps, down * steps), [100, 16], [33, 40])} label={`move ${side}`} on_close={() => onmove(right, down)}><Icon name={`arrow-${side}`} /></StaticButton>
  {/each}
</span>
{@render children?.()}

<style>
  .transform-group { display: inline-flex; flex-wrap: wrap; max-width: 100%; align-items: center; gap: 0 .4ch; }
  .transform-group :global(.keyflow-slider) { padding: 0; gap: .3ch; --slider-length: 10rem; }
  .transform-group :global(button:disabled) { opacity: .4; }
  .transform-angle { display: inline-block; min-width: 5ch; }
</style>
