<script module lang="ts">
  /** Color schemas offered by the dropdown; the choice is kept in this browser. */
  export type ColorSchema = 'hsv' | 'rgb' | 'oklch' | 'hex';
  export const COLOR_SCHEMAS: readonly ColorSchema[] = ['hsv', 'rgb', 'oklch', 'hex'];
  const SCHEMA_KEY = 'brush-color-schema';
  function loadSchema(): ColorSchema {
    try { const saved = localStorage.getItem(SCHEMA_KEY); if (COLOR_SCHEMAS.includes(saved as ColorSchema)) return saved as ColorSchema; } catch { /* default */ }
    return 'hsv';
  }
  const schemaState = $state({ value: (typeof localStorage === 'undefined' ? 'hsv' : loadSchema()) as ColorSchema });
  /** Read the choice again, for a host that replaced what the browser keeps (another account's preferences). */
  export function reloadColorSchema() { schemaState.value = loadSchema(); }
  function setSchema(schema: ColorSchema) {
    schemaState.value = schema;
    try { localStorage.setItem(SCHEMA_KEY, schema); } catch { /* lasts this visit */ }
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { HorizontalSlider, NumberBox, TextBox, SubKeyframe, localized, say, begin_resize_pause, get_input_frame, glide as glideAction, glide_enters_circle, type GlidePoint } from '@legitminh/keyflow';
  import { getControl } from './control';
  let { value, onchange, size = 184, glide = false, ink }: {
    value: string; onchange: (hex: string) => void; size?: number;
    /** Keyflow menu glide: a held press binds to the wheel when it slides onto it, and its sliders and schema dropdown join the glide. */
    glide?: boolean;
    /** Offer "ink", a color that follows the theme. */
    ink?: { active: boolean; choose: () => void };
  } = $props();
  const Control = getControl(), frame = get_input_frame();

  type HSV = [number, number, number];
  type LCH = [number, number, number];
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
  function hexToRgb(hex: string): [number, number, number] {
    const v = /^#?([0-9a-f]{6})/i.exec(hex)?.[1] ?? '000000';
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
  }
  const rgbToHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, '0')).join('');
  function rgbToHsv(r: number, g: number, b: number): HSV {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    const h = !d ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, max ? d / max : 0, max];
  }
  function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
    const f = (n: number) => { const k = (n + h / 60) % 6; return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255; };
    return [f(5), f(3), f(1)];
  }
  // OKLCH (Björn Ottosson's Oklab in polar form): L 0…1, C 0…~0.37, H in degrees.
  const toLinear = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const fromLinear = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(c, 0) ** (1 / 2.4) - 0.055);
  function rgbToOklch(r8: number, g8: number, b8: number): LCH {
    const r = toLinear(r8), g = toLinear(g8), b = toLinear(b8);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return [L, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
  }
  /** Linear sRGB of an OKLCH color; may fall outside 0…1 (out of gamut). */
  function oklchToLinear([L, C, H]: LCH): [number, number, number] {
    const A = C * Math.cos(H * Math.PI / 180), B = C * Math.sin(H * Math.PI / 180);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s];
  }
  const t = $derived(localized({
    en: { wheel: 'color wheel: hue ring and saturation/value triangle', valueText: 'hue {h}, saturation {s}%, value {v}%', schema: 'color schema', useInk: 'use ink color (follows theme)', ink: 'ink', valueOf: '{name} value',
      hue: 'hue', saturation: 'saturation', value: 'value', red: 'red', green: 'green', blue: 'blue', lightness: 'lightness', chroma: 'chroma', hex: 'hex color' },
    vi: { wheel: 'vòng màu: vòng sắc độ và tam giác độ bão hòa/độ sáng', valueText: 'sắc độ {h}, độ bão hòa {s}%, độ sáng {v}%', schema: 'hệ màu', useInk: 'dùng màu mực (theo giao diện)', ink: 'mực', valueOf: 'giá trị {name}',
      hue: 'sắc độ', saturation: 'độ bão hòa', value: 'độ sáng', red: 'đỏ', green: 'lục', blue: 'lam', lightness: 'độ sáng', chroma: 'độ thuần', hex: 'mã màu hex' },
    zh: { wheel: '色轮：色相环和饱和度/明度三角', valueText: '色相 {h}，饱和度 {s}%，明度 {v}%', schema: '颜色模式', useInk: '使用墨色（跟随主题）', ink: '墨色', valueOf: '{name}数值',
      hue: '色相', saturation: '饱和度', value: '明度', red: '红', green: '绿', blue: '蓝', lightness: '亮度', chroma: '彩度', hex: '十六进制颜色' },
    'zh-Hant': { wheel: '色輪：色相環和飽和度/明度三角', valueText: '色相 {h}，飽和度 {s}%，明度 {v}%', schema: '顏色模式', useInk: '使用墨色（跟隨主題）', ink: '墨色', valueOf: '{name}數值',
      hue: '色相', saturation: '飽和度', value: '明度', red: '紅', green: '綠', blue: '藍', lightness: '亮度', chroma: '彩度', hex: '十六進位顏色' }
  }));
  const inGamut = (rgb: number[]) => rgb.every((c) => c >= -1e-4 && c <= 1 + 1e-4);
  /** sRGB of an OKLCH color, keeping lightness and hue and lowering chroma until it fits. */
  function oklchToRgb(lch: LCH): [number, number, number] {
    let low = 0, high = lch[1], linear = oklchToLinear(lch);
    if (!inGamut(linear)) {
      for (let i = 0; i < 24; i++) { const mid = (low + high) / 2; if (inGamut(oklchToLinear([lch[0], mid, lch[2]]))) low = mid; else high = mid; }
      linear = oklchToLinear([lch[0], low, lch[2]]);
    }
    return linear.map((c) => fromLinear(clamp(c, 0, 1))) as [number, number, number];
  }

  // Hue is kept separately so it survives greys and black (where it is undefined).
  let hsv = $state<HSV>([0, 0, 0]);
  let lch = $state<LCH>([0, 0, 0]);
  let lastValue = '';
  $effect(() => {
    if (value.toLowerCase() === lastValue) return;
    const rgb = hexToRgb(value), next = rgbToHsv(...rgb), nextLch = rgbToOklch(...rgb);
    hsv = [next[1] && next[2] ? next[0] : hsv[0], next[1], next[2]];
    lch = [nextLch[0], nextLch[1], nextLch[1] > 1e-3 ? nextLch[2] : lch[2]];
    lastValue = value.toLowerCase();
  });
  const rgb = $derived(hsvToRgb(...hsv).map(Math.round) as [number, number, number]);
  const schema = $derived(schemaState.value);
  // The hex field edits a draft (without "#"); it follows the current colour whenever it is not being edited.
  let hexDraft = $state('');
  $effect(() => { hexDraft = value.replace(/^#/, ''); });

  /** Commit from HSV; the OKLCH view follows unless `keepLch` (it was the source). */
  function commit(next: HSV, keepLch = false) {
    hsv = next;
    lastValue = rgbToHex(...hsvToRgb(...next));
    if (!keepLch) { const nextLch = rgbToOklch(...hexToRgb(lastValue)); lch = [nextLch[0], nextLch[1], nextLch[1] > 1e-3 ? nextLch[2] : lch[2]]; }
    onchange(lastValue);
  }
  function commitRgb(next: [number, number, number], keepLch = false) {
    const converted = rgbToHsv(...next);
    commit([converted[1] && converted[2] ? converted[0] : hsv[0], converted[1], converted[2]], keepLch);
  }
  function setRgb(index: number, channel: number) {
    const next = [...rgb] as [number, number, number]; next[index] = clamp(channel || 0, 0, 255);
    commitRgb(next);
  }
  function setLch(index: number, channel: number) {
    const next = [...lch] as LCH; next[index] = channel;
    lch = next;
    commitRgb(oklchToRgb(next), true);
  }
  const lchChannels: { label: string; name: string; max: number; scale: number; speed: number }[] = [
    { label: 'L', name: 'lightness', max: 100, scale: 100, speed: 50 },
    { label: 'C', name: 'chroma', max: 37, scale: 100, speed: 30 },
    { label: 'H', name: 'hue', max: 359, scale: 1, speed: 120 }
  ];

  // Geometry: a hue ring (annulus between OUTER and INNER radii) around an HSV triangle whose
  // corners are the pure hue, white and black. The triangle turns with the hue, as in Krita/GIMP/MyPaint.
  const SIZE = $derived(size), OUTER = $derived(size / 2 - 1), INNER = $derived(size / 2 - Math.max(12, Math.round(size / 9)));
  const TRI = $derived(INNER - 4);
  let wheel: HTMLDivElement;
  let surface = $state<HTMLCanvasElement>();
  let dragging: 'ring' | 'triangle' | undefined;
  /** Screen angle (radians, y down) of a hue; red at the top, hues increase clockwise. */
  const angleOf = (hue: number) => (hue - 90) * Math.PI / 180;
  function corners(hue: number): [[number, number], [number, number], [number, number]] {
    const a = angleOf(hue), r = TRI, c = SIZE / 2;
    const at = (t: number): [number, number] => [c + Math.cos(t) * r, c + Math.sin(t) * r];
    return [at(a), at(a + 2 * Math.PI / 3), at(a + 4 * Math.PI / 3)]; // hue, white, black
  }
  /** Barycentric weights of p in triangle (hue, white, black). */
  function weights(p: [number, number], [h, w, b]: ReturnType<typeof corners>) {
    const det = (w[1] - b[1]) * (h[0] - b[0]) + (b[0] - w[0]) * (h[1] - b[1]);
    const wh = ((w[1] - b[1]) * (p[0] - b[0]) + (b[0] - w[0]) * (p[1] - b[1])) / det;
    const ww = ((b[1] - h[1]) * (p[0] - b[0]) + (h[0] - b[0]) * (p[1] - b[1])) / det;
    return [wh, ww, 1 - wh - ww];
  }
  // HSV from weights: value = hue + white share, saturation = hue share of value.
  function svFromWeights([wh, ww]: number[]): [number, number] {
    const h = clamp(wh, 0, 1), w = clamp(ww, 0, 1 - h), v = clamp(h + w, 0, 1);
    return [v ? clamp(h / v, 0, 1) : 0, v];
  }
  // The channel values keep their size while the wheel is dragged, so they cannot wrap the row and move the wheel.
  let resume: (() => void) | undefined;
  function hold() { resume ??= begin_resize_pause(); }
  function letGo() { dragging = undefined; resume?.(); resume = undefined; }
  onDestroy(letGo);
  function pick(event: PointerEvent | GlidePoint, start = false, follow = false) {
    const rect = wheel.getBoundingClientRect();
    const [px, py] = 'clientX' in event ? [event.clientX, event.clientY] : [event.x, event.y];
    const x = px - rect.left, y = py - rect.top;
    const distance = Math.hypot(x - SIZE / 2, y - SIZE / 2);
    // A glide follows the cursor between the ring and the triangle; a direct drag keeps the part it started on.
    if (start || follow) dragging = distance >= INNER - 2 ? 'ring' : 'triangle';
    if (start && distance > OUTER + 4) dragging = undefined;
    if (dragging === 'ring') commit([(Math.atan2(y - SIZE / 2, x - SIZE / 2) * 180 / Math.PI + 450) % 360, hsv[1], hsv[2]]);
    else if (dragging === 'triangle') { const [sat, val] = svFromWeights(weights([x, y], corners(hsv[0]))); commit([hsv[0], sat, val]); }
  }
  // Menu glide: bind when a held press slides onto the wheel; let go once it leaves the wheel.
  function wheelCenter() { const rect = wheel.getBoundingClientRect(); return { x: rect.left + SIZE / 2, y: rect.top + SIZE / 2 }; }
  const glideOptions = $derived({ glide, terminal: glide, frame,
    bind: (from: GlidePoint, to: GlidePoint) => {
      if (dragging || !glide_enters_circle(from, to, wheelCenter(), OUTER)) return false;
      hold();
      return true;
    },
    drag: (point: GlidePoint) => {
      const center = wheelCenter();
      if (Math.hypot(point.x - center.x, point.y - center.y) > OUTER + 16) return false;
      pick(point, false, true);
      return true;
    },
    unbind: letGo });
  // Paint ring + triangle into one canvas; repainted only when the hue or size changes.
  $effect(() => {
    const hue = hsv[0], canvas = surface, dpr = Math.max(1, Math.min(3, globalThis.devicePixelRatio || 1));
    if (!canvas) return;
    const pixels = Math.round(SIZE * dpr);
    canvas.width = canvas.height = pixels;
    const context = canvas.getContext('2d')!, image = context.createImageData(pixels, pixels), data = image.data;
    const tri = corners(hue), [r0, g0, b0] = hsvToRgb(hue, 1, 1);
    for (let py = 0; py < pixels; py++) for (let px = 0; px < pixels; px++) {
      const x = (px + 0.5) / dpr, y = (py + 0.5) / dpr, distance = Math.hypot(x - SIZE / 2, y - SIZE / 2), o = (py * pixels + px) * 4;
      if (distance >= INNER && distance <= OUTER) {
        const [r, g, b] = hsvToRgb((Math.atan2(y - SIZE / 2, x - SIZE / 2) * 180 / Math.PI + 450) % 360, 1, 1);
        const edge = Math.min(1, (distance - INNER) * dpr, (OUTER - distance) * dpr);
        data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255 * edge;
      } else if (distance < INNER) {
        const [wh, ww, wb] = weights([x, y], tri);
        const inside = Math.min(wh, ww, wb);
        if (inside < -1 / (TRI * 0.9)) continue;
        // Pure hue × wh + white × ww + black × wb.
        data[o] = r0 * wh + 255 * ww; data[o + 1] = g0 * wh + 255 * ww; data[o + 2] = b0 * wh + 255 * ww;
        data[o + 3] = 255 * clamp(1 + inside * TRI * 0.9, 0, 1);
      }
    }
    context.putImageData(image, 0, 0);
  });
  const marker = $derived.by(() => {
    const [h, w, b] = corners(hsv[0]), wh = hsv[1] * hsv[2], ww = hsv[2] - wh, wb = 1 - hsv[2];
    return [h[0] * wh + w[0] * ww + b[0] * wb, h[1] * wh + w[1] * ww + b[1] * wb];
  });
  const hueMarker = $derived([SIZE / 2 + Math.cos(angleOf(hsv[0])) * (INNER + OUTER) / 2, SIZE / 2 + Math.sin(angleOf(hsv[0])) * (INNER + OUTER) / 2]);
</script>

<div class="color-wheel-panel">
  <div class="wheel" bind:this={wheel} style:width={`${SIZE}px`} style:height={`${SIZE}px`} role="slider" tabindex="0"
    use:glideAction={glideOptions}
    aria-label={t.wheel} aria-valuetext={say(t.valueText, { h: Math.round(hsv[0]), s: Math.round(hsv[1] * 100), v: Math.round(hsv[2] * 100) })} aria-valuenow={Math.round(hsv[0])}
    onpointerdown={(event) => { wheel.setPointerCapture(event.pointerId); hold(); pick(event, true); }}
    onpointermove={(event) => { if (dragging) pick(event); }}
    onpointerup={letGo} onpointercancel={letGo} onlostpointercapture={letGo}
    onkeydown={(event) => {
      const step = event.shiftKey ? 10 : 2;
      if (event.key === 'ArrowLeft') commit([(hsv[0] - step + 360) % 360, hsv[1], hsv[2]]);
      else if (event.key === 'ArrowRight') commit([(hsv[0] + step) % 360, hsv[1], hsv[2]]);
      else if (event.key === 'ArrowUp') commit([hsv[0], hsv[1], clamp(hsv[2] + step / 100, 0, 1)]);
      else if (event.key === 'ArrowDown') commit([hsv[0], hsv[1], clamp(hsv[2] - step / 100, 0, 1)]);
      else return;
      event.preventDefault();
    }}>
    <canvas class="wheel-surface" bind:this={surface} style:width={`${SIZE}px`} style:height={`${SIZE}px`}></canvas>
    <span class="triangle-marker" style:left={`${marker[0]}px`} style:top={`${marker[1]}px`} style:background={value}></span>
    <span class="ring-marker" style:left={`${hueMarker[0]}px`} style:top={`${hueMarker[1]}px`} style:width={`${OUTER - INNER + 2}px`} style:height={`${OUTER - INNER + 2}px`}></span>
  </div>
  <!-- To the right of the wheel: one horizontal stream of the schema dropdown, then its channels. -->
  <div class="channels">
    <SubKeyframe presentation="inline" label={t.schema} class="stream-dropdown" {glide}
      items={COLOR_SCHEMAS.map((item) => ({ id: item, label: item, glide, terminal: glide, on_select: () => setSchema(item) }))}>
      {#snippet triggerContent()}{schema} ▾{/snippet}
      {#snippet itemDisplay(item)}{item.label}{item.id === schema ? ' ✓' : ''}{/snippet}
    </SubKeyframe>
    {#if ink}<Control onclick={ink.choose} aria-pressed={ink.active} aria-label={t.useInk} {glide} terminal={glide}><span class="ink-mark" aria-hidden="true"></span> {t.ink}</Control>{/if}
    <span class="swatch current" style:background={value} aria-hidden="true"></span>
    {#if schema === 'hsv'}
      <span class="pair"><span class="channel">H</span><NumberBox resizePause autoSelectAllContent value={Math.round(hsv[0])} min={0} max={359} step={1} width="4ch" label={say(t.valueOf, { name: t.hue })} onchange={(hue: number) => commit([hue, hsv[1], hsv[2]])} /></span>
      <HorizontalSlider {glide} terminal={glide} value={Math.round(hsv[0])} min={0} max={359} step={1} speed={120} label={t.hue} onchange={(hue: number) => commit([hue, hsv[1], hsv[2]])} />
      <span class="pair"><span class="channel">S</span><NumberBox resizePause autoSelectAllContent value={Math.round(hsv[1] * 100)} min={0} max={100} step={1} width="4ch" label={say(t.valueOf, { name: t.saturation })} onchange={(sat: number) => commit([hsv[0], sat / 100, hsv[2]])} /></span>
      <HorizontalSlider {glide} terminal={glide} value={Math.round(hsv[1] * 100)} min={0} max={100} step={1} speed={50} label={t.saturation} onchange={(sat: number) => commit([hsv[0], sat / 100, hsv[2]])} />
      <span class="pair"><span class="channel">V</span><NumberBox resizePause autoSelectAllContent value={Math.round(hsv[2] * 100)} min={0} max={100} step={1} width="4ch" label={say(t.valueOf, { name: t.value })} onchange={(val: number) => commit([hsv[0], hsv[1], val / 100])} /></span>
      <HorizontalSlider {glide} terminal={glide} value={Math.round(hsv[2] * 100)} min={0} max={100} step={1} speed={50} label={t.value} onchange={(val: number) => commit([hsv[0], hsv[1], val / 100])} />
    {:else if schema === 'rgb'}
      {#each ['red', 'green', 'blue'] as channel, index (channel)}
        <span class="pair"><span class="channel">{channel[0].toUpperCase()}</span><NumberBox resizePause autoSelectAllContent value={rgb[index]} min={0} max={255} step={1} width="4ch" label={say(t.valueOf, { name: t[channel as 'red' | 'green' | 'blue'] })} onchange={(next: number) => setRgb(index, next)} /></span>
        <HorizontalSlider {glide} terminal={glide} value={rgb[index]} min={0} max={255} step={1} speed={120} label={t[channel as 'red' | 'green' | 'blue']} onchange={(next: number) => setRgb(index, next)} />
      {/each}
    {:else if schema === 'oklch'}
      {#each lchChannels as channel, index (channel.name)}
        <span class="pair"><span class="channel">{channel.label}</span><NumberBox resizePause autoSelectAllContent value={Math.round(lch[index] * channel.scale)} min={0} max={channel.max} step={1} width="4ch" label={say(t.valueOf, { name: `oklch ${t[channel.name as 'lightness' | 'chroma' | 'hue']}` })} onchange={(next: number) => setLch(index, next / channel.scale)} /></span>
        <HorizontalSlider {glide} terminal={glide} value={Math.round(lch[index] * channel.scale)} min={0} max={channel.max} step={1} speed={channel.speed} label={`oklch ${t[channel.name as 'lightness' | 'chroma' | 'hue']}`} onchange={(next: number) => setLch(index, next / channel.scale)} />
      {/each}
    {:else}
      <span class="pair"><span class="channel">hex</span>
      <TextBox singleLine autoSelectAllContent bind:value={hexDraft} label={t.hex} spellcheck={false} --textbox-width="7ch"
        onexit={(text) => { const hex = text.trim().replace(/^#/, ''); if (/^[0-9a-f]{6}$/i.test(hex)) commitRgb(hexToRgb(hex)); hexDraft = (lastValue || value).replace(/^#/, ''); }} /></span>
    {/if}
  </div>
</div>

<style>
  /* Wheel on the left; the channel stream fills the rest of the line beside it. */
  .color-wheel-panel { display: flex; gap: 1ch; align-items: center; flex: 1 1 100%; min-width: 0; max-width: 100%; }
  .wheel { position: relative; flex: none; touch-action: none; border-radius: 50%; cursor: crosshair; }
  .wheel:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  .wheel-surface { position: absolute; inset: 0; display: block; }
  .triangle-marker, .ring-marker { position: absolute; transform: translate(-50%, -50%); border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px #000; pointer-events: none; box-sizing: border-box; }
  .triangle-marker { width: 12px; height: 12px; }
  .ring-marker { background: transparent; }
  .channels { flex: 1 1 18rem; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 0 .6ch; line-height: var(--min-box); }
  .channels > :global(*) { flex: none; }
  .channel { display: inline-block; min-width: 1.5ch; }
  /* A label stays on the same line as its value box. */
  .pair { display: inline-flex; align-items: center; gap: .4ch; white-space: nowrap; }
  .channels :global(.keyflow-slider) { padding: 0; gap: .3ch; --slider-length: 8rem; }
  .ink-mark { display: inline-block; width: 1em; height: 1em; vertical-align: -.15em; border-radius: 3px; border: 1px solid var(--tertiary); background: linear-gradient(135deg, var(--primary) 50%, var(--background) 50%); }
  .swatch { display: inline-block; width: var(--min-box); height: calc(var(--min-box) * .7); border-radius: 4px; border: 1px solid var(--tertiary); }
</style>
