<script module lang="ts">
  /** How many brush types show on the panel; the rest are in the "…" list. */
  export const SHOWN_BRUSH_TYPES = 4;
  const key = (kind: string, prefix: string) => `${prefix}recent-brush-types:${kind}`;
  /** Brush types brought onto the panel, newest first, kept on this device. */
  export function recentBrushTypes(kind: 'brush' | 'eraser', prefix = ''): string[] {
    try { const saved = JSON.parse(localStorage.getItem(key(kind, prefix)) ?? '[]'); return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : []; }
    catch { return []; }
  }
  /** Put `reference` first, followed by the types that were on the row (so the oldest of them drops off). */
  export function rememberBrushType(kind: 'brush' | 'eraser', reference: string, row: readonly string[] = [], prefix = '') {
    const next = [...new Set([reference, ...row, ...recentBrushTypes(kind, prefix)])].slice(0, 16);
    try { localStorage.setItem(key(kind, prefix), JSON.stringify(next)); } catch { /* lasts this visit */ }
    return next;
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { SubKeyframe, localized } from '@legitminh/keyflow';
  import { getControl } from './control';

  /**
   * The brush type row: the four recent types, then a "…" drag frame with every type (and "import brush"
   * where the host can import). Choosing one of the four keeps the row as it is, so shortcuts stay put;
   * a type chosen from "…" joins the front of the row.
   */
  let { kind, types, current, onchoose, onimport, importDisabled = false, storagePrefix = '' }: {
    kind: 'brush' | 'eraser';
    /** Every type of this kind, in menu order. */
    types: readonly { reference: string; name: string }[];
    /** The reference of the type in use. */
    current: string | undefined;
    onchoose: (reference: string) => void;
    /** Pick a brush file to import; leave out where importing is not offered. */
    onimport?: () => void;
    importDisabled?: boolean;
    /** Put before the browser storage key of the recent types, for a host that names its own. */
    storagePrefix?: string;
  } = $props();

  const Control = getControl();
  const t = $derived(localized({
    en: { brush: 'brush type', eraser: 'eraser type', allBrushes: 'all brush types', allErasers: 'all eraser types', importBrush: 'import brush…' },
    vi: { brush: 'loại cọ', eraser: 'loại tẩy', allBrushes: 'tất cả loại cọ', allErasers: 'tất cả loại tẩy', importBrush: 'nhập cọ…' },
    zh: { brush: '画笔类型', eraser: '橡皮类型', allBrushes: '所有画笔类型', allErasers: '所有橡皮类型', importBrush: '导入画笔…' },
    'zh-Hant': { brush: '畫筆類型', eraser: '橡皮擦類型', allBrushes: '所有畫筆類型', allErasers: '所有橡皮擦類型', importBrush: '匯入畫筆…' }
  }));
  let recent = $state(untrack(() => recentBrushTypes(kind, storagePrefix)));
  const known = $derived(new Set(types.map((type) => type.reference)));
  const shown = $derived.by(() => {
    const order = [...recent.filter((reference) => known.has(reference))];
    if (current && known.has(current) && !order.slice(0, SHOWN_BRUSH_TYPES).includes(current)) order.unshift(current);
    for (const type of types) if (!order.includes(type.reference)) order.push(type.reference);
    return order.slice(0, SHOWN_BRUSH_TYPES).map((reference) => types.find((type) => type.reference === reference)!);
  });
  const currentName = $derived(types.find((type) => type.reference === current)?.name);
  function choose(reference: string, fromMenu: boolean) {
    if (fromMenu && !shown.some((type) => type.reference === reference)) recent = rememberBrushType(kind, reference, shown.map((type) => type.reference), storagePrefix);
    onchoose(reference);
  }
  const items = $derived([
    ...types.map((type) => ({ id: type.reference, label: type.name, glide: true, terminal: true, on_select: () => choose(type.reference, true) })),
    ...(onimport ? [{ id: 'import', label: t.importBrush, disabled: importDisabled, on_select: () => onimport?.() }] : [])
  ]);
</script>

<span class="stream-label">{kind === 'eraser' ? t.eraser : t.brush}</span>
{#each shown as type (type.reference)}
  <Control glide terminal onclick={() => choose(type.reference, false)} aria-pressed={type.reference === current}>{type.name}</Control>
{/each}
<!-- A drag frame: press opens every type; hold, slide and release on one to choose it. -->
<SubKeyframe presentation="inline" label={kind === 'eraser' ? t.allErasers : t.allBrushes} class="stream-inline brush-types" glide {items}>
  {#snippet triggerContent()}…{/snippet}
  {#snippet itemDisplay(item)}{item.label}{item.id === current ? ' ✓' : ''}{/snippet}
</SubKeyframe>
{#if currentName && !shown.some((type) => type.reference === current)}<span class="stream-label">· <strong>{currentName}</strong></span>{/if}
