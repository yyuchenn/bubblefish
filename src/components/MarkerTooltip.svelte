<script lang="ts">
  import { onMount, tick } from 'svelte';
  import type { RichText } from '../generated/core';
  import { previewTypesetting, type TypstPreferences } from '../runtime/typst-preferences';
  import { TypstRenderError } from '../runtime/typst-backend';
  import { translationSnippet, translationText } from '../runtime/translation';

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
  let image = $state<{ url: string; width: number; height: number; truncated: boolean }>();
  let fault = $state('');
  const maxWidth = $derived(Math.max(1, Math.min(320, viewportWidth - 16)));
  const maxHeight = $derived(Math.max(1, Math.min(320, viewportHeight - 16)));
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
  $effect(() => {
    image;
    fault;
    maxWidth;
    maxHeight;
    void tick().then(measure);
  });
  onMount(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  });
  $effect(() => {
    const profile = preferences;
    const request = {
      snippet: translationSnippet(translation),
      vertical: !horizontal,
      width: Math.max(1, Math.floor(maxWidth - 18)),
      height: Math.max(1, Math.floor(maxHeight - 18)),
      foreground,
      language,
    };
    image = undefined;
    fault = '';
    let active = true;
    let url = '';
    const timer = setTimeout(() => {
      void previewTypesetting(profile, request)
        .then((result) => {
          if (!active) return;
          if (!result.svg) {
            fault =
              result.diagnostics.map((item) => item.message).join('\n') ||
              'Typst 没有生成可预览内容';
            return;
          }
          url = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' }));
          image = { url, width: result.width, height: result.height, truncated: result.truncated };
        })
        .catch((error) => {
          if (!active) return;
          const line = error instanceof TypstRenderError ? error.diagnostics[0]?.line : undefined;
          const message = error instanceof Error ? error.message : String(error);
          fault = line ? `第 ${line} 行：${message}` : message;
        });
    }, 100);
    return () => {
      active = false;
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  });
</script>

<div
  class="marker-tooltip"
  class:horizontal
  class:truncated={image?.truncated}
  bind:this={element}
  role="tooltip"
  aria-label="译文预览"
  style:left={`${left}px`}
  style:top={`${top}px`}
  style:--tooltip-max-width={`${maxWidth}px`}
  style:--tooltip-max-height={`${maxHeight}px`}
  style:visibility={measuredWidth ? 'visible' : 'hidden'}
>
  <div class="marker-tooltip-content">
    {#if image}
      <img
        src={image.url}
        alt={translation.sourceOnly ? 'Typst 译文' : translationText(translation)}
        style:width={`${image.width}px`}
        style:height={`${image.height}px`}
      />
    {:else if fault}
      <span class="marker-tooltip-error">{fault}</span>
    {:else}
      <span>正在排版…</span>
    {/if}
  </div>
  {#if image?.truncated}<span
      class="marker-tooltip-ellipsis"
      aria-label="译文过长，更多内容请在编辑器查看">…</span
    >{/if}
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
  .marker-tooltip-content {
    max-width: max(1px, calc(var(--tooltip-max-width) - 18px));
    max-height: max(1px, calc(var(--tooltip-max-height) - 18px));
    overflow: hidden;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .marker-tooltip-content img {
    display: block;
    max-width: none;
  }
  .marker-tooltip-error {
    color: var(--danger);
    white-space: pre-line;
  }
  .marker-tooltip-ellipsis {
    position: absolute;
    right: 2px;
    bottom: 2px;
    padding: 0 3px;
    background: var(--surface);
    font-size: 14px;
    line-height: 16px;
  }
</style>
