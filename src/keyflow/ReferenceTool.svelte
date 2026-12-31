<!--
  Reference panes: photographs floating over the drawing viewport, never exported. Each image is a
  Keyflow button (its keypath to its left) that the person drags, resizes (keeping its aspect) and
  organizes freely; choosing it opens its config. Cropping only narrows the part of the image shown.
  With no images, one small pane holds the tools (import, search). Search opens its own pane: a
  panes browser of results.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Button, Icon, PanesBrowser, TextBox, min_box, pane_size, type Pane, type TextBoxController } from '@legitminh/keyflow';
  import type { NewReference, ReferenceAsset, ReferenceHost } from '../references';
  import type { ReferenceSource, ReferenceView } from '../document/model';
  import { cropReference } from './image';
  import { fetchReferenceResult, searchOpenverse, searchWikimedia, type ReferenceSearchResult } from './search';

  let { editor, disabled = false, visible = $bindable(), onnotice }: {
    /** The drawing's editor, or a `ReferenceShelf`. */
    editor: ReferenceHost; disabled?: boolean;
    /** Whether the reference panes are shown. Defaults to shown when the drawing has references. */
    visible?: boolean;
    onnotice?: (message: string) => void;
  } = $props();
  const read = <T,>(...args: [...unknown[], T]): T => args[args.length - 1] as T;
  const initialEditor = () => editor, sourceEditor = initialEditor();
  untrack(() => { if (visible === undefined) visible = sourceEditor.references.length > 0; });

  let version = $state(0), layerWidth = $state(0), layerHeight = $state(0), layer = $state<HTMLDivElement>();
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
  /** Cropping: the reference, and its view and position before, for cancel. */
  let crop = $state<{ id: string; view?: ReferenceView; x: number; y: number }>();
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
  const FULL: ReferenceView = { x: 0, y: 0, width: 1, height: 1 };
  /**
   * A pane shows its view of the image. The whole image keeps its aspect: by default its longer side
   * is 12 grid cells, then the person's scale. The shown part fits the viewport. `x`, `y` place the
   * pane (its keypath, then the shown part).
   */
  function paneRect(reference: ReferenceAsset) {
    const view = reference.entry.view ?? FULL, base = pane_size(reference.entry.width, reference.entry.height, 12 * cell);
    let full = { width: base.width * reference.entry.scale, height: base.height * reference.entry.scale };
    const fit = Math.min(1, layerWidth ? layerWidth / (full.width * view.width) : 1, layerHeight ? layerHeight / (full.height * view.height) : 1);
    full = { width: full.width * fit, height: full.height * fit };
    const width = full.width * view.width, height = full.height * view.height;
    const x = Math.max(0, Math.min(Math.max(0, layerWidth - width), reference.entry.x * layerWidth));
    const y = Math.max(0, Math.min(Math.max(0, layerHeight - height), reference.entry.y * layerHeight));
    return { x, y, width, height, full, view, base };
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
  /** Where the shown image sits inside its pane, after the keypath; the crop editor lies over it. */
  let imageOffset = $state({ x: 0, y: 0 });
  $effect(() => {
    void version; void layerWidth; const id = crop?.id;
    if (!id || !layer) return;
    const pane = layer.querySelector<HTMLElement>(`[data-reference="${CSS.escape(id)}"]`), image = pane?.querySelector<HTMLElement>('.reference-image');
    if (!pane || !image) return;
    const a = pane.getBoundingClientRect(), b = image.getBoundingClientRect();
    imageOffset = { x: b.left - a.left, y: b.top - a.top };
  });

  // ---------------------------------------------------------------- pointer: move, resize, pinch
  type Gesture = { kind: 'move' | 'resize' | 'float' | 'crop'; id: string; element: HTMLElement; pointer: number; startX: number; startY: number; x: number; y: number;
    width: number; height: number; base: number; handle?: string; view?: ReferenceView; moved: boolean };
  let gesture: Gesture | undefined, tapBlocked = false;
  const points = new Map<number, { x: number; y: number }>();
  let pinch: { id: string; distance: number; scale: number } | undefined;
  const ownControl = (target: EventTarget | null) => (target as Element | null)?.closest?.('.reference-controls, input, textarea, [contenteditable], .reference-results');

  function paneDown(event: PointerEvent, reference: ReferenceAsset, kind: 'move' | 'resize' = 'move') {
    event.stopPropagation(); tapBlocked = false;
    if (kind === 'move' && ownControl(event.target)) return;
    const rect = paneRect(reference), element = event.currentTarget as HTMLElement;
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (kind === 'resize') { event.preventDefault(); element.setPointerCapture(event.pointerId); }
    if (points.size === 1) gesture = { kind, id: reference.entry.id, element, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: rect.x, y: rect.y,
      width: rect.width, height: rect.height, base: rect.base.width * rect.view.width, moved: false };
    else if (points.size === 2) {
      const [a, b] = [...points.values()];
      pinch = { id: reference.entry.id, distance: Math.hypot(a.x - b.x, a.y - b.y), scale: reference.entry.scale }; gesture = undefined;
    }
  }
  function floatDown(event: PointerEvent, which: 'tools' | 'browser') {
    event.stopPropagation();
    if ((event.target as Element | null)?.closest?.('button, input, textarea, [contenteditable], .reference-results')) return;
    event.preventDefault();
    const element = event.currentTarget as HTMLElement, box = element.getBoundingClientRect(), parent = element.parentElement!.getBoundingClientRect();
    element.setPointerCapture(event.pointerId);
    gesture = { kind: 'float', id: which, element, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: box.left - parent.left, y: box.top - parent.top,
      width: box.width, height: box.height, base: 0, moved: false };
  }
  function cropDown(event: PointerEvent, reference: ReferenceAsset, handle: string) {
    event.preventDefault(); event.stopPropagation();
    const rect = paneRect(reference), element = event.currentTarget as HTMLElement;
    element.setPointerCapture(event.pointerId);
    gesture = { kind: 'crop', id: reference.entry.id, element, pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: rect.x, y: rect.y,
      width: rect.full.width, height: rect.full.height, base: 0, handle, view: { ...rect.view }, moved: false };
  }
  function pointerMove(event: PointerEvent) {
    if (points.has(event.pointerId)) points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && points.size >= 2) {
      const [a, b] = [...points.values()];
      editor.updateReference(pinch.id, { scale: pinch.scale * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.distance) }); return;
    }
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const dx = event.clientX - gesture.startX, dy = event.clientY - gesture.startY;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    if (!gesture.moved && gesture.kind === 'move') {
      // A drag, not a tap: hold the pointer here so the image button is not chosen on release.
      try { gesture.element.setPointerCapture(event.pointerId); } catch { /* the pointer already ended */ }
    }
    gesture.moved = true;
    if (gesture.kind === 'resize') {
      // The corner follows the pointer along the pane's diagonal: the aspect never changes.
      const aspect = gesture.width / gesture.height, width = Math.max(2 * cell, gesture.width + (dx + dy * aspect) / 2);
      editor.updateReference(gesture.id, { scale: width / gesture.base }); return;
    }
    if (gesture.kind === 'crop') { dragCrop(gesture, dx, dy); return; }
    const x = Math.max(0, Math.min(layerWidth - gesture.width, gesture.x + dx)), y = Math.max(0, Math.min(layerHeight - gesture.height, gesture.y + dy));
    if (gesture.kind === 'float') { if (gesture.id === 'tools') toolsAt = { x, y }; else browserAt = { x, y }; return; }
    editor.updateReference(gesture.id, { x: x / Math.max(1, layerWidth), y: y / Math.max(1, layerHeight) });
  }
  function pointerUp(event: PointerEvent) {
    points.delete(event.pointerId);
    if (points.size < 2) pinch = undefined;
    if (points.size) return;
    // The click that ends a drag, resize or crop drag must not also choose the image.
    if (gesture?.moved || gesture?.kind === 'resize' || gesture?.kind === 'crop') tapBlocked = true;
    gesture = undefined;
  }
  function paneWheel(event: WheelEvent, reference: ReferenceAsset) {
    event.preventDefault(); event.stopPropagation();
    editor.updateReference(reference.entry.id, { scale: reference.entry.scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .004) });
  }

  function chooseImage(id: string) {
    // A drag, resize or crop that ended on the image does not also choose it.
    if (disabled || crop?.id === id) return;
    editor.selectReference(id);
    if (crop && crop.id !== id) finishCrop();
    configId = configId === id ? undefined : id;
  }
  function resize(id: string, factor: number) {
    const reference = editor.references.find((item) => item.entry.id === id);
    if (reference) editor.updateReference(id, { scale: factor ? reference.entry.scale * factor : 1 });
  }

  // ---------------------------------------------------------------- crop: a view of the whole image
  const MIN_VIEW = 0.05, STEP = 0.02;
  /** Show `next` of the image while the image itself stays put: moving a left or top edge moves the pane. */
  function setView(id: string, next: ReferenceView) {
    const reference = editor.references.find((item) => item.entry.id === id);
    if (!reference) return;
    const rect = paneRect(reference), current = rect.view;
    editor.updateReference(id, { view: next,
      x: (rect.x + (next.x - current.x) * rect.full.width) / Math.max(1, layerWidth),
      y: (rect.y + (next.y - current.y) * rect.full.height) / Math.max(1, layerHeight) });
  }
  /** An arrow moves its edge one step inward; meeting the opposite edge, the edge returns to the image's own. */
  function stepEdge(id: string, side: 'left' | 'right' | 'top' | 'bottom') {
    const reference = editor.references.find((item) => item.entry.id === id);
    if (!reference) return;
    const view = { ...(reference.entry.view ?? FULL) };
    if (side === 'left') { const right = view.x + view.width; view.x = right - view.x - STEP < MIN_VIEW ? 0 : view.x + STEP; view.width = right - view.x; }
    if (side === 'top') { const bottom = view.y + view.height; view.y = bottom - view.y - STEP < MIN_VIEW ? 0 : view.y + STEP; view.height = bottom - view.y; }
    if (side === 'right') view.width = view.width - STEP < MIN_VIEW ? 1 - view.x : view.width - STEP;
    if (side === 'bottom') view.height = view.height - STEP < MIN_VIEW ? 1 - view.y : view.height - STEP;
    setView(id, view);
  }
  function dragCrop(g: Gesture, dx: number, dy: number) {
    const from = g.view!, fx = dx / g.width, fy = dy / g.height, handle = g.handle!;
    let { x, y, width, height } = from;
    if (handle.includes('w')) { x = Math.max(0, Math.min(from.x + from.width - MIN_VIEW, from.x + fx)); width = from.x + from.width - x; }
    if (handle.includes('e')) width = Math.max(MIN_VIEW, Math.min(1 - from.x, from.width + fx));
    if (handle.includes('n')) { y = Math.max(0, Math.min(from.y + from.height - MIN_VIEW, from.y + fy)); height = from.y + from.height - y; }
    if (handle.includes('s')) height = Math.max(MIN_VIEW, Math.min(1 - from.y, from.height + fy));
    setView(g.id, { x, y, width, height });
  }
  function startCrop(reference: ReferenceAsset) {
    crop = { id: reference.entry.id, view: reference.entry.view ? { ...reference.entry.view } : undefined, x: reference.entry.x, y: reference.entry.y };
  }
  function finishCrop() { if (crop) onnotice?.('reference crop set.'); crop = undefined; }
  function cancelCrop() {
    if (!crop) return;
    editor.updateReference(crop.id, { view: crop.view ?? FULL, x: crop.x, y: crop.y });
    crop = undefined;
  }
  function resetCrop(id: string) { setView(id, FULL); }

  // ---------------------------------------------------------------- adding and replacing images
  /** The whole picture, aspect kept, as a portable PNG. Cropping is a later choice in the config. */
  async function store(blob: Blob, metadata: Omit<NewReference, 'blob' | 'width' | 'height'>, replace?: string) {
    const output = await cropReference(blob, FULL);
    const data: NewReference = { ...output, ...metadata };
    const current = replace ? references.find((item) => item.entry.id === replace) : undefined;
    if (current) editor.replaceReference(current.entry.id, data);
    else {
      const added = editor.addReference(data);
      // New panes open at the top right of the viewport, a little further down for each one.
      const rect = paneRect(added), offset = ((editor.references.length - 1) % 6) * cell;
      editor.updateReference(added.entry.id, { x: Math.max(0, layerWidth - rect.width - 2 * cell) / Math.max(1, layerWidth), y: (gap + offset) / Math.max(1, layerHeight) });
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

  function remove(id: string) {
    editor.removeReference(id); onnotice?.('reference deleted.');
    configId = undefined; if (crop?.id === id) crop = undefined;
  }
  function openAttribution(url?: string) { if (url) window.open(url, '_blank', 'noopener,noreferrer'); }
  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || (!crop && !configId && !browser)) return;
    if ((event.target as Element | null)?.closest?.('textarea, input')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (crop) cancelCrop(); else if (configId) configId = undefined; else browser = undefined;
  }
  /** Whether each crop arrow fits outside its edge in the viewport. */
  const arrowRoom = (rect: ReturnType<typeof paneRect>) => {
    const left = rect.x + imageOffset.x, top = rect.y + imageOffset.y;
    return { left: left > 2 * cell, right: left + rect.width < layerWidth - 2 * cell, top: top > cell, bottom: top + rect.height < layerHeight - cell };
  };
  const imageStyle = (rect: ReturnType<typeof paneRect>) =>
    `width:${rect.full.width}px;height:${rect.full.height}px;left:${-rect.view.x * rect.full.width}px;top:${-rect.view.y * rect.full.height}px`;
</script>

<svelte:window onpointermove={pointerMove} onpointerup={pointerUp} onpointercancel={pointerUp} onkeydown={escape} />

<input bind:this={upload} class="visually-hidden" type="file" accept="image/*" tabindex="-1" aria-label="reference image file"
  onchange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void acceptFile(file, uploadFor.replace); }} />

{#snippet tools(replace?: string)}
  <Button on_close={() => chooseFile(replace)} disabled={disabled || loading}>{replace ? 'replace with image' : 'import new image'}</Button>
  <Button on_close={() => openSearch(replace)} disabled={disabled}>{replace ? 'replace from search' : 'search new image'}</Button>
{/snippet}

<div class="reference-layer" aria-label="reference images" bind:this={layer} bind:clientWidth={layerWidth} bind:clientHeight={layerHeight}>
  {#if visible}
    {#each references as reference (reference.entry.id)}
      {@const rect = paneRect(reference)}
      {@const cropping = crop?.id === reference.entry.id}
      {@const label = reference.entry.name ? `reference ${reference.entry.name}` : 'drawing reference'}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="reference-pane" class:selected={selected?.entry.id === reference.entry.id} class:cropping data-reference={reference.entry.id} role="group" aria-label={label}
        style:left={`${rect.x}px`} style:top={`${rect.y}px`}
        onpointerdown={(event) => paneDown(event, reference)} onclickcapture={(event) => { if (tapBlocked) { tapBlocked = false; event.stopPropagation(); event.preventDefault(); } }} onwheel={(event) => paneWheel(event, reference)}
        ondragover={(event) => event.preventDefault()} ondrop={(event) => drop(event, reference.entry.id)}>
        <!-- The image is the button: its keypath sits to its left, and choosing either opens the config. -->
        <Button on_close={() => chooseImage(reference.entry.id)} {disabled}>
          <span class="reference-image" style:width={`${rect.width}px`} style:height={`${rect.height}px`}>
            <span class="visually-hidden">{configId === reference.entry.id ? `close ${label} config` : `configure ${label}`}</span>
            {#if urlFor(reference)}<img src={urlFor(reference)} alt="" draggable="false" decoding="async" style={imageStyle(rect)} />
            {:else}<span class="missing">reference missing</span>{/if}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            {#if !cropping}<span class="resize-handle" aria-hidden="true" onpointerdown={(event) => paneDown(event, reference, 'resize')}></span>{/if}
          </span>
        </Button>
        {#if cropping}
          <!-- The whole image stays faintly visible around the part shown; arrows move each edge inward. -->
          <div class="crop-editor reference-controls" role="group" aria-label="crop" style:left={`${imageOffset.x}px`} style:top={`${imageOffset.y}px`}
            style:width={`${rect.width}px`} style:height={`${rect.height}px`}>
            {#if urlFor(reference)}<img class="crop-ghost" src={urlFor(reference)} alt="" draggable="false" style={imageStyle(rect)} />{/if}
            <span class="crop-frame">{#if urlFor(reference)}<img src={urlFor(reference)} alt="" draggable="false" decoding="async" style={imageStyle(rect)} />{/if}</span>
            {#each ['nw', 'ne', 'sw', 'se'] as handle}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <span class={`crop-handle ${handle}`} onpointerdown={(event) => cropDown(event, reference, handle)}></span>
            {/each}
            {#each [['left', 'arrow-right'], ['right', 'arrow-left'], ['top', 'arrow-down'], ['bottom', 'arrow-up']] as [side, icon] (side)}
              <!-- Outside its edge when there is room in the viewport, otherwise just inside. -->
              <span class={`crop-arrow ${side}`} class:inside={!arrowRoom(rect)[side as 'left']}>
                <Button repeat on_close={() => stepEdge(reference.entry.id, side as 'left' | 'right' | 'top' | 'bottom')} {disabled}>
                  <Icon name={icon as 'arrow-right'} label={`move ${side} edge in`} />
                </Button>
              </span>
            {/each}
          </div>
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
              <Button on_close={finishCrop}>done</Button>
              <Button on_close={() => resetCrop(reference.entry.id)}>reset crop</Button>
              <Button on_close={cancelCrop}>cancel crop</Button>
            </div>
            <p class="hint">hold an arrow to keep moving its edge; past the far edge it starts over.</p>
          {:else}
            <div class="row" role="group" aria-label="size">
              <Button repeat on_close={() => resize(reference.entry.id, 1 / 1.03)}>smaller</Button>
              <Button repeat on_close={() => resize(reference.entry.id, 1.03)}>larger</Button>
              <Button on_close={() => resize(reference.entry.id, 0)}>default size</Button>
              <Button on_close={() => startCrop(reference)} disabled={!reference.blob}>crop</Button>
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
  /* No frame: the pane is its keypath and its image. */
  .reference-pane { position: absolute; pointer-events: auto; touch-action: none; cursor: grab; }
  .reference-pane:active { cursor: grabbing; }
  .reference-pane :global(button) { display: block; padding: 0; cursor: inherit; }
  /* The keypath sits left of the image and is only as tall as one key. */
  .reference-pane :global(.button) { flex-wrap: nowrap; align-items: flex-start; }
  .reference-pane :global(.content), .reference-pane :global(.colored .content) { flex: none; background: none; line-height: 0; }
  .reference-image { position: relative; display: block; overflow: hidden; }
  .reference-image img { position: absolute; display: block; max-width: none; pointer-events: none; }
  .missing { display: grid; height: 100%; place-items: center; padding: 1rem; box-sizing: border-box; line-height: 1.3; background: color-mix(in srgb, var(--primary, #111) 8%, var(--background, #fff)); }
  .resize-handle { position: absolute; right: 0; bottom: 0; width: calc(var(--min-box, 40px) * .6); height: calc(var(--min-box, 40px) * .6); cursor: nwse-resize; touch-action: none;
    opacity: 0; transition: opacity .12s ease;
    background: linear-gradient(135deg, transparent 50%, color-mix(in srgb, var(--primary, #111) 60%, transparent) 50% 58%, transparent 58% 70%, color-mix(in srgb, var(--primary, #111) 60%, transparent) 70% 78%, transparent 78%); }
  .reference-pane:hover .resize-handle, .reference-pane.selected .resize-handle { opacity: 1; }
  /* Crop editor over the shown part: the whole image faint around it, its frame, corner handles and edge arrows. */
  .crop-editor { position: absolute; box-sizing: border-box; }
  .crop-ghost { position: absolute; max-width: none; pointer-events: none; opacity: .35; }
  .crop-frame { position: absolute; inset: 0; overflow: hidden; box-shadow: inset 0 0 0 2px #fff, 0 0 0 1px #111; pointer-events: none; }
  .crop-frame img { position: absolute; max-width: none; z-index: -1; }
  .crop-handle { position: absolute; width: 18px; height: 18px; border: 2px solid #111; background: #fff; border-radius: 50%; touch-action: none; z-index: 1; }
  .crop-handle.nw { left: -10px; top: -10px; cursor: nwse-resize; } .crop-handle.ne { right: -10px; top: -10px; cursor: nesw-resize; }
  .crop-handle.sw { left: -10px; bottom: -10px; cursor: nesw-resize; } .crop-handle.se { right: -10px; bottom: -10px; cursor: nwse-resize; }
  .crop-arrow { position: absolute; z-index: 2; }
  /* Each arrow sits just outside its edge's midpoint, pointing in, so arrows never cover the image or each other. */
  .crop-arrow.left { right: calc(100% + 4px); top: 50%; transform: translateY(-50%); }
  .crop-arrow.right { left: calc(100% + 4px); top: 50%; transform: translateY(-50%); }
  .crop-arrow.top { bottom: calc(100% + 4px); left: 50%; transform: translateX(-50%); }
  .crop-arrow.bottom { top: calc(100% + 4px); left: 50%; transform: translateX(-50%); }
  .crop-arrow.left.inside { right: auto; left: 4px; } .crop-arrow.right.inside { left: auto; right: 4px; }
  .crop-arrow.top.inside { bottom: auto; top: 4px; } .crop-arrow.bottom.inside { top: auto; bottom: 4px; }
  .crop-arrow :global(button) { background: color-mix(in srgb, var(--background, #fff) 85%, transparent); }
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
  .error { color: #c92a2a; margin: .3rem 0 0; }
  @media (prefers-reduced-motion: reduce) { .resize-handle { transition: none; } }
</style>
