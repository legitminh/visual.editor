/**
 * Layer blend modes. Each mode blends a layer with the composite of the layers below it, then the
 * result is composited source-over (W3C Compositing and Blending Level 1). `add` is linear dodge,
 * drawn as premultiplied addition like Canvas 2D's `lighter`.
 */
export const BLEND_MODES = ['normal', 'add', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
  'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'] as const;
export type BlendMode = typeof BLEND_MODES[number];

export const isBlendMode = (value: unknown): value is BlendMode => BLEND_MODES.includes(value as BlendMode);
/** Lowercase display name: `color-dodge` → `color dodge`. */
export const blendLabel = (mode: BlendMode) => mode.replace('-', ' ');
/** The Canvas 2D `globalCompositeOperation` that draws this mode. */
export const compositeOperation = (mode: BlendMode = 'normal'): GlobalCompositeOperation =>
  mode === 'normal' ? 'source-over' : mode === 'add' ? 'lighter' : mode;

type RGB = [number, number, number];
const separable: Partial<Record<BlendMode, (b: number, s: number) => number>> = {
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => hardLight(s, b),
  darken: Math.min,
  lighten: Math.max,
  'color-dodge': (b, s) => b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s)),
  'color-burn': (b, s) => b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s),
  'hard-light': (b, s) => hardLight(b, s),
  'soft-light': (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s
};
function hardLight(b: number, s: number) { return s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1); }

const lum = ([r, g, b]: RGB) => 0.3 * r + 0.59 * g + 0.11 * b;
function clipColor(c: RGB): RGB {
  const l = lum(c), n = Math.min(...c), x = Math.max(...c);
  return c.map((v) => {
    if (n < 0) v = l + (v - l) * l / (l - n);
    if (x > 1) v = l + (v - l) * (1 - l) / (x - l);
    return v;
  }) as RGB;
}
const setLum = (c: RGB, l: number) => { const d = l - lum(c); return clipColor([c[0] + d, c[1] + d, c[2] + d]); };
const sat = (c: RGB) => Math.max(...c) - Math.min(...c);
function setSat(c: RGB, s: number): RGB {
  const max = Math.max(...c), min = Math.min(...c);
  return c.map((v) => max > min ? (v - min) * s / (max - min) : 0) as RGB;
}
const nonSeparable: Partial<Record<BlendMode, (b: RGB, s: RGB) => RGB>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s))
};

/**
 * Composite straight-alpha RGBA8 `src` over `out` in place with a blend mode and layer opacity.
 * Matches what the Canvas 2D renderer draws for the same mode.
 */
export function blendPixels(out: Uint8ClampedArray, src: Uint8ClampedArray, mode: BlendMode = 'normal', opacity = 1) {
  const mix = separable[mode], whole = nonSeparable[mode];
  for (let i = 0; i < out.length; i += 4) {
    const sa = src[i + 3] / 255 * opacity;
    if (!sa) continue;
    const da = out[i + 3] / 255;
    if (mode === 'add') {
      const outA = Math.min(1, sa + da);
      for (let c = 0; c < 3; c++) out[i + c] = Math.min(255, src[i + c] * sa + out[i + c] * da) / outA;
      out[i + 3] = Math.round(outA * 255);
      continue;
    }
    const outA = sa + da * (1 - sa), keep = da * (1 - sa);
    // Normal, or nothing below to blend with: plain source-over, without per-pixel arrays.
    if (!da || !(mix || whole)) {
      const k = sa / outA, j = keep / outA;
      out[i] = src[i] * k + out[i] * j; out[i + 1] = src[i + 1] * k + out[i + 1] * j; out[i + 2] = src[i + 2] * k + out[i + 2] * j;
      out[i + 3] = Math.round(outA * 255);
      continue;
    }
    if (mix) {
      for (let c = 0; c < 3; c++) {
        const s = src[i + c] / 255, cs = (1 - da) * s + da * mix(out[i + c] / 255, s);
        out[i + c] = (cs * 255 * sa + out[i + c] * keep) / outA;
      }
    } else {
      const cb: RGB = [out[i] / 255, out[i + 1] / 255, out[i + 2] / 255], cs: RGB = [src[i] / 255, src[i + 1] / 255, src[i + 2] / 255];
      const blended = whole!(cb, cs);
      for (let c = 0; c < 3; c++) out[i + c] = (((1 - da) * cs[c] + da * blended[c]) * 255 * sa + out[i + c] * keep) / outA;
    }
    out[i + 3] = Math.round(outA * 255);
  }
}
