import type { Brush } from '../brush/brush';
import { outlineOf, type Outline } from '../vector/vector';

/**
 * What a stroke keeps of its brush beyond size, opacity and size pressure: how soft its tip is, its shape, and how
 * pressure and repeated dabs build up its color. A stroke without a tip is solid and round. The values are the
 * brush's own (see `Brush`), so a world does not depend on any brush file.
 */
export interface StrokeTip { hardness: number; flow: number; spacing: number; ratio: number; angle: number; opacityPressure?: boolean; flowPressure?: boolean }

const isPlain = (tip: StrokeTip) => tip.hardness >= 1 && tip.flow >= 1 && tip.ratio >= 1 && !tip.opacityPressure && !tip.flowPressure;
const within = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

/** A clean tip from a brush or from anywhere else; undefined for a solid round one. */
export function tipOf(input: unknown, pressure = true): StrokeTip | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Partial<Record<keyof Brush, unknown>>;
  const tip: StrokeTip = { hardness: within(raw.hardness, 0, 1, 1), flow: within(raw.flow, 0.001, 1, 1), spacing: within(raw.spacing, 0.02, 1, 0.08), ratio: within(raw.ratio, 0.05, 1, 1), angle: within(raw.angle, -360, 360, 0),
    ...(pressure && raw.opacityPressure === true ? { opacityPressure: true } : {}), ...(pressure && raw.flowPressure === true ? { flowPressure: true } : {}) };
  return isPlain(tip) ? undefined : tip;
}
export const feelsPressure = (stroke: { sizePressure: boolean; tip?: StrokeTip }) => stroke.sizePressure || !!stroke.tip?.opacityPressure || !!stroke.tip?.flowPressure;

/** `.world` files: `hardness flow spacing ratio angle`, then `o` and `f` for opacity and flow pressure. */
export const tipText = (tip: StrokeTip) => [tip.hardness, tip.flow, tip.spacing, tip.ratio, tip.angle, `${tip.opacityPressure ? 'o' : ''}${tip.flowPressure ? 'f' : ''}`].join(' ').trim();
export function parseTip(text: string | undefined): StrokeTip | undefined {
  if (!text) return undefined;
  const [hardness, flow, spacing, ratio, angle, feels = ''] = text.split(' ');
  return tipOf({ hardness: Number(hardness), flow: Number(flow), spacing: Number(spacing), ratio: Number(ratio), angle: Number(angle), opacityPressure: feels.includes('o'), flowPressure: feels.includes('f') });
}

// ------------------------------------------------------------------ coverage across a stroke
const ACROSS = 48, PRESSURES = 64;
/** Coverage from the middle (0) to the edge (ACROSS) of a straight stroke, for each pressure. */
type Profile = (Float32Array | undefined)[];
const profiles = new Map<string, Profile>();
/** Dabs as in `RasterStroke`: each raises the coverage toward its own opacity at the flow rate, never past it. */
function profileOf(tip: StrokeTip, table: Profile, level: number) {
  let row = table[level];
  if (row) return row;
  row = table[level] = new Float32Array(ACROSS + 1);
  const felt = level / PRESSURES, opacity = tip.opacityPressure ? felt : 1, flow = tip.flow * (tip.flowPressure ? felt : 1), step = tip.spacing * 2;
  for (let i = ACROSS; i >= 0; i--) {
    const across = i / ACROSS;
    let coverage = 0;
    for (let along = -Math.floor(1 / step) * step; along <= 1; along += step) {
      const distance = Math.hypot(along, across);
      if (distance > 1) continue;
      const fade = tip.hardness >= 1 ? 0 : Math.max(0, (distance - tip.hardness) / (1 - tip.hardness)), target = opacity * (1 - fade * fade * (3 - 2 * fade));
      if (coverage < target) coverage += (target - coverage) * flow;
    }
    row[i] = Math.max(coverage, row[i + 1] ?? 0);
  }
  return row;
}
/** How far from the middle (0…1) the coverage is at least `least`; negative when it nowhere is. */
function reachOf(row: Float32Array, least: number) {
  if (row[0] < least) return -1;
  let low = 0, high = ACROSS;
  if (row[high] >= least) return 1;
  while (high - low > 1) { const middle = (low + high) >> 1; if (row[middle] >= least) low = middle; else high = middle; }
  return (low + (row[low] - least) / (row[low] - row[high])) / ACROSS;
}

/** A stroke's samples as they are drawn: place, radius and pressure, four numbers each. */
export type TipRun = readonly number[];
export interface TipLevel { /** Coverage inside, 0…1. */ coverage: number; outlines: Outline[] }

/**
 * A stroke with a tip as nested outlines, the faintest and widest first. Being outlines, they stay sharp at any zoom
 * and fit any geometry. `levels` is how many steps the coverage is cut into.
 */
export function tipLevels(tip: StrokeTip, gamma: number, runs: readonly TipRun[], levels: number): TipLevel[] {
  const key = tipText(tip);
  let table = profiles.get(key);
  if (!table) { if (profiles.size > 200) profiles.clear(); profiles.set(key, table = []); }
  const feels = tip.opacityPressure || tip.flowPressure, turn = tip.ratio < 1 ? tip.angle * Math.PI / 180 : 0, cos = Math.cos(turn), sin = Math.sin(turn);
  let most = 0;
  // Into the tip's own space, where it is a circle. Long changes of pressure are cut up, since coverage does not follow it evenly.
  const laid = runs.map((run) => {
    const samples: { u: number; v: number; r: number; row: Float32Array; /** Put in between two of the stroke's own samples. */ between: boolean }[] = [];
    const add = (x: number, y: number, r: number, p: number, between: boolean) => {
      const row = profileOf(tip, table!, feels ? Math.round(Math.pow(Math.max(0, Math.min(1, p)), gamma) * PRESSURES) : PRESSURES);
      most = Math.max(most, row[0]); samples.push({ u: x * cos + y * sin, v: (y * cos - x * sin) / tip.ratio, r, row, between });
    };
    for (let i = 0; i < run.length; i += 4) {
      const parts = i && feels ? Math.max(1, Math.ceil(Math.abs(run[i + 3] - run[i - 1]) * levels)) : 1;
      for (let part = 1; part <= parts; part++) { const t = part / parts, at = (k: number) => i ? run[i - 4 + k] + (run[i + k] - run[i - 4 + k]) * t : run[k]; add(at(0), at(1), at(2), at(3), part < parts); }
    }
    return samples;
  });
  const out: TipLevel[] = [];
  let before: number[] = [];
  for (let level = 1; level <= levels && most > 0; level++) {
    const coverage = most * level / levels, least = most * (level - 0.5) / levels, reaches = laid.flatMap((samples) => samples.map((sample) => reachOf(sample.row, least)));
    // Where nothing changed (a hard edge, an even pressure), one outline does for several steps.
    if (out.length && reaches.every((reach, index) => Math.abs(reach - before[index]) < 1e-3)) { out[out.length - 1].coverage = coverage; continue; }
    const outlines: Outline[] = [];
    let index = 0;
    for (const samples of laid) {
      let circles: [number, number, number][] = [];
      const flush = () => { if (circles.length) outlines.push(outlineOf(circles)); circles = []; };
      let last = -1;
      for (let i = 0; i < samples.length; i++, index++) {
        const { u, v, r, between } = samples[i], reach = reaches[index];
        if (reach <= 0) { flush(); last = -1; continue; }
        // One in between that changes nothing about this outline is left out.
        if (between && last > 0 && Math.abs(reach - last) < 0.01 && Math.abs(reaches[index + 1] - reach) < 0.01) continue;
        circles.push([u, v, r * reach]); last = reach;
      }
      flush();
    }
    if (!outlines.length) break;
    before = reaches; out.push({ coverage, outlines });
  }
  if (tip.ratio < 1) for (const { outlines } of out) for (const { circles, quads } of outlines) {
    for (const circle of circles) { const [u, v] = circle; circle[0] = u * cos - v * tip.ratio * sin; circle[1] = u * sin + v * tip.ratio * cos; }
    for (const quad of quads) for (let i = 0; i < 8; i += 2) { const u = quad[i], v = quad[i + 1] * tip.ratio; quad[i] = u * cos - v * sin; quad[i + 1] = u * sin + v * cos; }
  }
  return out;
}
/** How many steps look smooth for a brush this wide on the screen, in device pixels. */
export function tipSteps(tip: StrokeTip, diameter: number) {
  const presses = tip.opacityPressure || tip.flowPressure;
  if (diameter < 1.5) return presses ? 2 : 1;
  if (diameter < 4) return presses ? 10 : 3;
  if (diameter < 10 && presses) return 24;
  // Shades along a stroke show more than those across its edge.
  const fade = diameter / 2 * (tip.flow < 1 || tip.flowPressure ? 1 : 1 - tip.hardness), needed = Math.max(fade / 1.5, presses ? 64 : 4);
  return [6, 12, 24, 48].find((steps) => steps >= needed) ?? (presses ? 64 : 48);
}
