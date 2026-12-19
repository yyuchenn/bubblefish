<script lang="ts">
  import { onMount } from 'svelte';
  import type { RichText } from '../generated/core';
  import type { TypstPreferences } from '../runtime/typst-preferences';
  import MarkerTranslation, { markerTranslationLimit } from './MarkerTranslation.svelte';

  let {
    translation,
    horizontal,
    preferences,
    language,
    foreground,
    anchor,
    viewportWidth,
    viewportHeight,
  }: {
    translation: RichText;
    horizontal: boolean;
    preferences: TypstPreferences;
    language: string;
    foreground: string;
    anchor: { left: number; right: number; top: number };
    viewportWidth: number;
    viewportHeight: number;
  } = $props();
  let element: HTMLDivElement;
  let measuredWidth = $state(0),
    measuredHeight = $state(0);
  let truncated = $state(false);
  const maxWidth = $derived(markerTranslationLimit(viewportWidth));
  const maxHeight = $derived(markerTranslationLimit(viewportHeight));
  const left = $derived(
    Math.max(
      8,
      Math.min(
        anchor.right + 12 + measuredWidth <= viewportWidth - 8
          ? anchor.right + 12
          : anchor.left - measuredWidth - 12,
        viewportWidth - measuredWidth - 8,
      ),
    ),
  );
  const top = $derived(Math.max(8, Math.min(anchor.top, viewportHeight - measuredHeight - 8)));
  function measure() {
    if (!element?.isConnected) return;
    const bounds = element.getBoundingClientRect();
    measuredWidth = bounds.width;
    measuredHeight = bounds.height;
  }
  onMount(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  });
</script>

<div
  class="marker-tooltip"
  class:horizontal
  class:truncated
  bind:this={element}
  role="tooltip"
  aria-label="译文预览"
  style:left={`${left}px`}
  style:top={`${top}px`}
  style:--tooltip-max-width={`${maxWidth}px`}
  style:--tooltip-max-height={`${maxHeight}px`}
  style:visibility={measuredWidth ? 'visible' : 'hidden'}
>
  <MarkerTranslation
    {translation}
    {horizontal}
    {preferences}
    {language}
    {foreground}
    {viewportWidth}
    {viewportHeight}
    bind:truncated
  />
</div>

<style>
  .marker-tooltip {
    position: absolute;
    z-index: 8;
    display: flex;
    width: max-content;
    max-width: var(--tooltip-max-width);
    max-height: var(--tooltip-max-height);
    padding: 8px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--strong);
    box-shadow: 0 4px 18px #0003;
    pointer-events: none;
    user-select: none;
  }
</style>
