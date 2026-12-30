<!--
  The ruler: a pane of clear glass laid on the drawing, in document space, so it pans and zooms with it. Strokes
  cannot go inside it and follow its edge (the engine does that, through `editor.ruler`). The person drags it to
  move it, pinches it to turn and size it, pulls its handles to size it like a reference image, and taps it (or
  uses its keypath) to make the toolbar its config bar (`RulerBar`). It is an editor aid and is never saved.
  The host puts it in its viewport, over the canvas, and shows `RulerBar` in its toolbar while `editing`.
-->
<script lang="ts">
  import { Button, min_box } from '@legitminh/keyflow';
  import { normalizeRuler, placeRuler, type Ruler, type RulerKind } from '../ruler/ruler';
  import type { VisualEditor } from '../editor';
  import type { ViewTransform } from '../input/view';

  let { editor, view, viewVersion = 0, ruler = $bindable(), editing = $bindable(false), disabled = false, text }: {
    editor: VisualEditor; view: ViewTransform;
    /** Changes whenever the view pans, zooms or flips, so the ruler follows. */
    viewVersion?: number;
    /** Bindable: the ruler on the canvas, or undefined while it is put away. */
    ruler?: Ruler;
    /** Bindable: whether its config bar is open. */
    editing?: boolean;
    disabled?: boolean;
    /** The names of its button in the host's language. */
    text?: { configure?: string; close?: string };
  } = $props();

  let lastKind: RulerKind = 'straight', layer = $state<HTMLDivElement>();
  $effect(() => { editor.ruler = ruler; if (ruler) lastKind = ruler.kind; else editing = false; });
  $effect(() => () => { editor.ruler = undefined; });

  /** Lay a ruler in the middle of the part of the drawing in view. */
  export function show(kind: RulerKind = lastKind) {
    if (ruler) return;
    const [x0, y0] = view.fromViewport(0, 0), [x1, y1] = view.fromViewport(view.viewportWidth, view.viewportHeight);
    let left = Math.max(0, Math.min(x0, x1)), top = Math.max(0, Math.min(y0, y1)), right = Math.min(editor.width, Math.max(x0, x1)), bottom = Math.min(editor.height, Math.max(y0, y1));
    // The drawing is out of view: the middle of what is in view.
    if (right <= left || bottom <= top) { left = Math.min(x0, x1); top = Math.min(y0, y1); right = Math.max(x0, x1); bottom = Math.max(y0, y1); }
    ruler = placeRuler(kind, { x: left, y: top, width: right - left, height: bottom - top });
  }
  export function hide() { ruler = undefined; editing = false; }
  export function toggle() { if (ruler) hide(); else show(); }

  /** Where it is on the screen. A mirrored view turns it the other way; the shapes are symmetric, so nothing else changes. */
  const screen = $derived.by(() => {
    void viewVersion;
    if (!ruler) return undefined;
    const [x, y] = view.toViewport(ruler.x, ruler.y);
    return { x, y, width: 2 * ruler.rx * view.zoom, height: 2 * ruler.ry * view.zoom, angle: view.mirrored ? -ruler.angle : ruler.angle };
  });
  /** Tick marks along a straight ruler's edge, every 1, 2 or 5 times a power of ten document pixels, never closer than 6 px. */
  const ticks = $derived.by(() => {
    void viewVersion;
    if (!ruler || ruler.kind !== 'straight') return undefined;
    let step = 1;
    for (let power = 1; step * view.zoom < 6; power *= 10) step = [1, 2, 5, 10].map((n) => n * power).find((n) => n * view.zoom >= 6) ?? power * 10;
    return step * view.zoom;
  });
  /** The glass edge: thin on a thin ruler, never more than a fifth of a box. */
  const band = $derived(screen ? Math.max(2, Math.min(min_box.value / 5, screen.height * 0.3, screen.width * 0.3)) : 0);
  /**
   * The edge as a ring, which clips the refracting layer: browsers do not mask backdrop filters, but they clip them.
   * Its outside and inside are wound alike and filled even-odd, so the middle stays clear.
   */
  const ring = $derived.by(() => {
    if (!screen || !ruler) return '';
    const w = screen.width, h = screen.height, b = band;
    if (ruler.kind !== 'straight') {
      const ellipse = (rx: number, ry: number) => `M${w / 2 - rx},${h / 2}a${rx},${ry} 0 1,0 ${2 * rx},0a${rx},${ry} 0 1,0 ${-2 * rx},0Z`;
      return `path(evenodd,'${ellipse(w / 2, h / 2)}${ellipse(Math.max(0, w / 2 - b), Math.max(0, h / 2 - b))}')`;
    }
    const rect = (x: number, y: number, rw: number, rh: number) => `M${x},${y}h${rw}v${rh}h${-rw}Z`;
    return `path(evenodd,'${rect(0, 0, w, h)}${rect(b, b, Math.max(0, w - 2 * b), Math.max(0, h - 2 * b))}')`;
  });

  // ---------------------------------------------------------------- pointer: move, pinch, resize, tap
  const set = (patch: Partial<Ruler>) => { if (ruler) ruler = normalizeRuler({ ...ruler, ...patch }); };
  const local = (event: PointerEvent): [number, number] => { const rect = layer!.getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top]; };
  type Gesture = { kind: 'move' | 'rx' | 'ry'; start: [number, number]; from: Ruler; moved: boolean };
  let gesture: Gesture | undefined;
  const points = new Map<number, [number, number]>();
  let pinch: { from: Ruler; distance: number; angle: number; middle: [number, number] } | undefined;
  const pair = () => { const [a, b] = [...points.values()]; return { distance: Math.hypot(b[0] - a[0], b[1] - a[1]), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI, middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as [number, number] }; };

  function down(event: PointerEvent, kind: Gesture['kind'] = 'move') {
    if (disabled || !ruler) return;
    event.preventDefault(); event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    points.set(event.pointerId, local(event));
    if (points.size === 2) { const now = pair(); pinch = { from: { ...ruler }, ...now }; gesture = undefined; return; }
    gesture = { kind, start: local(event), from: { ...ruler }, moved: false };
  }
  function move(event: PointerEvent) {
    if (!points.has(event.pointerId) || !ruler) return;
    event.stopPropagation();
    points.set(event.pointerId, local(event));
    const flip = view.mirrored ? -1 : 1;
    if (pinch && points.size >= 2) {
      // Two fingers carry it, turn it and size it, as they would a real one.
      const now = pair(), scale = now.distance / Math.max(1, pinch.distance), [x, y] = view.fromViewport(...now.middle), [x0, y0] = view.fromViewport(...pinch.middle);
      set({ x: pinch.from.x + x - x0, y: pinch.from.y + y - y0, rx: pinch.from.rx * scale, ry: pinch.from.ry * scale, angle: pinch.from.angle + flip * (now.angle - pinch.angle) });
      return;
    }
    if (!gesture) return;
    const [px, py] = local(event), dx = px - gesture.start[0], dy = py - gesture.start[1];
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    const from = gesture.from;
    if (gesture.kind === 'move') { set({ x: from.x + flip * dx / view.zoom, y: from.y + dy / view.zoom }); return; }
    // A handle follows the pointer along its own axis, the middle staying put.
    const [x, y] = view.fromViewport(px, py), a = from.angle * Math.PI / 180, u = (x - from.x) * Math.cos(a) + (y - from.y) * Math.sin(a), v = -(x - from.x) * Math.sin(a) + (y - from.y) * Math.cos(a);
    if (gesture.kind === 'ry') set({ ry: Math.abs(v) });
    else set({ rx: from.kind === 'circle' ? Math.hypot(u, v) : Math.abs(u) });
  }
  function up(event: PointerEvent) {
    if (!points.delete(event.pointerId)) return;
    event.stopPropagation();
    if (points.size < 2) pinch = undefined;
    if (points.size) return;
    // A tap, not a drag, opens and closes the config bar.
    if (gesture && !gesture.moved && gesture.kind === 'move') editing = !editing;
    gesture = undefined;
  }
  function wheel(event: WheelEvent) {
    if (disabled || !ruler) return;
    event.preventDefault(); event.stopPropagation();
    const factor = Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .004);
    set({ rx: ruler.rx * factor, ry: ruler.ry * factor });
  }
</script>

<div class="ruler-layer" bind:this={layer} aria-hidden={!ruler}>
  {#if ruler && screen}
    {@const handles = ruler.kind === 'ellipse' ? ['rx', 'ry'] as const : ['rx'] as const}
    <div class="ruler" class:editing data-ruler={ruler.kind} style:left={`${screen.x}px`} style:top={`${screen.y}px`} style:rotate={`${screen.angle}deg`}>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="ruler-glass" class:round={ruler.kind !== 'straight'} style:width={`${screen.width}px`} style:height={`${screen.height}px`} style:--band={`${band}px`}
        style:--ticks={ticks ? `${ticks}px` : undefined} style:--ring={ring}
        onpointerdown={(event) => down(event)} onpointermove={move} onpointerup={up} onpointercancel={up} onwheel={wheel}>
        {#if ticks}<span class="ruler-ticks" aria-hidden="true"></span>{/if}
      </div>
      {#each handles as handle (handle)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <span class={`ruler-handle ${handle}`} style:translate={handle === 'rx' ? `${screen.width / 2}px 0` : `0 ${-screen.height / 2}px`}
          onpointerdown={(event) => down(event, handle)} onpointermove={move} onpointerup={up} onpointercancel={up}></span>
      {/each}
      <!-- Its keypath, upright in the middle: choosing it opens the config bar, as a tap on the glass does. -->
      <span class="ruler-key" style:rotate={`${-screen.angle}deg`}>
        <Button on_close={() => { editing = !editing; }} {disabled}><span class="visually-hidden">{editing ? text?.close ?? 'close ruler config' : text?.configure ?? 'configure ruler'}</span><span class="ruler-pin"></span></Button>
      </span>
    </div>
  {/if}
</div>

<style>
  .visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; white-space: nowrap !important; border: 0 !important; }
  .ruler-layer { position: absolute; inset: 0; z-index: 3; pointer-events: none; overflow: hidden; }
  .ruler { position: absolute; width: 0; height: 0; }
  /* Clear glass: what is under it shows as it is; only its edge bends and brightens the light, like liquid glass. */
  .ruler-glass { position: absolute; left: 0; top: 0; translate: -50% -50%; box-sizing: border-box; pointer-events: auto; touch-action: none; cursor: grab;
    border-radius: min(6px, calc(var(--band) * 1.5));
    background: linear-gradient(160deg, rgb(255 255 255 / .07), transparent 45%, rgb(255 255 255 / .04));
    box-shadow: inset 0 0 0 1px rgb(255 255 255 / .7), inset 0 1.5px 1px rgb(255 255 255 / .85), inset 0 -1.5px 2px rgb(0 0 0 / .16),
      0 0 0 .5px rgb(0 0 0 / .28), 0 2px 6px rgb(0 0 0 / .16), 0 10px 24px rgb(0 0 0 / .1); }
  .ruler-glass:active { cursor: grabbing; }
  .ruler-glass.round { border-radius: 50%; }
  /* The edge band refracts: blurred, saturated, a little brighter. Its middle stays clear. */
  .ruler-glass::before { content: ''; position: absolute; inset: 0; pointer-events: none; clip-path: var(--ring);
    -webkit-backdrop-filter: blur(2px) saturate(1.8) brightness(1.06) contrast(1.05); backdrop-filter: blur(2px) saturate(1.8) brightness(1.06) contrast(1.05);
    background: linear-gradient(180deg, rgb(255 255 255 / .28), rgb(255 255 255 / .06) 50%, rgb(255 255 255 / .2)); }
  /* A specular highlight sliding along the top edge. */
  .ruler-glass::after { content: ''; position: absolute; inset: 1px; border-radius: inherit; pointer-events: none;
    clip-path: var(--ring);
    background: radial-gradient(120% 60% at 30% 0%, rgb(255 255 255 / .7), transparent 55%), radial-gradient(90% 50% at 80% 100%, rgb(255 255 255 / .3), transparent 60%); }
  .ruler-ticks { position: absolute; left: var(--band); right: var(--band); top: 0; height: min(40%, calc(var(--min-box, 40px) / 3)); pointer-events: none; opacity: .7;
    background: repeating-linear-gradient(90deg, rgb(20 24 31 / .65) 0 1px, transparent 1px calc(var(--ticks) * 5)) 0 0 / 100% 100% no-repeat,
      repeating-linear-gradient(90deg, rgb(20 24 31 / .45) 0 1px, transparent 1px var(--ticks)) 0 0 / 100% 50% no-repeat;
    filter: drop-shadow(0 0 .5px rgb(255 255 255 / .9)); }
  .ruler-handle { position: absolute; left: 0; top: 0; width: calc(var(--min-box, 40px) * .45); height: calc(var(--min-box, 40px) * .45); margin: calc(var(--min-box, 40px) * -.225);
    border-radius: 50%; pointer-events: auto; touch-action: none; cursor: ew-resize; opacity: 0; transition: opacity .12s ease;
    background: rgb(255 255 255 / .9); box-shadow: 0 0 0 1.5px #1c7ed6, 0 1px 4px rgb(0 0 0 / .3); }
  .ruler-handle.ry { cursor: ns-resize; }
  .ruler:hover .ruler-handle, .ruler.editing .ruler-handle { opacity: 1; }
  .ruler-key { position: absolute; left: 0; top: 0; translate: -50% -50%; }
  /* Only keys and keypaths choose it: a pointer on the middle drags the glass under it. */
  .ruler-key :global(button) { pointer-events: none; padding: 0; background: none; }
  .ruler-key :global(.content), .ruler-key :global(.colored .content) { background: none; line-height: 0; }
  .ruler-pin { display: block; width: 6px; height: 6px; border-radius: 50%; background: rgb(255 255 255 / .85); box-shadow: 0 0 0 1px rgb(0 0 0 / .35); }
  @media (prefers-reduced-motion: reduce) { .ruler-handle { transition: none; } }
</style>
