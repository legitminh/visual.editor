<script lang="ts" module>
  export const RULER_TEXT = { done: 'done with the ruler', straight: 'straight ruler', circle: 'circle ruler', ellipse: 'ellipse ruler', rotate: 'rotate', rotateLeft: 'rotate left',
    rotateRight: 'rotate right', angle: 'ruler angle', level: 'level', length: 'length', diameter: 'diameter', width: 'width', height: 'height', smaller: 'smaller', larger: 'larger', hide: 'hide ruler' };
  export type RulerText = typeof RULER_TEXT;
</script>

<script lang="ts">
  /**
   * What the toolbar holds while the ruler is being set, the same in every editor: its kind, its turn (keys, held
   * keys and a slider) and its size. The host shows it in place of its other tools, as with `TransformTools`.
   */
  import { Button, ExitButton, HorizontalSlider, Icon, NumberBox, StaticButton } from '@legitminh/keyflow';
  import ToolIcon from './ToolIcon.svelte';
  import { buttonAttributes } from './attributes';
  import { normalizeRuler, placeRuler, RULER_KINDS, type Ruler, type RulerKind } from '../ruler/ruler';

  let { ruler = $bindable(), registered = true, text: given, onexit, onhide }: {
    /** Bindable: the ruler being set. */
    ruler?: Ruler;
    /** Whether it has its keys, where several editors share the screen. */
    registered?: boolean;
    /** Its words in the host's language; English by default. */
    text?: Partial<RulerText>;
    /** Close the bar; the ruler stays. */
    onexit: () => void;
    /** Put the ruler away. */
    onhide: () => void;
  } = $props();
  const t = $derived({ ...RULER_TEXT, ...given });
  const set = (patch: Partial<Ruler>) => { if (ruler) ruler = normalizeRuler({ ...ruler, ...patch }); };
  const KIND_LABELS = $derived<Record<RulerKind, string>>({ straight: t.straight, circle: t.circle, ellipse: t.ellipse });
  /** A new kind keeps the place, turn and length: a circle as wide as the ruler was long. */
  function choose(kind: RulerKind) {
    if (!ruler || ruler.kind === kind) return;
    const reach = kind === 'straight' ? ruler.rx : Math.min(ruler.rx, Math.max(ruler.ry * 4, ruler.rx / 2));
    ruler = normalizeRuler({ ...placeRuler(kind, { x: 0, y: 0, width: 1, height: 1 }, 1, ruler), rx: reach, ry: kind === 'ellipse' ? reach * 0.6 : reach });
  }
  const angle = $derived(ruler ? Math.round(ruler.angle * 10) / 10 : 0);
  const turn = (degrees: number) => set({ angle: (ruler?.angle ?? 0) + degrees });
  /** Sizes are shown whole: the length (straight), the diameter (circle), and the two axes (ellipse). */
  const span = (half: number) => Math.round(half * 2);
  const grow = (factor: number) => { if (ruler) set({ rx: ruler.rx * factor, ry: ruler.ry * factor }); };
</script>

{#snippet turner(key: string, way: 1 | -1, side: 'left' | 'right')}
  <StaticButton {registered} keys={key} repeat={{ interval: 60, accelerate: 8 }} label={side === 'left' ? t.rotateLeft : t.rotateRight} on_close={() => turn(way)}><Icon name={`rotate-${side}`} /></StaticButton>
{/snippet}

<ExitButton {registered} label={t.done} on_close={onexit} />
<span class="ruler-group" role="group" aria-label="ruler kind">
  {#each RULER_KINDS as kind (kind)}
    <span class="ruler-kind" use:buttonAttributes={{ 'aria-pressed': ruler?.kind === kind, 'aria-label': KIND_LABELS[kind], title: KIND_LABELS[kind] }}>
      <Button {registered} on_close={() => choose(kind)}><ToolIcon name={`ruler-${kind}`} /></Button>
    </span>
  {/each}
</span>
{#if ruler && ruler.kind !== 'circle'}
  <span class="ruler-group" role="group" aria-label="rotate">
    {@render turner('h', -1, 'left')}
    <HorizontalSlider glide terminal loop accelerate={8} bind:value={() => ((Math.round(angle) % 360) + 360) % 360, (value) => set({ angle: value })} min={0} max={360} step={1} speed={60} label={t.rotate} />
    {@render turner('l', 1, 'right')}
    <span class="pair"><NumberBox resizePause bind:value={() => angle, (value) => set({ angle: value })} min={-180} max={180} step={0.1} digits={1} width="6ch" label={t.angle} unit="°" /></span>
    <span use:buttonAttributes={{ 'aria-label': t.level }}><Button {registered} on_close={() => set({ angle: 0 })} disabled={!angle}><Icon name="reset" /> {t.level}</Button></span>
  </span>
{/if}
{#if ruler}
  <span class="ruler-group" role="group" aria-label="size">
    {#if ruler.kind === 'ellipse'}
      <span class="pair"><span class="stream-label">{t.width}</span><NumberBox resizePause bind:value={() => span(ruler!.rx), (value) => set({ rx: value / 2 })} min={8} max={100000} step={1} width="6ch" label={t.width} unit="px" /></span>
      <span class="pair"><span class="stream-label">{t.height}</span><NumberBox resizePause bind:value={() => span(ruler!.ry), (value) => set({ ry: value / 2 })} min={8} max={100000} step={1} width="6ch" label={t.height} unit="px" /></span>
    {:else}
      <span class="pair"><span class="stream-label">{ruler.kind === 'circle' ? t.diameter : t.length}</span><NumberBox resizePause bind:value={() => span(ruler!.rx), (value) => set({ rx: value / 2 })} min={8} max={100000} step={1} width="6ch" label={ruler.kind === 'circle' ? t.diameter : t.length} unit="px" /></span>
    {/if}
    <StaticButton {registered} keys="j" repeat={{ interval: 80, accelerate: 8 }} label={t.smaller} on_close={() => grow(1 / 1.03)}><Icon name="minus" /></StaticButton>
    <StaticButton {registered} keys="k" repeat={{ interval: 80, accelerate: 8 }} label={t.larger} on_close={() => grow(1.03)}><Icon name="plus" /></StaticButton>
  </span>
{/if}
<span use:buttonAttributes={{ 'aria-label': t.hide }}><Button {registered} on_close={onhide}>{t.hide}</Button></span>

<style>
  .ruler-group { display: inline-flex; flex-wrap: wrap; max-width: 100%; align-items: center; gap: 0 .4ch; }
  .ruler-group :global(.keyflow-slider) { padding: 0; gap: .3ch; --slider-length: 10rem; }
  .ruler-group :global(button[aria-pressed='true']) { background: color-mix(in srgb, var(--primary, #111) 14%, transparent); }
</style>
