<script module lang="ts">
  /** The palette always has this many slots, and the recent list shows at most this many colors. */
  export const PALETTE_SLOTS = 8;
  /** Pad or trim a palette to exactly PALETTE_SLOTS colors, filling gaps from `fallback`. */
  export function fitPalette(palette: readonly string[], fallback: readonly string[]) {
    const fitted = palette.slice(0, PALETTE_SLOTS);
    for (const color of fallback) { if (fitted.length >= PALETTE_SLOTS) break; if (!fitted.includes(color)) fitted.push(color); }
    while (fitted.length < PALETTE_SLOTS) fitted.push('#000000');
    return fitted;
  }
</script>

<script lang="ts">
  import { SubKeyframe, localized, say } from '@legitminh/keyflow';
  import { getControl } from './control';
  import ColorWheel from './ColorWheel.svelte';

  /**
   * Palette, recent colors and the color setter, shared by every drawing panel.
   * One palette slot is always selected: the color setter (wheel, channels, hex, a recent color) sets that
   * slot's color, which is also the tool's color. It renders inline items for a `.tool-stream`:
   *   palette · 8 slots · recent ▾
   *   wheel · schema ▾ · channels
   */
  let { palette, selected, value, recent = [], ink, inkPreview = '#202733', glide = false, onselect, onset }: {
    /** PALETTE_SLOTS colors; `ink` entries show as the theme's ink. */
    palette: readonly string[];
    /** The selected slot (the tool's color); -1 when the color is not a palette color (see `value`). */
    selected: number;
    /** A color kept apart from the palette (a layer effect): slots and the setter change it, not the palette. */
    value?: string;
    /** Colors drawn with, newest first; the selected color is left out. */
    recent?: readonly string[];
    /** The ink token (a color that follows the theme), when the host offers ink. */
    ink?: string;
    /** What ink looks like now. */
    inkPreview?: string;
    /** Keyflow menu glide: gliding over the wheel and swatches previews colors; releasing on one keeps it and closes the menu. */
    glide?: boolean;
    onselect: (index: number) => void;
    /** Set the selected slot's color (or `value`). */
    onset: (color: string) => void;
  } = $props();
  const Control = getControl();
  const current = $derived(value ?? palette[selected]);
  /** The wheel edits hex colors; the theme's ink may come as `rgb(…)`. */
  const toHex = (color: string) => {
    const match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
    return match ? '#' + match.slice(1, 4).map((channel) => Math.min(255, Number(channel)).toString(16).padStart(2, '0')).join('') : color;
  };
  const t = $derived(localized({
    en: { palette: 'palette', slot: 'palette slot {n}: {color}', ink: 'ink', recentColors: 'recent colors', recent: 'recent', noRecent: 'no recent colors yet: colors you draw with show here.' },
    vi: { palette: 'bảng màu', slot: 'ô màu {n}: {color}', ink: 'mực', recentColors: 'màu gần đây', recent: 'gần đây', noRecent: 'chưa có màu gần đây: màu bạn vẽ sẽ hiện ở đây.' },
    zh: { palette: '调色板', slot: '调色板第 {n} 格：{color}', ink: '墨色', recentColors: '最近使用的颜色', recent: '最近', noRecent: '还没有最近使用的颜色：你画画用过的颜色会显示在这里。' },
    'zh-Hant': { palette: '調色盤', slot: '調色盤第 {n} 格：{color}', ink: '墨色', recentColors: '最近使用的顏色', recent: '最近', noRecent: '還沒有最近使用的顏色：你畫畫用過的顏色會顯示在這裡。' }
  }));
  const shown = $derived(toHex(current === undefined || current === ink ? inkPreview : current));
  const recentColors = $derived(recent.filter((color) => color !== current && color !== ink).slice(0, PALETTE_SLOTS));
</script>

<span class="stream-label">{t.palette}</span>
{#each palette as swatch, index (index)}
  <span class="swatch-control" class:chosen={index === selected} class:ink-swatch={swatch === ink} style:--swatch={swatch}>
    <Control {glide} terminal={glide} onclick={() => onselect(index)} aria-label={say(t.slot, { n: index + 1, color: swatch === ink ? t.ink : swatch })} aria-pressed={index === selected}><span class="swatch" aria-hidden="true"></span></Control>
  </span>
{/each}
<!-- A drag frame: press opens the list; hold, slide to a color and release to choose it. -->
<SubKeyframe presentation="inline" label={t.recentColors} class="stream-inline recent-colors" {glide}
  items={recentColors.map((color) => ({ id: color, label: color, glide, terminal: glide, on_select: () => onset(color) }))}>
  {#snippet triggerContent()}<span class="recent-trigger">{t.recent}{#each recentColors.slice(0, 3) as color (color)}<span class="mini" style:background={color} aria-hidden="true"></span>{/each} ▾</span>{/snippet}
  {#snippet itemDisplay(item)}<span class="recent-item" title={item.label}><span class="swatch" style:--swatch={item.label} aria-hidden="true"></span><span class="visually-hidden">{item.label}</span></span>{/snippet}
  {#snippet children()}{#if !recentColors.length}<span class="stream-label">{t.noRecent}</span>{/if}{/snippet}
</SubKeyframe>
<span class="stream-break" aria-hidden="true"></span>
<ColorWheel value={shown} size={132} {glide} onchange={(color) => onset(color)}
  ink={ink === undefined ? undefined : { active: current === ink, choose: () => onset(ink!) }} />

<style>
  .swatch-control :global(button) { padding: 2px; min-width: 0; }
  /* The selected slot carries a centred dot, outlined so it shows on light and dark swatches alike. */
  .swatch { position: relative; display: block; width: 22px; height: 22px; border-radius: 4px; background: var(--swatch); border: 1px solid var(--tertiary); }
  /* Ink shows the theme's text colour, split with the background to read as "follows the theme". */
  .ink-swatch .swatch { background: linear-gradient(135deg, var(--primary) 50%, var(--background) 50%); }
  .swatch-control.chosen .swatch::after { content: ''; position: absolute; left: 50%; top: 50%; width: 8px; height: 8px; transform: translate(-50%, -50%);
    border-radius: 50%; background: #fff; box-shadow: 0 0 0 1.5px #000; }
  .recent-trigger, .recent-item { display: inline-flex; align-items: center; gap: .4ch; }
  .recent-item .swatch { width: 18px; height: 18px; }
  .mini { display: inline-block; width: 14px; height: 14px; border-radius: 3px; border: 1px solid var(--tertiary); }
</style>
