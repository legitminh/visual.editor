<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Button, Interactable, StaticButton, type Shortcut } from '@legitminh/keyflow';

  /** A Keyflow button with an accessible name, tooltip and toggle state kept off the shortcut label. */
  let { children, onclick, disabled = false, keys, fire, priority, glide = false, terminal = false, bare = false, class: className = '', 'aria-label': ariaLabel, 'aria-pressed': ariaPressed, title }: {
    children?: Snippet;
    onclick: () => void;
    disabled?: boolean;
    keys?: Shortcut;
    /** `hold`: the key only shows as pressed here while a HoldLayer handles it; `onclick` is for the pointer. */
    fire?: 'hold';
    /** Lower numbers get their shortcuts first, wherever they are on the page. */
    priority?: number;
    glide?: boolean;
    terminal?: boolean;
    /** Only for the pointer: no key of its own and none shown, for what has a well-known shortcut elsewhere. */
    bare?: boolean;
    class?: string;
    'aria-label'?: string;
    'aria-pressed'?: boolean;
    title?: string;
  } = $props();
  let host = $state<HTMLSpanElement>();
  $effect(() => {
    const element = host;
    void ariaLabel; void ariaPressed; void title; void disabled;
    let observer: MutationObserver | undefined, active = true;
    void tick().then(() => {
      if (!active || !element) return;
      const update = () => {
        const button = element.querySelector('button');
        if (!button) return;
        const content = (button.querySelector('.content') ?? button).cloneNode(true) as HTMLElement;
        content.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
        const name = ariaLabel ?? content.textContent?.trim();
        if (name) button.setAttribute('aria-label', name);
        const tooltip = title ?? (ariaLabel && !content.textContent?.trim() ? ariaLabel : undefined);
        if (tooltip) button.setAttribute('title', tooltip); else button.removeAttribute('title');
        if (ariaPressed === undefined) button.removeAttribute('aria-pressed'); else button.setAttribute('aria-pressed', String(ariaPressed));
      };
      update();
      observer = new MutationObserver(update);
      observer.observe(element, { childList: true, characterData: true, subtree: true });
    });
    return () => { active = false; observer?.disconnect(); };
  });
</script>

<span class={`control ${className}`} bind:this={host}>
  {#if bare}
    <Interactable registered={false} {disabled} on_close={onclick}>{@render children?.()}</Interactable>
  {:else if keys}
    <StaticButton {keys} {fire} {glide} {terminal} {disabled} on_close={onclick}>{@render children?.()}</StaticButton>
  {:else}
    <Button {priority} {glide} {terminal} {disabled} on_close={onclick}>{@render children?.()}</Button>
  {/if}
</span>
