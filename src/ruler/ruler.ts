/**
 * Rulers: drawing guides laid on the canvas, in document pixels. A stroke cannot go inside one: where the pen
 * would, its tip rests on the edge instead and follows it, as a pen does along a real ruler. Rulers are editor
 * aids, never part of the document or its files.
 */
export type RulerKind = 'straight' | 'circle' | 'ellipse';
export const RULER_KINDS: readonly RulerKind[] = ['straight', 'circle', 'ellipse'];
/** A straight ruler is 16 times as long as it is wide. */
export const STRAIGHT_RATIO = 16;
/** The smallest half size of a ruler, in document pixels. */
export const RULER_MIN = 4;

/** The middle, the half sizes along and across, and the turn in degrees clockwise. */
export interface Ruler { kind: RulerKind; x: number; y: number; rx: number; ry: number; angle: number }

/** Keep a ruler's proportions to its kind: straight ones 1:16, circles round. */
export function normalizeRuler(ruler: Ruler): Ruler {
  const rx = Math.max(RULER_MIN * (ruler.kind === 'straight' ? STRAIGHT_RATIO : 1), Number.isFinite(ruler.rx) ? ruler.rx : RULER_MIN);
  const ry = ruler.kind === 'straight' ? rx / STRAIGHT_RATIO : ruler.kind === 'circle' ? rx : Math.max(RULER_MIN, Number.isFinite(ruler.ry) ? ruler.ry : rx);
  const angle = ((ruler.angle % 360) + 540) % 360 - 180;
  return { ...ruler, rx, ry, angle: ruler.kind === 'circle' ? 0 : angle };
}
/** A ruler of a kind in the middle of an area, its long side about `share` of the area's smaller side. */
export function placeRuler(kind: RulerKind, area: { x: number; y: number; width: number; height: number }, share = 0.5, from?: Ruler): Ruler {
  const reach = Math.max(RULER_MIN, Math.min(area.width, area.height) * share / 2);
  const rx = kind === 'straight' ? Math.max(reach, Math.max(area.width, area.height) * share * 1.2 / 2) : reach * 0.7;
  return normalizeRuler({ kind, x: from?.x ?? area.x + area.width / 2, y: from?.y ?? area.y + area.height / 2, rx, ry: kind === 'ellipse' ? rx * 0.6 : rx, angle: from?.angle ?? 0 });
}

type Point = [number, number];
const toLocal = (ruler: Ruler, x: number, y: number): Point => {
  const a = -ruler.angle * Math.PI / 180, dx = x - ruler.x, dy = y - ruler.y;
  return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
};
const toDocument = (ruler: Ruler, u: number, v: number): Point => {
  const a = ruler.angle * Math.PI / 180;
  return [ruler.x + u * Math.cos(a) - v * Math.sin(a), ruler.y + u * Math.sin(a) + v * Math.cos(a)];
};

/** Whether a point lies on the ruler, or within `margin` of its edge. */
export function rulerContains(ruler: Ruler, x: number, y: number, margin = 0) {
  const [u, v] = toLocal(ruler, x, y), a = ruler.rx + margin, b = ruler.ry + margin;
  return ruler.kind === 'straight' ? Math.abs(u) < a && Math.abs(v) < b : (u / a) ** 2 + (v / b) ** 2 < 1;
}
/** The ruler's corners (straight) or points around its edge, in document pixels. */
export function rulerOutline(ruler: Ruler, count = 64): Point[] {
  if (ruler.kind === 'straight') return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as Point[]).map(([u, v]) => toDocument(ruler, u * ruler.rx, v * ruler.ry));
  return Array.from({ length: count }, (_, i) => toDocument(ruler, ruler.rx * Math.cos(i / count * Math.PI * 2), ruler.ry * Math.sin(i / count * Math.PI * 2)));
}

/**
 * One stroke against a ruler. The pen's tip is a circle of `margin` (its radius at that moment), so the ink touches
 * the edge without covering it. A straight ruler remembers the side the pen met it on: it stays on that side, even
 * when the pen goes past the middle, until it leaves the ruler again, so a line never jumps across.
 */
export class RulerGuide {
  /** For a straight ruler: which edge the pen rests on, as the local axis and side. */
  private edge?: { axis: 0 | 1; side: 1 | -1 };
  private last?: Point;
  private angle?: number;
  constructor(readonly ruler: Ruler) {}

  constrain(x: number, y: number, margin = 0): Point {
    const ruler = this.ruler, [u, v] = toLocal(ruler, x, y), a = ruler.rx + Math.max(0, margin), b = ruler.ry + Math.max(0, margin);
    if (ruler.kind === 'straight') {
      const edge = this.edge;
      const held = edge && (edge.axis === 1 ? Math.abs(u) < a && edge.side * v < b : Math.abs(v) < b && edge.side * u < a);
      if (!held && !(Math.abs(u) < a && Math.abs(v) < b)) { this.edge = undefined; this.last = [u, v]; return [x, y]; }
      if (!held) {
        // Met from outside: the side it came from. Started inside: the nearest edge.
        const [lu, lv] = this.last ?? [u, v];
        const across = this.last ? Math.abs(lv) - b : -(b - Math.abs(v)), along = this.last ? Math.abs(lu) - a : -(a - Math.abs(u));
        this.edge = across >= along ? { axis: 1, side: (Math.sign(lv) || 1) as 1 | -1 } : { axis: 0, side: (Math.sign(lu) || 1) as 1 | -1 };
      }
      const { axis, side } = this.edge!;
      return axis === 1 ? toDocument(ruler, u, side * b) : toDocument(ruler, side * a, v);
    }
    const q = (u / a) ** 2 + (v / b) ** 2;
    if (q >= 1) { this.angle = Math.atan2(v / b, u / a); return [x, y]; }
    // Inside: out along the ray from the middle. At the very middle, where that has no direction, the last one.
    const angle = q > 1e-9 ? Math.atan2(v / b, u / a) : this.angle ?? 0;
    this.angle = angle;
    return toDocument(ruler, a * Math.cos(angle), b * Math.sin(angle));
  }
}
