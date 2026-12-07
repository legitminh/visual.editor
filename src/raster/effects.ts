import { parseColor } from './paint';
import type { Rect, RGBAImage } from './surface';

/**
 * Destructive layer effects, computed on the CPU so every webview (Chromium, WebKit, Tauri) gives
 * the same pixels. Each effect takes the layer's content padded by `effectMargin` and returns an
 * image of the same size; the editor previews it and writes it back as one undo step.
 */
export type LayerEffect =
  /** Gaussian-like blur (three box passes); `radius` in pixels. */
  | { kind: 'blur'; radius: number }
  /** Outline around the layer's content, `width` pixels wide, drawn under it. */
  | { kind: 'stroke'; width: number; color: string; opacity: number }
  /** Blurred, offset copy of the layer's silhouette drawn under it. */
  | { kind: 'shadow'; x: number; y: number; blur: number; color: string; opacity: number }
  /** brightness, contrast and saturation in -100…100; hue rotation in degrees. */
  | { kind: 'color'; brightness: number; contrast: number; saturation: number; hue: number };
export type LayerEffectKind = LayerEffect['kind'];

export const defaultEffect = (kind: LayerEffectKind): LayerEffect => ({
  blur: { kind: 'blur', radius: 8 },
  stroke: { kind: 'stroke', width: 4, color: '#000000', opacity: 1 },
  shadow: { kind: 'shadow', x: 8, y: 8, blur: 8, color: '#000000', opacity: 0.5 },
  color: { kind: 'color', brightness: 0, contrast: 0, saturation: 0, hue: 0 }
} as const)[kind];

/** How far an effect can reach past the layer's content. */
export function effectMargin(effect: LayerEffect) {
  switch (effect.kind) {
    case 'blur': return Math.ceil(effect.radius);
    case 'stroke': return Math.ceil(effect.width) + 1;
    case 'shadow': return Math.ceil(effect.blur + Math.max(Math.abs(effect.x), Math.abs(effect.y)));
    case 'color': return 0;
  }
}
export const expandRect = (rect: Rect, margin: number): Rect => ({ x: rect.x - margin, y: rect.y - margin, width: rect.width + margin * 2, height: rect.height + margin * 2 });

export function applyLayerEffect(image: RGBAImage, effect: LayerEffect): RGBAImage {
  switch (effect.kind) {
    case 'blur': return blur(image, effect.radius);
    case 'stroke': return under(image, strokeOf(image, effect));
    case 'shadow': return under(image, shadowOf(image, effect));
    case 'color': return colorCorrect(image, effect);
  }
}

// ------------------------------------------------------------------ blur
/** Three box passes of radius r approximate a Gaussian reaching `radius` pixels. Blurs premultiplied colour. */
function blur(image: RGBAImage, radius: number): RGBAImage {
  const { width, height } = image, box = Math.round(radius / 3);
  if (box < 1) return { width, height, data: image.data.slice() };
  const pre = new Float32Array(width * height * 4);
  for (let i = 0; i < pre.length; i += 4) {
    const a = image.data[i + 3] / 255;
    pre[i] = image.data[i] * a; pre[i + 1] = image.data[i + 1] * a; pre[i + 2] = image.data[i + 2] * a; pre[i + 3] = image.data[i + 3];
  }
  blurChannels(pre, width, height, 4, box);
  const out = new Uint8ClampedArray(pre.length);
  for (let i = 0; i < pre.length; i += 4) {
    const a = pre[i + 3];
    if (a < 0.5) continue;
    const k = 255 / a;
    out[i] = pre[i] * k; out[i + 1] = pre[i + 1] * k; out[i + 2] = pre[i + 2] * k; out[i + 3] = a;
  }
  return { width, height, data: out };
}
/** In-place separable box blur, three passes, of interleaved `channels`. */
function blurChannels(data: Float32Array, width: number, height: number, channels: number, box: number) {
  const line = new Float32Array(Math.max(width, height) * channels);
  const pass = (count: number, length: number, stride: number, step: number) => {
    const size = box * 2 + 1;
    for (let n = 0; n < count; n++) {
      const start = n * stride;
      for (let i = 0; i < length; i++) for (let c = 0; c < channels; c++) line[i * channels + c] = data[start + i * step + c];
      for (let c = 0; c < channels; c++) {
        let sum = 0;
        for (let i = 0; i <= box && i < length; i++) sum += line[i * channels + c];
        for (let i = 0; i < length; i++) {
          data[start + i * step + c] = sum / size;
          const add = i + box + 1, drop = i - box;
          if (add < length) sum += line[add * channels + c];
          if (drop >= 0) sum -= line[drop * channels + c];
        }
      }
    }
  };
  for (let repeat = 0; repeat < 3; repeat++) {
    pass(height, width, width * channels, channels);
    pass(width, height, channels, width * channels);
  }
}

// ------------------------------------------------------------------ stroke and shadow
/** Source-over `top` on `bottom` (both straight alpha, same size). */
function under(top: RGBAImage, bottom: RGBAImage): RGBAImage {
  const out = bottom.data, src = top.data;
  for (let i = 0; i < out.length; i += 4) {
    const sa = src[i + 3] / 255;
    if (!sa) continue;
    const da = out[i + 3] / 255, outA = sa + da * (1 - sa), keep = da * (1 - sa);
    for (let c = 0; c < 3; c++) out[i + c] = (src[i + c] * sa + out[i + c] * keep) / outA;
    out[i + 3] = Math.round(outA * 255);
  }
  return bottom;
}
function fill(width: number, height: number, coverage: (index: number) => number, color: string, opacity: number): RGBAImage {
  const [r, g, b] = parseColor(color), data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0, i = 0; p < width * height; p++, i += 4) {
    const a = coverage(p) * opacity;
    if (a <= 0) continue;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = Math.round(Math.min(1, a) * 255);
  }
  return { width, height, data };
}
function strokeOf(image: RGBAImage, effect: Extract<LayerEffect, { kind: 'stroke' }>): RGBAImage {
  const { width, height, data } = image, inside = new Uint8Array(width * height);
  for (let p = 0; p < inside.length; p++) inside[p] = data[p * 4 + 3] >= 128 ? 1 : 0;
  const distance = distanceTo(inside, width, height);
  // Antialiased edge: full coverage within `width`, fading over the next pixel.
  return fill(width, height, (p) => Math.max(0, Math.min(1, effect.width + 0.5 - distance[p])), effect.color, effect.opacity);
}
function shadowOf(image: RGBAImage, effect: Extract<LayerEffect, { kind: 'shadow' }>): RGBAImage {
  const { width, height, data } = image, alpha = new Float32Array(width * height), dx = Math.round(effect.x), dy = Math.round(effect.y);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = x - dx, sy = y - dy;
    if (sx >= 0 && sy >= 0 && sx < width && sy < height) alpha[y * width + x] = data[(sy * width + sx) * 4 + 3] / 255;
  }
  const box = Math.round(effect.blur / 3);
  if (box >= 1) blurChannels(alpha, width, height, 1, box);
  return fill(width, height, (p) => alpha[p], effect.color, effect.opacity);
}
/** Euclidean distance from every pixel to the nearest `inside` pixel (Felzenszwalb–Huttenlocher). */
function distanceTo(inside: Uint8Array, width: number, height: number) {
  const INF = 1e20, grid = new Float64Array(width * height);
  for (let p = 0; p < grid.length; p++) grid[p] = inside[p] ? 0 : INF;
  const size = Math.max(width, height), f = new Float64Array(size), d = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1);
  const transform = (n: number) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
  };
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = grid[y * width + x];
    transform(height);
    for (let y = 0; y < height; y++) grid[y * width + x] = d[y];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = grid[y * width + x];
    transform(width);
    for (let x = 0; x < width; x++) grid[y * width + x] = Math.sqrt(d[x]);
  }
  return grid;
}

// ------------------------------------------------------------------ colour correction
function colorCorrect(image: RGBAImage, effect: Extract<LayerEffect, { kind: 'color' }>): RGBAImage {
  const out = image.data.slice();
  const brightness = effect.brightness / 100 * 255, contrast = (100 + effect.contrast) / 100, s = 1 + effect.saturation / 100;
  // Hue rotation and saturation as one luminance-preserving matrix (as in CSS filters).
  const angle = effect.hue * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const hue = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072
  ];
  const saturation = [
    0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s
  ];
  const m = Array.from({ length: 9 }, (_, i) => {
    const row = Math.floor(i / 3), column = i % 3;
    return saturation[row * 3] * hue[column] + saturation[row * 3 + 1] * hue[3 + column] + saturation[row * 3 + 2] * hue[6 + column];
  });
  for (let i = 0; i < out.length; i += 4) {
    if (!out[i + 3]) continue;
    const r = out[i], g = out[i + 1], b = out[i + 2];
    for (let c = 0; c < 3; c++) {
      const value = m[c * 3] * r + m[c * 3 + 1] * g + m[c * 3 + 2] * b;
      out[i + c] = (value + brightness - 127.5) * contrast + 127.5;
    }
  }
  return { width: image.width, height: image.height, data: out };
}
