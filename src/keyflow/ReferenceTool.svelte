<!--
  Reference panes: photographs floating over the drawing viewport, never exported. Each image is a
  pane the person drags, resizes (keeping its aspect) and organizes freely; tapping it opens its
  config. With no images, one small pane holds the tools (add image, search). Search opens its own
  pane: a panes browser of results.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Button, PanesBrowser, TextBox, min_box, pane_size, type Pane, type TextBoxController } from '@legitminh/keyflow';
  import type { NewReference, ReferenceAsset, VisualEditor } from '../editor';
  import type { ReferenceSource } from '../document/model';
  import { cropReference, type CropRect } from './image';
  import { fetchReferenceResult, searchOpenverse, searchWikimedia, type ReferenceSearchResult } from './search';

  let { editor, disabled = false, visible = $bindable(), onnotice }: {
    editor: VisualEditor; disabled?: boolean;
    /** Whether the reference panes are shown. Defaults to shown when the drawing has references. */
    visible?: boolean;
    onnotice?: (message: string) => void;
  } = $props();
  const read = <T,>(...args: [...unknown[], T]): T => args[args.length - 1] as T;
  const initialEditor = () => editor, sourceEditor = initialEditor();
  untrack(() => { if (visible === undefined) visible = sourceEditor.references.length > 0; });

  let version = $state(0), layerWidth = $state(0), layerHeight = $state(0);
  // The engine edits references in place: copy them so each change re-renders their panes.
  const references = $derived(read(version, editor.references.map((reference) => ({ ...reference }))));
  const selected = $derived(read(version, editor.activeReference));
  const cell = $derived(min_box.value);
  const gap = $derived(Math.round(cell / 4));
  /** The reference whose config is open. */
  let configId = $state<string>();
  /** The search pane, and the reference it replaces (otherwise it adds one). */
  let browser = $state<{ replace?: string }>();
  let provider = $state<'openverse' | 'wikimedia'>('openverse'), query = $state(''), results = $state<ReferenceSearchResult[]>([]);
  let loading = $state(false), error = $state('');
  /** Positions of the tool and search panes once dragged; until then they sit at the top right. */
  let toolsAt = $state<{ x: number; y: number }>(), browserAt = $state<{ x: number; y: number }>();
  let crop = $state<{ id: string; rect: CropRect }>();
  let upload = $state<HTMLInputElement>(), uploadFor: { replace?: string } = {}, searchBox = $state<TextBoxController>();

  const urls = new Map<string, string>();
  const urlFor = (reference: ReferenceAsset) => {
    if (!reference.blob) return '';
    const key = `${reference.entry.id}:${reference.version}`;
    let url = urls.get(key);
    if (!url) { url = URL.createObjectURL(reference.blob); urls.set(key, url); }
    return url;
  };
  const off = sourceEditor.on((change) => { if (change === 'references' || change === 'state') version++; });
  onDestroy(() => { off(); for (const url of urls.values()) URL.revokeObjectURL(url); });

  export function open() { if (!disabled) visible = true; }
  export function close() { visible = false; configId = undefined; browser = undefined; crop = undefined; }
  export function toggle() { if (visible) close(); else open(); }
  const fail = (cause: unknown) => { error = cause instanceof Error ? cause.message : String(cause); };

  // ---------------------------------------------------------------- geometry
  /** An image pane keeps its aspect: by default its longer side is 12 grid cells, then the person's scale, within the viewport. */
  function paneRect(reference: ReferenceAsset) {
    const base = pane_size(reference.entry.width, reference.entry.height, 12 * cell);
    let width = base.width * reference.entry.scale, height = base.height * reference.entry.scale;
    const fit = Math.min(1, layerWidth ? layerWidth / width : 1, layerHeight ? layerHeight / height : 1);
    width *= fit; height *= fit;
    const x = Math.max(0, Math.min(Math.max(0, layerWidth - width), reference.entry.x * layerWidth));
    const y = Math.max(0, Math.min(Math.max(0, layerHeight - height), reference.entry.y * layerHeight));
    return { x, y, width, height, base };
  }
  /** Config sits under its pane, or above it, or over its top when neither has room. */
  let configWidth = $state(0), configHeight = $state(0);
  const configStyle = $derived.by(() => {
    const reference = references.find((item) => item.entry.id === configId);
    if (!reference) return '';
    const rect = paneRect(reference);
    const left = Math.max(0, Math.min(rect.x, layerWidth - configWidth));
    const below = rect.y + rect.height + gap, above = rect.y - gap - configHeight;
    const top = below + configHeight <= layerHeight ? below : above >= 0 ? above : Math.max(0, Math.min(rect.y, layerHeight - configHeight));
    return `left:${left}px;top:${top}px`;
  });
  const floatStyle = (at?: { x: number; y: number }) => at ? `left:${at.x}px;top:${at.y}px` : `right:${gap}px;top:${gap}px`;

  // ---------------------------------------------------------------- pointer: move, resize, pinch, tap
  type Gesture = { kind: 'move' | 'resize' | 'float'; id: string; startX: number; startY: number; x: number; y: number; width: number; height: number; base: number; moved: boolean };
  let gesture: Gesture | undefined;
  const points = new Map<number, { x: number; y: number }>();
  let pinch: { id: string; distance: number; scale: number } | undefined;
  const interactive = (target: EventTarget | null) => (target as Element | null)?.closest?.('button, input, textarea, [contenteditable], .reference-results');

  function paneDown(event: PointerEvent, reference: ReferenceAsset, kind: 'move' | 'resize' = 'move') {
    event.stopPropagation();
    if (interactive(event.target)) return;
    event.preventDefault();
    if (crop?.id === reference.entry.id && kind === 'move') return;
    const rect = paneRect(reference);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.size === 1) gesture = { kind, id: reference.entry.id, startX: event.clientX, startY: event.clientY, x: rect.x, y: rect.y, width: rect.width, height: rect.height, base: rect.base.width, moved: false };
    else if (points.size === 2) {
      const [a, b] = [...points.values()];
      pinch = { id: reference.entry.id, distance: Math.hypot(a.x - b.x, a.y - b.y), scale: rect.width / rect.base.width }; gesture = undefined;
    }
  }
  function floatDown(event: PointerEvent, which: 'tools' | 'browser') {
    event.stopPropagation();
    if (interactive(event.target)) return;
    event.preventDefault();
    const element = event.currentTarget as HTMLElement, box = element.getBoundingClientRect(), parent = element.parentElement!.getBoundingClientRect();
    element.setPointerCapture(event.pointerId);
    gesture = { kind: 'float', id: which, startX: event.clientX, startY: event.clientY, x: box.left - parent.left, y: box.top - parent.top, width: box.width, height: box.height, base: 0, moved: false };
  }
  function pointerMove(event: PointerEvent) {
    if (points.has(event.pointerId)) points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && points.size >= 2) {
      const [a, b] = [...points.values()];
      editor.updateReference(pinch.id, { scale: pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.distance) }); return;
    }
    if (!gesture) return;
    const dx = event.clientX - gesture.startX, dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    if (gesture.kind === 'resize') {
      // The corner follows the pointer along the pane's diagonal: the aspect never changes.
      const aspect = gesture.width / gesture.height, width = Math.max(2 * cell, gesture.width + (dx + dy * aspect) / 2);
      editor.updateReference(gesture.id, { scale: width / gesture.base }); return;
    }
    const x = Math.max(0, Math.min(layerWidth - gesture.width, gesture.x + dx)), y = Math.max(0, Math.min(layerHeight - gesture.height, gesture.y + dy));
    if (gesture.kind === 'float') { if (gesture.id === 'tools') toolsAt = { x, y }; else browserAt = { x, y }; return; }
    editor.updateReference(gesture.id, { x: x / Math.max(1, layerWidth), y: y / Math.max(1, layerHeight) });
  }
  function pointerUp(event: PointerEvent) {
    const wasPinch = !!pinch, current = gesture;
    points.delete(event.pointerId);
    if (points.size < 2) pinch = undefined;
    if (points.size) return;
    gesture = undefined;
    // A tap (no drag, no pinch) on an image opens or closes its config.
    if (current?.kind === 'move' && !current.moved && !wasPinch && event.type === 'pointerup') toggleConfig(current.id);
  }
  function paneWheel(event: WheelEvent, reference: ReferenceAsset) {
    event.preventDefault(); event.stopPropagation();
    editor.updateReference(reference.entry.id, { scale: reference.entry.scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .004) });
  }

  function toggleConfig(id: string) {
    if (disabled) return;
    editor.selectReference(id);
    if (crop && crop.id !== id) crop = undefined;
    configId = configId === id ? undefined : id;
  }
  function resize(id: string, factor: number) {
    const reference = references.find((item) => item.entry.id === id);
    if (reference) editor.updateReference(id, { scale: factor ? reference.entry.scale * factor : 1 });
  }

  // ---------------------------------------------------------------- adding and replacing images
  /** The whole picture, aspect kept, as a portable PNG. Cropping is a later choice in the config. */
  async function store(blob: Blob, metadata: Omit<NewReference, 'blob' | 'width' | 'height'>, replace?: string) {
    const output = await cropReference(blob, { x: 0, y: 0, width: 1, height: 1 });
    const data: NewReference = { ...output, ...metadata };
    const current = replace ? references.find((item) => item.entry.id === replace) : undefined;
    if (current) editor.replaceReference(current.entry.id, data);
    else {
      const added = editor.addReference(data);
      // New panes open at the top right of the viewport, a little further down for each one.
      const rect = paneRect(added), offset = ((editor.references.length - 1) % 6) * cell;
      editor.updateReference(added.entry.id, { x: Math.max(0, layerWidth - rect.width - gap) / Math.max(1, layerWidth), y: (gap + offset) / Math.max(1, layerHeight) });
    }
    visible = true; configId = undefined; crop = undefined;
    onnotice?.(current ? 'reference replaced.' : 'reference added.');
  }
  function chooseFile(replace?: string) { uploadFor = { replace }; upload?.click(); }
  async function acceptFile(file: File, replace?: string) {
    if (!file.type.startsWith('image/')) { error = 'choose an image file.'; return; }
    if (file.size > 50 * 1024 * 1024) { error = 'choose an image smaller than 50 MB.'; return; }
    loading = true; error = '';
    try { await store(file, { name: file.name.replace(/\.[^.]+$/, '').trim() || 'reference', source: 'upload' }, replace); }
    catch (cause) { fail(cause); }
    finally { loading = false; }
  }
  function drop(event: DragEvent, replace?: string) {
    event.preventDefault(); event.stopPropagation();
    const file = event.dataTransfer?.files?.[0]; if (file) void acceptFile(file, replace);
  }

  function openSearch(replace?: string) { browser = { replace }; configId = undefined; crop = undefined; error = ''; }
  async function search() {
    const text = query.trim(); if (!text || loading) return;
    loading = true; error = ''; results = [];
    try { results = provider === 'openverse' ? await searchOpenverse(text) : await searchWikimedia(text); if (!results.length) error = 'no images matched. try different words.'; }
    catch (cause) { fail(cause); }
    finally { loading = false; }
  }
  // Enter in the search box leaves it and searches, so the results' keypaths are live.
  $effect(() => { if (query.includes('\n')) { query = query.replace(/\n/g, ''); untrack(() => { void searchBox?.exit().then(search); }); } });
  const resultPanes = $derived<Pane[]>(results.map((result) => ({ id: result.id, width: result.width || 4, height: result.height || 3, label: result.title, src: result.preview })));
  async function chooseResult(pane: Pane) {
    const result = results.find((item) => item.id === pane.id); if (!result || loading) return;
    loading = true; error = '';
    try {
      await store(await fetchReferenceResult(result), { name: result.title, source: result.source as ReferenceSource, creator: result.creator, license: result.license, landing: result.landing }, browser?.replace);
      browser = undefined;
    } catch (cause) { fail(cause); }
    finally { loading = false; }
  }

  // ---------------------------------------------------------------- crop (from the config)
  let cropGesture: { handle: string; startX: number; startY: number; rect: CropRect; width: number; height: number } | undefined;
  function beginCrop(event: PointerEvent, handle: string) {
    event.preventDefault(); event.stopPropagation();
    if (!crop) return;
    const stage = (event.currentTarget as HTMLElement).closest('.reference-pane')!.getBoundingClientRect();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    cropGesture = { handle, startX: event.clientX, startY: event.clientY, rect: { ...crop.rect }, width: stage.width, height: stage.height };
  }
  function moveCrop(event: PointerEvent) {
    if (!cropGesture || !crop) return;
    const dx = (event.clientX - cropGesture.startX) / cropGesture.width, dy = (event.clientY - cropGesture.startY) / cropGesture.height;
    const from = cropGesture.rect, min = 0.05; let { x, y, width, height } = from;
    if (cropGesture.handle === 'move') { x = Math.max(0, Math.min(1 - width, from.x + dx)); y = Math.max(0, Math.min(1 - height, from.y + dy)); }
    else {
      if (cropGesture.handle.includes('w')) { x = Math.max(0, Math.min(from.x + from.width - min, from.x + dx)); width = from.width + from.x - x; }
      if (cropGesture.handle.includes('e')) width = Math.max(min, Math.min(1 - from.x, from.width + dx));
      if (cropGesture.handle.includes('n')) { y = Math.max(0, Math.min(from.y + from.height - min, from.y + dy)); height = from.height + from.y - y; }
      if (cropGesture.handle.includes('s')) height = Math.max(min, Math.min(1 - from.y, from.height + dy));
    }
    crop = { ...crop, rect: { x, y, width, height } };
  }
  function trim(side: 'left' | 'right' | 'top' | 'bottom') {
    if (!crop) return;
    const step = 0.04, next = { ...crop.rect };
    if (side === 'left') { const amount = Math.min(step, next.width - 0.08); next.x += amount; next.width -= amount; }
    if (side === 'right') next.width = Math.max(0.08, next.width - step);
    if (side === 'top') { const amount = Math.min(step, next.height - 0.08); next.y += amount; next.height -= amount; }
    if (side === 'bottom') next.height = Math.max(0.08, next.height - step);
    crop = { ...crop, rect: next };
  }
  async function applyCrop() {
    const current = crop && references.find((item) => item.entry.id === crop!.id);
    if (!crop || !current?.blob || loading) return;
    loading = true; error = '';
    try {
      const { entry } = current, before = paneRect(current), rect = crop.rect;
      const output = await cropReference(current.blob, rect);
      editor.replaceReference(entry.id, { ...output, name: entry.name, source: entry.source, creator: entry.creator, license: entry.license, landing: entry.landing });
      // The kept part stays where and how large it was on screen.
      const base = pane_size(output.width, output.height, 12 * cell);
      editor.updateReference(entry.id, { scale: before.width * rect.width / base.width,
        x: (before.x + rect.x * before.width) / Math.max(1, layerWidth), y: (before.y + rect.y * before.height) / Math.max(1, layerHeight) });
      crop = undefined; onnotice?.('reference cropped.');
    } catch (cause) { fail(cause); }
    finally { loading = false; }
  }
  const cropStyle = (rect: CropRect) => `left:${rect.x * 100}%;top:${rect.y * 100}%;width:${rect.width * 100}%;height:${rect.height * 100}%`;

  function remove(id: string) {
    editor.removeReference(id); onnotice?.('reference deleted.');
    configId = undefined; if (crop?.id === id) crop = undefined;
  }
  function openAttribution(url?: string) { if (url) window.open(url, '_blank', 'noopener,noreferrer'); }
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || (!crop && !configId && !browser)) return;
    if ((event.target as Element | null)?.closest?.('textarea, input')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (crop) crop = undefined; else if (configId) configId = undefined; else browser = undefined;
  }
</script>

<svelte:window onpointermove={(event) => { moveCrop(event); pointerMove(event); }}
  onpointerup={(event) => { cropGesture = undefined; pointerUp(event); }} onpointercancel={(event) => { cropGesture = undefined; pointerUp(event); }}
  onkeydown={escape} />

<input bind:this={upload} class="visually-hidden" type="file" accept="image/*" tabindex="-1" aria-label="reference image file"
  onchange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void acceptFile(file, uploadFor.replace); }} />

{#snippet tools(replace?: string)}
  <Button on_close={() => chooseFile(replace)} disabled={disabled || loading}>{replace ? 'replace with image' : 'add image'}</Button>
  <Button on_close={() => openSearch(replace)} disabled={disabled}>{replace ? 'replace from search' : 'search images'}</Button>
{/snippet}

<div class="reference-layer" aria-label="reference images" bind:clientWidth={layerWidth} bind:clientHeight={layerHeight}>
  {#if visible}
    {#each references as reference (reference.entry.id)}
      {@const rect = paneRect(reference)}
      {@const cropping = crop?.id === reference.entry.id ? crop : undefined}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="reference-pane" class:selected={selected?.entry.id === reference.entry.id} role="group"
        aria-label={reference.entry.name ? `reference ${reference.entry.name}` : 'drawing reference'}
        style:left={`${rect.x}px`} style:top={`${rect.y}px`} style:width={`${rect.width}px`} style:height={`${rect.height}px`}
        onpointerdown={(event) => paneDown(event, reference)} onwheel={(event) => paneWheel(event, reference)}
        ondragover={(event) => event.preventDefault()} ondrop={(event) => drop(event, reference.entry.id)}>
        {#if urlFor(reference)}<img src={urlFor(reference)} alt={reference.entry.name ? `reference: ${reference.entry.name}` : 'drawing reference'} draggable="false" />
        {:else}<span class="missing">reference missing</span>{/if}
        {#if cropping}
          <div class="crop-shade"></div>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="crop-selection" style={cropStyle(cropping.rect)} role="group" aria-label="crop selection" onpointerdown={(event) => beginCrop(event, 'move')}>
            {#each ['nw', 'ne', 'sw', 'se'] as handle}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <span class={`crop-handle ${handle}`} onpointerdown={(event) => beginCrop(event, handle)}></span>
            {/each}
          </div>
        {:else}
          <span class="reference-config"><Button on_close={() => toggleConfig(reference.entry.id)} {disabled}>
            <span class="visually-hidden">{configId === reference.entry.id ? 'close reference config' : 'configure reference'}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
          </Button></span>
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <span class="resize-handle" title="drag to resize" onpointerdown={(event) => paneDown(event, reference, 'resize')}></span>
        {/if}
      </div>
    {/each}

    {#if configId}
      {@const reference = references.find((item) => item.entry.id === configId)}
      {#if reference}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="reference-float reference-config-pane" role="group" aria-label="reference config" style={configStyle}
          bind:offsetWidth={configWidth} bind:offsetHeight={configHeight}
          onpointerdown={(event) => event.stopPropagation()} onwheel={(event) => event.stopPropagation()}
          ondragover={(event) => event.preventDefault()} ondrop={(event) => drop(event)}>
          {#if reference.entry.name || reference.entry.creator || reference.entry.license}
            <p class="credit">{[reference.entry.name, reference.entry.creator, reference.entry.license].filter(Boolean).join(' · ')}</p>
          {/if}
          {#if crop?.id === reference.entry.id}
            <div class="row" role="group" aria-label="crop">
              <Button on_close={() => { void applyCrop(); }} disabled={loading}>apply crop</Button>
              <Button on_close={() => crop = undefined}>cancel crop</Button>
              <Button on_close={() => trim('left')}>trim left</Button><Button on_close={() => trim('right')}>trim right</Button>
              <Button on_close={() => trim('top')}>trim top</Button><Button on_close={() => trim('bottom')}>trim bottom</Button>
              <Button on_close={() => { if (crop) crop = { ...crop, rect: { x: 0, y: 0, width: 1, height: 1 } }; }}>reset crop</Button>
            </div>
          {:else}
            <div class="row" role="group" aria-label="size">
              <Button on_close={() => resize(reference.entry.id, 1 / 1.25)}>smaller</Button>
              <Button on_close={() => resize(reference.entry.id, 1.25)}>larger</Button>
              <Button on_close={() => resize(reference.entry.id, 0)}>default size</Button>
              <Button on_close={() => crop = { id: reference.entry.id, rect: { x: 0, y: 0, width: 1, height: 1 } }} disabled={!reference.blob}>crop</Button>
            </div>
            <div class="row" role="group" aria-label="image">
              {@render tools(reference.entry.id)}
              <Button on_close={() => remove(reference.entry.id)} disabled={loading}>delete reference</Button>
              {#if reference.entry.landing}<Button on_close={() => openAttribution(reference.entry.landing)}>view image source</Button>{/if}
            </div>
            <div class="row" role="group" aria-label="references">
              {@render tools()}
              <Button on_close={() => configId = undefined}>close</Button>
            </div>
          {/if}
          {#if loading}<p role="status">loading image…</p>{/if}
          {#if error}<p class="error" role="alert">{error}</p>{/if}
        </div>
      {/if}
    {/if}

    {#if !references.length && !browser}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="reference-float reference-tools" role="group" aria-label="reference tools" style={floatStyle(toolsAt)}
        onpointerdown={(event) => floatDown(event, 'tools')} onwheel={(event) => event.stopPropagation()}
        ondragover={(event) => event.preventDefault()} ondrop={(event) => drop(event)}>
        <div class="row">{@render tools()}<Button on_close={close}>close</Button></div>
        <p class="hint">or drop a photo here</p>
        {#if loading}<p role="status">loading image…</p>{/if}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
      </div>
    {/if}

    {#if browser}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="reference-float reference-browser" role="group" aria-label="image search" style={floatStyle(browserAt)}
        style:width={`${Math.max(0, Math.min(layerWidth - 2 * gap, 24.5 * cell))}px`} style:max-height={`${Math.max(0, layerHeight - 2 * gap)}px`}
        onpointerdown={(event) => floatDown(event, 'browser')} onwheel={(event) => event.stopPropagation()}
        ondragover={(event) => event.preventDefault()} ondrop={(event) => drop(event, browser?.replace)}>
        <div class="row" role="group" aria-label="image source">
          <Button on_close={() => provider = 'openverse'}>{provider === 'openverse' ? '✓ ' : ''}Openverse</Button>
          <Button on_close={() => provider = 'wikimedia'}>{provider === 'wikimedia' ? '✓ ' : ''}Wikimedia Commons</Button>
          <Button on_close={() => browser = undefined}>close search</Button>
        </div>
        <div class="search-row">
          <TextBox bind:this={searchBox} bind:value={query} label={`search ${provider === 'openverse' ? 'Openverse' : 'Wikimedia Commons'}`} placeholder="search images" rows={1} wrap="off" enterTrigger="/" />
          <Button on_close={() => { void search(); }} disabled={!query.trim() || loading}>search</Button>
        </div>
        {#if loading}<p role="status">loading…</p>{/if}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        {#if resultPanes.length}
          <div class="reference-results"><PanesBrowser panes={resultPanes} onchoose={(pane) => { void chooseResult(pane); }} disabled={loading} label="image results" /></div>
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; white-space: nowrap !important; border: 0 !important; }
  .reference-layer { position: absolute; inset: 0; z-index: 4; pointer-events: none; overflow: hidden; }
  .reference-pane { position: absolute; box-sizing: border-box; pointer-events: auto; touch-action: none; overflow: hidden; background: var(--background, #fff);
    border: 1px solid color-mix(in srgb, var(--primary, #111) 45%, transparent); box-shadow: 0 4px 18px rgb(0 0 0 / .2); cursor: grab; }
  .reference-pane:active { cursor: grabbing; }
  .reference-pane.selected { outline: 2px solid color-mix(in srgb, var(--primary, #111) 60%, transparent); outline-offset: 1px; }
  .reference-pane img { width: 100%; height: 100%; display: block; object-fit: fill; pointer-events: none; background: #fff; }
  .missing { display: grid; height: 100%; place-items: center; padding: 1rem; box-sizing: border-box; }
  .reference-config { position: absolute; top: 0; right: 0; }
  .reference-config :global(button) { min-width: var(--min-box, 40px); background: color-mix(in srgb, var(--background, #fff) 88%, transparent); }
  .reference-config svg { width: 1.05em; height: 1.05em; vertical-align: -.15em; }
  .resize-handle { position: absolute; right: 0; bottom: 0; width: calc(var(--min-box, 40px) * .6); height: calc(var(--min-box, 40px) * .6); cursor: nwse-resize; touch-action: none;
    background: linear-gradient(135deg, transparent 50%, color-mix(in srgb, var(--primary, #111) 55%, transparent) 50% 58%, transparent 58% 70%, color-mix(in srgb, var(--primary, #111) 55%, transparent) 70% 78%, transparent 78%); }
  /* Tool, config and search panes take only the room their controls need. */
  .reference-float { position: absolute; box-sizing: border-box; pointer-events: auto; max-width: calc(100% - var(--min-box, 40px) / 2); width: max-content;
    padding: calc(var(--min-box, 40px) / 8); overflow: auto; overscroll-behavior: contain; color: var(--primary, #111);
    background: color-mix(in srgb, var(--background, #fff) 96%, transparent); backdrop-filter: blur(8px);
    border: 1px solid color-mix(in srgb, var(--primary, #111) 30%, transparent); box-shadow: 0 6px 22px rgb(0 0 0 / .22); }
  .reference-tools, .reference-browser { cursor: move; }
  .reference-config-pane { max-width: min(calc(100% - var(--min-box, 40px) / 2), calc(var(--min-box, 40px) * 16)); }
  .row { display: flex; flex-wrap: wrap; gap: calc(var(--min-box, 40px) / 8); align-items: center; }
  .row + .row { margin-top: calc(var(--min-box, 40px) / 8); }
  .hint, .credit { margin: .3rem 0 0; opacity: .75; }
  .credit { margin: 0 0 .3rem; max-width: calc(var(--min-box, 40px) * 15); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .search-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: calc(var(--min-box, 40px) / 8); margin: calc(var(--min-box, 40px) / 8) 0; align-items: start; cursor: auto; }
  .reference-results { cursor: auto; }
  .crop-shade { position: absolute; inset: 0; background: rgb(0 0 0 / .45); pointer-events: none; }
  .crop-selection { position: absolute; box-sizing: border-box; border: 2px solid #fff; box-shadow: 0 0 0 1px #111; cursor: move; touch-action: none; background: transparent; backdrop-filter: brightness(2.2); }
  .crop-handle { position: absolute; width: 18px; height: 18px; border: 2px solid #111; background: #fff; border-radius: 50%; touch-action: none; }
  .crop-handle.nw { left: -10px; top: -10px; cursor: nwse-resize; } .crop-handle.ne { right: -10px; top: -10px; cursor: nesw-resize; }
  .crop-handle.sw { left: -10px; bottom: -10px; cursor: nesw-resize; } .crop-handle.se { right: -10px; bottom: -10px; cursor: nwse-resize; }
  .error { color: #c92a2a; margin: .3rem 0 0; }
</style>
