import type { Component } from 'svelte';

/** A brush slot on the toolbar: a circle filled with the slot's color. `currentColor` fills with the text color. */
declare const SlotIcon: Component<{ color: string }>;
export default SlotIcon;
