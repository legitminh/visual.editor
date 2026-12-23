/**
 * ⌘ or Ctrl as the key for snapping: held it gives the opposite of the current mode until it is let go, and tapped alone
 * it switches the mode. The host's `HoldLayer keys="mod"` calls `down` and `up`, and `watch` notices what makes it more
 * than a tap: another key, as in ⌘Z, the pointer or the wheel.
 */
export class SnapKey {
  private since?: number;
  constructor(private readonly hooks: { hold: (held: boolean) => void; toggle: () => void }, private readonly tap = 300) {}
  down() { this.since = performance.now(); this.hooks.hold(true); }
  /** `cancelled` when something else ended it, such as another window. */
  up(cancelled = false) {
    const tapped = !cancelled && this.since !== undefined && performance.now() - this.since < this.tap;
    this.since = undefined; this.hooks.hold(false);
    if (tapped) this.hooks.toggle();
  }
  /** Listen to the page. Returns how to stop. */
  watch(target: Window = window) {
    const other = (event: Event) => { if (!(event instanceof KeyboardEvent) || event.key !== 'Meta' && event.key !== 'Control') this.since = undefined; }, options = { capture: true, passive: true };
    for (const type of ['keydown', 'pointerdown', 'wheel']) target.addEventListener(type, other, options);
    return () => { for (const type of ['keydown', 'pointerdown', 'wheel']) target.removeEventListener(type, other, options); };
  }
}
