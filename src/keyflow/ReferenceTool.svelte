<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { Button, InputFrame, TextBox } from '@legitminh/keyflow';
  import type { NewReference, ReferenceAsset, VisualEditor } from '../editor';
  import type { ReferenceSource } from '../document/model';
  import { cropReference, imageElement, type CropRect } from './image';
  import { fetchReferenceResult, searchOpenverse, searchWikimedia, type ReferenceSearchResult } from './search';

  let { editor, disabled = false, onnotice }: { editor: VisualEditor; disabled?: boolean; onnotice?: (message: string) => void } = $props();
  const read = <T,>(...args: [...unknown[], T]): T => args[args.length - 1] as T;
  let version = $state(0), setup = $state(false), stage = $state<HTMLDivElement>(), cropStage = $state<HTMLDivElement>();
  let provider = $state<'openverse' | 'wikimedia'>('openverse'), query = $state(''), results = $state<ReferenceSearchResult[]>([]);
  let loading = $state(false), error = $state(''), candidate = $state.raw<Blob>(), candidateUrl = $state('');
  let candidateName = $state('reference'), candidateSource = $state<ReferenceSource>('upload'), candidateCreator = $state<string>(), candidateLicense = $state<string>(), candidateLanding = $state<string>();
  let naturalWidth = $state(1), naturalHeight = $state(1), crop = $state<CropRect>({ x: 0, y: 0, width: 1, height: 1 });
  let wasOpen = false, stageOverflow = $state(false);
  const references = $derived(read(version, [...editor.references]));
  const selected = $derived(read(version, editor.activeReference));
  const urls = new Map<string, string>();
  const urlFor = (reference: ReferenceAsset) => {
    if (!reference.blob) return '';
    const key = `${reference.entry.id}:${reference.version}`;
    let url = urls.get(key);
    if (!url) { url = URL.createObjectURL(reference.blob); urls.set(key, url); }
    return url;
  };
  const initialEditor = () => editor, sourceEditor = initialEditor();
  const off = sourceEditor.on((change) => { if (change === 'references' || change === 'state') version++; });
  onDestroy(() => { off(); for (const url of urls.values()) URL.revokeObjectURL(url); if (candidateUrl) URL.revokeObjectURL(candidateUrl); });

  function clearCandidate() {
    if (candidateUrl) URL.revokeObjectURL(candidateUrl);
    candidate = undefined; candidateUrl = ''; naturalWidth = naturalHeight = 1;
    crop = { x: 0, y: 0, width: 1, height: 1 };
  }
  async function setCandidate(blob: Blob, metadata: { name?: string; source?: ReferenceSource; creator?: string; license?: string; landing?: string } = {}) {
    clearCandidate(); error = '';
    const loaded = await imageElement(blob);
    candidate = blob; candidateUrl = loaded.url; naturalWidth = loaded.image.naturalWidth; naturalHeight = loaded.image.naturalHeight;
    candidateName = metadata.name?.replace(/\.[^.]+$/, '').trim() || 'reference'; candidateSource = metadata.source ?? 'upload';
    candidateCreator = metadata.creator; candidateLicense = metadata.license; candidateLanding = metadata.landing;
    setTimeout(checkOverflow);
  }
  async function loadSelected() {
    const current = editor.activeReference;
    if (!current?.blob) { clearCandidate(); return; }
    await setCandidate(current.blob, { name: current.entry.name, source: current.entry.source, creator: current.entry.creator, license: current.entry.license, landing: current.entry.landing });
  }
  export function open() { if (!disabled) setup = true; }
  export function close() { setup = false; }

  $effect(() => {
    const open = setup;
    if (open && !wasOpen) untrack(() => { void loadSelected(); setTimeout(checkOverflow); });
    wasOpen = open;
  });
  function checkOverflow() { if (stage) stageOverflow = stage.scrollHeight > stage.clientHeight + 1; }

  async function acceptFile(file: File) {
    if (!file.type.startsWith('image/')) { error = 'choose an image file.'; return; }
    if (file.size > 50 * 1024 * 1024) { error = 'choose an image smaller than 50 MB.'; return; }
    try { await setCandidate(file, { name: file.name, source: 'upload' }); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  function drop(event: DragEvent) { event.preventDefault(); const file = event.dataTransfer?.files?.[0]; if (file) void acceptFile(file); }

  async function search() {
    const text = query.trim(); if (!text || loading) return;
    loading = true; error = ''; results = [];
    try { results = provider === 'openverse' ? await searchOpenverse(text) : await searchWikimedia(text); if (!results.length) error = 'no images matched. try different words.'; }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { loading = false; setTimeout(checkOverflow); }
  }
  async function chooseResult(result: ReferenceSearchResult) {
    loading = true; error = '';
    try { await setCandidate(await fetchReferenceResult(result), { name: result.title, source: result.source, creator: result.creator, license: result.license, landing: result.landing }); }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { loading = false; }
  }

  let cropGesture: { handle: string; startX: number; startY: number; crop: CropRect } | undefined;
  function beginCrop(event: PointerEvent, handle: string) {
    event.preventDefault(); event.stopPropagation();
    cropGesture = { handle, startX: event.clientX, startY: event.clientY, crop: { ...crop } };
  }
  function moveCrop(event: PointerEvent) {
    if (!cropGesture || !cropStage) return;
    const dx = (event.clientX - cropGesture.startX) / cropStage.clientWidth, dy = (event.clientY - cropGesture.startY) / cropStage.clientHeight;
    const from = cropGesture.crop, min = 0.03; let { x, y, width, height } = from;
    if (cropGesture.handle === 'move') { x = Math.max(0, Math.min(1 - width, from.x + dx)); y = Math.max(0, Math.min(1 - height, from.y + dy)); }
    else {
      if (cropGesture.handle.includes('w')) { x = Math.max(0, Math.min(from.x + from.width - min, from.x + dx)); width = from.width + from.x - x; }
      if (cropGesture.handle.includes('e')) width = Math.max(min, Math.min(1 - from.x, from.width + dx));
      if (cropGesture.handle.includes('n')) { y = Math.max(0, Math.min(from.y + from.height - min, from.y + dy)); height = from.height + from.y - y; }
      if (cropGesture.handle.includes('s')) height = Math.max(min, Math.min(1 - from.y, from.height + dy));
    }
    crop = { x, y, width, height };
  }
  function nudgeCrop(side: 'left' | 'right' | 'top' | 'bottom') {
    const step = 0.04, next = { ...crop };
    if (side === 'left') { const amount = Math.min(step, next.width - 0.08); next.x += amount; next.width -= amount; }
    if (side === 'right') next.width = Math.max(0.08, next.width - step);
    if (side === 'top') { const amount = Math.min(step, next.height - 0.08); next.y += amount; next.height -= amount; }
    if (side === 'bottom') next.height = Math.max(0.08, next.height - step);
    crop = next;
  }
  const cropStyle = $derived(`left:${crop.x * 100}%;top:${crop.y * 100}%;width:${crop.width * 100}%;height:${crop.height * 100}%`);

  async function commit(mode: 'replace' | 'add') {
    if (!candidate || loading) return;
    loading = true; error = '';
    try {
      const output = await cropReference(candidate, crop);
      const data: NewReference = { ...output, name: candidateName, source: candidateSource, creator: candidateCreator, license: candidateLicense, landing: candidateLanding };
      const current = editor.activeReference;
      if (mode === 'replace' && current) editor.replaceReference(current.entry.id, data); else editor.addReference(data);
      editor.setState({ tool: 'reference' }); setup = false; onnotice?.(mode === 'replace' ? 'reference replaced.' : 'reference added.');
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { loading = false; }
  }
  function removeSelected() {
    const current = editor.activeReference; if (!current) return;
    editor.removeReference(current.entry.id); onnotice?.('reference deleted.');
    if (editor.references.length) void loadSelected(); else { clearCandidate(); setup = false; }
  }

  let drag: { id: string; offsetX: number; offsetY: number; parent: DOMRect; width: number; height: number } | undefined;
  const points = new Map<number, { x: number; y: number }>();
  let pinch: { id: string; distance: number; scale: number } | undefined;
  function referenceDown(event: PointerEvent, reference: ReferenceAsset) {
    if ((event.target as Element).closest('button')) { event.stopPropagation(); return; }
    event.preventDefault(); event.stopPropagation(); editor.selectReference(reference.entry.id);
    const element = event.currentTarget as HTMLElement, parent = element.parentElement!.getBoundingClientRect(), rect = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId); points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (points.size === 1) drag = { id: reference.entry.id, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, parent, width: rect.width, height: rect.height };
    else if (points.size === 2) { const [a, b] = [...points.values()]; pinch = { id: reference.entry.id, distance: Math.hypot(a.x - b.x, a.y - b.y), scale: reference.entry.scale }; drag = undefined; }
  }
  function referenceMove(event: PointerEvent) {
    if (!points.has(event.pointerId)) return;
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && points.size >= 2) { const [a, b] = [...points.values()], distance = Math.hypot(a.x - b.x, a.y - b.y); editor.updateReference(pinch.id, { scale: pinch.scale * distance / Math.max(1, pinch.distance) }); return; }
    if (!drag) return;
    const maxX = Math.max(1, drag.parent.width - drag.width), maxY = Math.max(1, drag.parent.height - drag.height);
    editor.updateReference(drag.id, { x: Math.max(0, Math.min(maxX, event.clientX - drag.parent.left - drag.offsetX)) / drag.parent.width,
      y: Math.max(0, Math.min(maxY, event.clientY - drag.parent.top - drag.offsetY)) / drag.parent.height });
  }
  function referenceUp(event: PointerEvent) { points.delete(event.pointerId); if (points.size < 2) pinch = undefined; if (!points.size) drag = undefined; }
  function referenceWheel(event: WheelEvent, reference: ReferenceAsset) { event.preventDefault(); event.stopPropagation(); editor.updateReference(reference.entry.id, { scale: reference.entry.scale * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * .004) }); }
  function openAttribution(url?: string) { if (url) window.open(url, '_blank', 'noopener,noreferrer'); }
</script>

<svelte:window onpointermove={(event) => { moveCrop(event); referenceMove(event); }}
  onpointerup={(event) => { cropGesture = undefined; referenceUp(event); }} onpointercancel={(event) => { cropGesture = undefined; referenceUp(event); }}
  onkeydown={(event) => { if (setup && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); setup = false; } }} />

<div class="reference-layer" aria-label="reference images">
  {#each references as reference (reference.entry.id)}
    <div class="reference-window" class:selected={selected?.entry.id === reference.entry.id} role="group" aria-label={reference.entry.name ? `reference ${reference.entry.name}` : 'drawing reference'}
      style:left={`${reference.entry.x * 100}%`} style:top={`${reference.entry.y * 100}%`} style:--reference-scale={reference.entry.scale}
      style:aspect-ratio={`${reference.entry.width} / ${reference.entry.height}`}
      onpointerdown={(event) => referenceDown(event, reference)} onpointermove={referenceMove} onpointerup={referenceUp} onpointercancel={referenceUp}
      onwheel={(event) => referenceWheel(event, reference)}>
      {#if urlFor(reference)}<img src={urlFor(reference)} alt={reference.entry.name ? `reference: ${reference.entry.name}` : 'drawing reference'} draggable="false" />
      {:else}<span class="missing">reference missing</span>{/if}
      <span class="reference-config"><Button on_close={() => { editor.selectReference(reference.entry.id); setup = true; }} disabled={disabled}>
        <span class="visually-hidden">configure reference</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>
      </Button></span>
    </div>
  {/each}
</div>

<InputFrame active={setup} name="reference setup">
  <div class="reference-setup" hidden={!setup} role="dialog" aria-modal="true" aria-label="reference setup" tabindex="-1"
    onpointerdown={(event) => event.stopPropagation()} onwheel={(event) => event.stopPropagation()}>
    <div class="reference-stage" bind:this={stage} onscroll={checkOverflow}>
      <div class="stage-actions"><Button on_close={() => setup = false}>back</Button></div>
      <h2>reference setup</h2>
      {#if references.length > 1}
        <div class="reference-list" role="group" aria-label="references">
          {#each references as reference, index (reference.entry.id)}
            <Button on_close={() => { editor.selectReference(reference.entry.id); void loadSelected(); }}>{selected?.entry.id === reference.entry.id ? '✓ ' : ''}{reference.entry.name || `reference ${index + 1}`}</Button>
          {/each}
        </div>
      {/if}
      <div class="source-row" role="group" aria-label="image source">
        <span class="upload-action"><Button on_close={() => document.getElementById(`reference-upload-${editor.base}`)?.click()}>upload image</Button></span>
        <Button on_close={() => provider = 'openverse'}>{provider === 'openverse' ? '✓ ' : ''}Openverse</Button>
        <Button on_close={() => provider = 'wikimedia'}>{provider === 'wikimedia' ? '✓ ' : ''}Wikimedia Commons</Button>
      </div>
      <input id={`reference-upload-${editor.base}`} class="visually-hidden" type="file" accept="image/*" tabindex="-1"
        onchange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void acceptFile(file); }} />

      <div class="drop-zone" role="group" aria-label="drop image" ondragover={(event) => event.preventDefault()} ondrop={drop}>
        drop a photo here, or search openly licensed images
      </div>
      <div class="search-row">
        <TextBox bind:value={query} label={`search ${provider === 'openverse' ? 'Openverse' : 'Wikimedia Commons'}`} placeholder="search images" rows={1} wrap="off" enterTrigger="/" />
        <Button on_close={() => { void search(); }} disabled={!query.trim() || loading}>search</Button>
      </div>
      {#if loading}<p role="status">loading image…</p>{/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      {#if results.length && !candidate}
        <div class="results" aria-label="image results">
          {#each results as result (result.id)}
            <Button on_close={() => { void chooseResult(result); }} disabled={loading}>
              <span class="result"><img src={result.preview} alt="" loading="lazy" /><span>{result.title}<small>{result.creator || result.license || result.source}</small></span></span>
            </Button>
          {/each}
        </div>
      {/if}

      {#if candidate && candidateUrl}
        <div class="crop-wrap">
          <p>drag the crop or its corners. scroll or pinch the finished reference to zoom it.</p>
          <div class="crop-stage" bind:this={cropStage} style:aspect-ratio={`${naturalWidth} / ${naturalHeight}`}>
            <img src={candidateUrl} alt="crop preview" draggable="false" />
            <div class="crop-shade"></div>
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="crop-selection" style={cropStyle} role="group" aria-label="crop selection" onpointerdown={(event) => beginCrop(event, 'move')}>
              {#each ['nw', 'ne', 'sw', 'se'] as handle}
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <span class={`crop-handle ${handle}`} onpointerdown={(event) => beginCrop(event, handle)}></span>
              {/each}
            </div>
          </div>
          <div class="crop-actions" role="group" aria-label="crop controls">
            <Button on_close={() => nudgeCrop('left')}>trim left</Button><Button on_close={() => nudgeCrop('right')}>trim right</Button>
            <Button on_close={() => nudgeCrop('top')}>trim top</Button><Button on_close={() => nudgeCrop('bottom')}>trim bottom</Button>
            <Button on_close={() => crop = { x: 0, y: 0, width: 1, height: 1 }}>reset crop</Button>
          </div>
          {#if candidateCreator || candidateLicense}<p class="credit">{[candidateCreator, candidateLicense].filter(Boolean).join(' · ')}</p>{/if}
          {#if candidateLanding}<Button on_close={() => openAttribution(candidateLanding)}>view image source</Button>{/if}
          <div class="confirm-actions">
            {#if selected}<Button on_close={() => { void commit('replace'); }} disabled={loading}>replace selected reference</Button>{/if}
            <Button on_close={() => { void commit('add'); }} disabled={loading}>{selected ? 'save as additional reference' : 'use reference'}</Button>
            <Button on_close={clearCandidate} disabled={loading}>choose another image</Button>
          </div>
        </div>
      {/if}
      {#if selected}<div class="delete-actions"><Button on_close={removeSelected} disabled={loading}>delete selected reference</Button></div>{/if}
      {#if stageOverflow}<div class="stage-actions bottom"><Button on_close={() => setup = false}>back</Button></div>{/if}
    </div>
  </div>
</InputFrame>

<style>
  .visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip: rect(0,0,0,0) !important; white-space: nowrap !important; border: 0 !important; }
  .reference-layer { position: absolute; inset: 0; z-index: 4; pointer-events: none; overflow: hidden; }
  .reference-window { --reference-width: clamp(120px, 22vw, 280px); position: absolute; width: calc(var(--reference-width) * var(--reference-scale)); max-width: 78%; max-height: 78%;
    pointer-events: auto; touch-action: none; overflow: hidden; background: var(--background, #fff); border: 1px solid color-mix(in srgb, var(--primary, #111) 45%, transparent);
    box-shadow: 0 4px 18px rgb(0 0 0 / .2); cursor: grab; transform-origin: top left; }
  .reference-window:active { cursor: grabbing; }
  .reference-window.selected { outline: 2px solid color-mix(in srgb, var(--primary, #111) 60%, transparent); outline-offset: 1px; }
  .reference-window img { width: 100%; height: 100%; display: block; object-fit: contain; pointer-events: none; background: #fff; }
  .missing { display: grid; min-height: 96px; place-items: center; padding: 1rem; }
  .reference-config { position: absolute; top: 4px; right: 4px; opacity: 0; transform: translateY(-2px); transition: opacity .14s ease, transform .14s ease; }
  .reference-window:hover .reference-config, .reference-window:focus-within .reference-config, .reference-window.selected .reference-config { opacity: 1; transform: none; }
  .reference-config :global(button) { min-width: var(--min-box, 40px); min-height: var(--min-box, 40px); background: color-mix(in srgb, var(--background, #fff) 88%, transparent); }
  .reference-config svg { width: 1.05em; height: 1.05em; }
  .reference-setup { position: absolute; inset: 0; z-index: 20; min-width: 0; min-height: 0; color: var(--primary, #111); background: color-mix(in srgb, var(--background, #fff) 96%, transparent); backdrop-filter: blur(8px); }
  .reference-stage { width: 100%; height: 100%; box-sizing: border-box; overflow: auto; overscroll-behavior: contain; padding: max(10px, calc(var(--min-box, 40px) * .3)); }
  .reference-stage h2 { margin: .35rem 0 .75rem; font-size: 1rem; font-weight: 600; }
  .stage-actions, .source-row, .reference-list, .crop-actions, .confirm-actions, .delete-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .stage-actions { width: max-content; } .stage-actions.bottom { margin-top: 1rem; }
  .source-row, .reference-list { margin-bottom: .65rem; }
  .drop-zone { display: grid; place-items: center; min-height: calc(var(--min-box, 40px) * 2); padding: 1rem; border: 1px dashed color-mix(in srgb, var(--primary, #111) 45%, transparent); background: color-mix(in srgb, var(--primary, #111) 5%, transparent); text-align: center; }
  .search-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; margin: .65rem 0; align-items: start; }
  .results { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
  .results :global(button) { width: 100%; height: 100%; align-items: stretch; }
  .result { display: grid; gap: 5px; min-width: 0; text-align: left; }
  .result img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: color-mix(in srgb, var(--primary, #111) 8%, transparent); }
  .result small { display: block; opacity: .7; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .crop-wrap { margin-top: .75rem; }
  .crop-wrap > p { margin: .4rem 0; }
  .crop-stage { position: relative; width: min(100%, 760px); max-height: 62vh; overflow: hidden; touch-action: none; background: #111; }
  .crop-stage > img { width: 100%; height: 100%; display: block; object-fit: fill; pointer-events: none; }
  .crop-shade { position: absolute; inset: 0; background: rgb(0 0 0 / .48); pointer-events: none; }
  .crop-selection { position: absolute; box-sizing: border-box; border: 2px solid #fff; box-shadow: 0 0 0 1px #111; background: transparent; cursor: move; }
  .crop-selection::before { content: ''; position: absolute; inset: 0; background-image: linear-gradient(90deg, transparent 33%, rgb(255 255 255 / .65) 33% 33.6%, transparent 33.6% 66%, rgb(255 255 255 / .65) 66% 66.6%, transparent 66.6%), linear-gradient(0deg, transparent 33%, rgb(255 255 255 / .65) 33% 33.6%, transparent 33.6% 66%, rgb(255 255 255 / .65) 66% 66.6%, transparent 66.6%); }
  .crop-handle { position: absolute; width: 18px; height: 18px; border: 2px solid #111; background: #fff; border-radius: 50%; }
  .crop-handle.nw { left: -10px; top: -10px; cursor: nwse-resize; } .crop-handle.ne { right: -10px; top: -10px; cursor: nesw-resize; }
  .crop-handle.sw { left: -10px; bottom: -10px; cursor: nesw-resize; } .crop-handle.se { right: -10px; bottom: -10px; cursor: nwse-resize; }
  .crop-actions, .confirm-actions, .delete-actions { margin-top: .65rem; }
  .credit { margin: .55rem 0 .2rem; opacity: .8; }
  .error { color: #c92a2a; }
  @media (max-width: 520px) { .reference-window { --reference-width: 160px; } .search-row { grid-template-columns: 1fr; } .results { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (prefers-reduced-motion: reduce) { .reference-config { transition: none; } }
</style>
