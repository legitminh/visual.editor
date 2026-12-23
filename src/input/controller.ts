/**
 * Turns raw pointer input into editing intents. Platform-neutral: hosts translate their events
 * (DOM PointerEvent, Tauri/native touch) into `RawPointer` and receive strokes, pans, zooms and taps.
 */
export type PointerKind = 'pen' | 'touch' | 'mouse';
export interface RawPointer {
  id: number;
  kind: PointerKind;
  phase: 'down' | 'move' | 'up' | 'cancel';
  /** Viewport (screen) coordinates. */
  x: number; y: number;
  /**
   * 0..1; mice report 0.5 while pressed in browsers, normalised to 1 here. A pen sample of 0 is
   * treated as a missing reading (pens report 0 on some down and coalesced samples) and holds the
   * stroke's last real pressure instead of jumping to a default.
   */
  pressure: number;
  /** DOM-style buttons bitmask; 4 = middle. */
  buttons: number;
  button?: number;
  time: number;
}

export interface StrokePoint { x: number; y: number; pressure: number; time: number; kind: PointerKind }
export interface InputHandlers {
  strokeBegin?(point: StrokePoint): void;
  strokeMove?(point: StrokePoint): void;
  strokeEnd?(point: StrokePoint): void;
  strokeCancel?(): void;
  pan?(dx: number, dy: number): void;
  /** Pinch: scale relative to gesture start around a screen-space center. */
  pinch?(phase: 'begin' | 'move' | 'end', scale: number, centerX: number, centerY: number): void;
  undo?(): void;
  redo?(): void;
}
export interface InputOptions {
  /** Only pens draw; one finger pans instead. */
  stylusOnly: boolean;
  /** Only pens draw, and that includes the mouse: its left button pans instead. Implies `stylusOnly`. */
  penOnly: boolean;
  /** Force mouse/touch panning (pan tool, held space bar). Physical pens always draw. */
  panMode: boolean;
  /** 0..1 exponential smoothing for stroke positions. */
  smoothing: number;
  /** Touches within this many ms of pen activity are treated as palm contact. */
  palmMs: number;
  tapMs: number;
  tapSlop: number;
  /** Recognise two/three-finger taps from pointer events. Hosts that read touch events themselves can turn this off. */
  taps: boolean;
}

export class InputController {
  options: InputOptions = { stylusOnly: false, penOnly: false, panMode: false, smoothing: 0, palmMs: 500, tapMs: 300, tapSlop: 10, taps: true };
  private stroke?: { id: number; kind: PointerKind; x: number; y: number; pressure: number; rawX: number; rawY: number; rawPressure: number };
  private panPointer?: { id: number; x: number; y: number };
  private touches = new Map<number, { x: number; y: number; startX: number; startY: number }>();
  private tap?: { start: number; max: number; moved: boolean };
  private pinchStart?: { distance: number };
  private lastPen = -Infinity;

  constructor(private handlers: InputHandlers, options: Partial<InputOptions> = {}) { Object.assign(this.options, options); }
  get drawing() { return !!this.stroke; }

  handle(event: RawPointer) {
    if (event.kind === 'pen') this.lastPen = event.time;
    if (event.kind === 'touch') return this.touch(event);
    return this.single(event);
  }

  /** Commit (or cancel) an in-progress stroke, e.g. when focus is lost. Pen/mouse ink is kept. */
  interrupt(keepInk = true) {
    const stroke = this.stroke;
    if (!stroke) return;
    this.stroke = undefined;
    // Keep every sampled position: finish at the last raw sample, not the smoothed one.
    if (keepInk && stroke.kind !== 'touch') this.handlers.strokeEnd?.({ x: stroke.rawX, y: stroke.rawY, pressure: stroke.pressure, time: Date.now(), kind: stroke.kind });
    else this.handlers.strokeCancel?.();
  }
  reset() { this.interrupt(false); this.touches.clear(); this.tap = undefined; this.pinchStart = undefined; this.panPointer = undefined; }

  /**
   * Pressure in 0..1. Mice have no pressure (1). Fingers without pressure report 0 (1). A pen in
   * contact never reports a real 0, so a 0 reading is a missing sample: hold the previous reading
   * rather than substituting a default, which would stamp an oversized, overly opaque dab into a
   * light stroke. A pen that starts with no reading starts light and tapers in.
   */
  private normalisedPressure(event: RawPointer, previous?: number) {
    if (event.kind === 'mouse') return 1;
    const pressure = Number.isFinite(event.pressure) ? Math.min(1, event.pressure) : 0;
    if (pressure > 0) return pressure;
    return event.kind === 'touch' ? 1 : previous ?? 0;
  }

  private smoothed(event: RawPointer) {
    const s = this.stroke!, k = Math.min(0.95, this.options.smoothing), pressure = this.normalisedPressure(event, s.rawPressure);
    s.rawX = event.x; s.rawY = event.y; s.rawPressure = pressure;
    s.x += (event.x - s.x) * (1 - k); s.y += (event.y - s.y) * (1 - k); s.pressure += (pressure - s.pressure) * (1 - k * 0.5);
    return { x: s.x, y: s.y, pressure: s.pressure, time: event.time, kind: s.kind };
  }

  private single(event: RawPointer) {
    // Middle or right button pans.
    const middle = event.button === 1 || event.button === 2 || (event.phase === 'down' && (event.buttons & 6) !== 0);
    if (event.phase === 'down') {
      if (event.kind === 'pen' && this.stroke?.kind === 'touch') this.interrupt(false);
      // A new contact while a stroke is still open (its release was lost) finishes that stroke first.
      if (this.stroke) this.interrupt();
      if (middle || ((this.options.panMode || this.options.penOnly) && event.kind !== 'pen')) { this.panPointer = { id: event.id, x: event.x, y: event.y }; return; }
      if (event.button !== undefined && event.button > 2) return;
      const pressure = this.normalisedPressure(event);
      this.stroke = { id: event.id, kind: event.kind, x: event.x, y: event.y, rawX: event.x, rawY: event.y, pressure, rawPressure: pressure };
      this.handlers.strokeBegin?.({ x: event.x, y: event.y, pressure: this.stroke.pressure, time: event.time, kind: event.kind });
      return;
    }
    if (this.panPointer?.id === event.id) {
      if (event.phase === 'move') { this.handlers.pan?.(event.x - this.panPointer.x, event.y - this.panPointer.y); this.panPointer.x = event.x; this.panPointer.y = event.y; }
      else this.panPointer = undefined;
      return;
    }
    if (this.stroke?.id !== event.id) return;
    if (event.phase === 'move') {
      // Recover from lost release events: a hovering pen/mouse with no buttons ends the stroke.
      if (event.kind !== 'touch' && !(event.buttons & 3) && event.pressure === 0) { this.interrupt(); return; }
      this.handlers.strokeMove?.(this.smoothed(event));
    } else if (event.phase === 'up') {
      // Like Krita's stabiliser, the stroke finishes exactly where the pointer was released.
      const point = { x: event.x, y: event.y, pressure: this.stroke.pressure, time: event.time, kind: this.stroke.kind };
      this.stroke = undefined; this.handlers.strokeEnd?.(point);
    } else this.interrupt();
  }

  private touch(event: RawPointer) {
    const now = event.time;
    if (event.phase === 'down') {
      if ((this.stroke && this.stroke.kind !== 'touch') || now - this.lastPen < this.options.palmMs) return; // palm rejection
      this.touches.set(event.id, { x: event.x, y: event.y, startX: event.x, startY: event.y });
      if (this.touches.size === 1) this.tap = { start: now, max: 1, moved: false };
      else if (this.tap) this.tap.max = Math.max(this.tap.max, this.touches.size);
      if (this.touches.size === 2) {
        // A second finger turns a tentative stroke into a navigation gesture.
        if (this.stroke) { this.stroke = undefined; this.handlers.strokeCancel?.(); }
        const [a, b] = [...this.touches.values()];
        this.pinchStart = { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
        this.handlers.pinch?.('begin', 1, (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      if (this.touches.size === 1 && !this.options.stylusOnly && !this.options.penOnly && !this.options.panMode) {
        this.stroke = { id: event.id, kind: 'touch', x: event.x, y: event.y, rawX: event.x, rawY: event.y, pressure: 1, rawPressure: 1 };
        this.handlers.strokeBegin?.({ x: event.x, y: event.y, pressure: 1, time: now, kind: 'touch' });
      }
      return;
    }
    const contact = this.touches.get(event.id);
    if (!contact) return;
    if (event.phase === 'move') {
      const dx = event.x - contact.x, dy = event.y - contact.y;
      contact.x = event.x; contact.y = event.y;
      if (this.tap && Math.hypot(event.x - contact.startX, event.y - contact.startY) > this.options.tapSlop) this.tap.moved = true;
      if (this.pinchStart && this.touches.size >= 2) {
        const [a, b] = [...this.touches.values()];
        this.handlers.pinch?.('move', Math.hypot(a.x - b.x, a.y - b.y) / this.pinchStart.distance, (a.x + b.x) / 2, (a.y + b.y) / 2);
      } else if (this.stroke?.id === event.id) this.handlers.strokeMove?.(this.smoothed(event));
      else if (this.touches.size === 1) this.handlers.pan?.(dx, dy);
      return;
    }
    this.touches.delete(event.id);
    if (this.stroke?.id === event.id) {
      if (event.phase === 'up') { const point = { x: event.x, y: event.y, pressure: this.stroke.pressure, time: now, kind: this.stroke.kind }; this.stroke = undefined; this.handlers.strokeEnd?.(point); }
      else this.interrupt(false);
    }
    if (this.pinchStart && this.touches.size < 2) { this.pinchStart = undefined; this.handlers.pinch?.('end', 1, event.x, event.y); }
    if (!this.touches.size && this.tap) {
      const tap = this.tap; this.tap = undefined;
      if (this.options.taps && event.phase === 'up' && !tap.moved && now - tap.start < this.options.tapMs && now - this.lastPen >= this.options.palmMs) {
        if (tap.max === 2) this.handlers.undo?.(); else if (tap.max === 3) this.handlers.redo?.();
      }
    }
  }
}

/**
 * Convert a DOM PointerEvent and, for moves, its coalesced samples into RawPointers. Coalesced
 * samples can carry no buttons on some platforms; they inherit the dispatched event's buttons so a
 * sample inside a stroke is never mistaken for the pen lifting off.
 */
export function fromPointerEvents(event: PointerEvent, rect: { left: number; top: number }, phase: RawPointer['phase']): RawPointer[] {
  const samples = phase === 'move' ? event.getCoalescedEvents?.() ?? [] : [];
  if (!samples.length) return [fromPointerEvent(event, rect, phase)];
  return samples.map((sample) => ({ ...fromPointerEvent(sample, rect, phase), buttons: sample.buttons | event.buttons }));
}

/** Convert a DOM PointerEvent (relative to an element's rect) into a RawPointer. */
export function fromPointerEvent(event: PointerEvent, rect: { left: number; top: number }, phase: RawPointer['phase']): RawPointer {
  return { id: event.pointerId, kind: event.pointerType === 'pen' ? 'pen' : event.pointerType === 'touch' ? 'touch' : 'mouse', phase,
    x: event.clientX - rect.left, y: event.clientY - rect.top, pressure: event.pressure, buttons: event.buttons, button: event.button, time: event.timeStamp };
}
