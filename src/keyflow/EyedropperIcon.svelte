<script lang="ts">
  /** The glass holds `color`: the brush color, or the color being sampled. */
  let { color = 'none' }: { color?: string } = $props();
</script>

<!-- Lucide's Pipette icon, ISC licensed: https://lucide.dev/icons/pipette -->
<svg data-icon="eyedropper" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path class="eyedropper-glass" style:fill={color} d="m12 9-8.414 8.414A2 2 0 0 0 3 18.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 3.828 21h1.344a2 2 0 0 0 1.414-.586L15 12Z" />
  <path d="m18 9 .4.4a1 1 0 1 1-3 3l-3.8-3.8a1 1 0 1 1 3-3l.4.4 3.4-3.4a1 1 0 1 1 3 3z" />
  <path d="m2 22 .414-.414" />
</svg>

<style>svg { display: inline-block; width: 1.15em; height: 1.15em; vertical-align: -.2em; flex: none; }</style>
