<script lang="ts" module>
  export const markerTranslationLimit = (size: number) => Math.max(1, Math.min(320, size - 16));
</script>

<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import type { RichText } from '../generated/core';
  import {
    previewInlineTypesetting,
    previewTypesetting,
    type TypstPreferences,
  } from '../runtime/typst-preferences';
  import { TypstRenderError } from '../runtime/typst-backend';
  import { translationSnippet, translationText } from '../runtime/translation';

  let {
    translation,
    horizontal,
    preferences,
    language,
    foreground,
    viewportWidth,
    viewportHeight,
    background,
    truncated = $bindable(false),
  }: {
    translation: RichText;
    horizontal: boolean;
    preferences: TypstPreferences;
    language: string;
    foreground: string;
    viewportWidth: number;
    viewportHeight: number;
    background?: string;
    truncated?: boolean;
  } = $props();

  const inline = $derived(background !== undefined);
  const snippet = $derived(translationSnippet(translation));
  const vertical = $derived(!horizontal);
  const profile = $derived(preferences);
  const renderLanguage = $derived(language);
  const effectiveForeground = $derived(foreground);
  const alt = $derived(translation.sourceOnly ? 'Typst 译文' : translationText(translation));
  const width = $derived(Math.max(1, Math.floor(markerTranslationLimit(viewportWidth) - 18)));
  const height = $derived(Math.max(1, Math.floor(markerTranslationLimit(viewportHeight) - 18)));
  type RenderedTranslation = {
    url: string;
    width: number;
    height: number;
    truncated: boolean;
    snippet: string;
    foreground: string;
  };
  let image = $state.raw<RenderedTranslation>();
  let fault = $state('');
  let lastAlt = $state('');
  let lastBackground = $state<string>();

  $effect(() => {
    truncated = image?.truncated ?? false;
    if (image?.snippet === snippet) lastAlt = alt;
    if (image?.foreground === effectiveForeground) lastBackground = background;
  });

  function publish(next?: RenderedTranslation) {
    const previous = untrack(() => image);
    image = next;
    if (previous) void tick().then(() => URL.revokeObjectURL(previous.url));
  }

  onDestroy(() => {
    if (image) URL.revokeObjectURL(image.url);
  });

  $effect(() => {
    const renderProfile = profile;
    const request = {
      snippet,
      vertical,
      width,
      height,
      foreground: effectiveForeground,
      language: renderLanguage,
    };
    const inlinePreview = inline;
    const emptyInline = inlinePreview && !request.snippet.trim();
    if (!inlinePreview || emptyInline) publish();
    fault = '';
    if (emptyInline) return;

    const controller = new AbortController();
    const { signal } = controller;
    let candidate: string | undefined;
    function releaseCandidate() {
      if (candidate) URL.revokeObjectURL(candidate);
      candidate = undefined;
    }
    const timer = setTimeout(() => {
      const pending = inlinePreview
        ? previewInlineTypesetting(renderProfile, request, signal)
        : previewTypesetting(renderProfile, request);
      void pending
        .then(async (result) => {
          if (signal.aborted) return;
          if (!result.svg) {
            publish();
            if (!inlinePreview)
              fault =
                result.diagnostics.map((item) => item.message).join('\n') ||
                'Typst 没有生成可预览内容';
            return;
          }
          const url = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' }));
          candidate = url;
          if (inlinePreview) {
            const preload = new Image();
            preload.src = url;
            await preload.decode();
            if (signal.aborted) return;
          }
          publish({
            url,
            width: result.width,
            height: result.height,
            truncated: result.truncated,
            snippet: request.snippet,
            foreground: request.foreground,
          });
          candidate = undefined;
        })
        .catch((error) => {
          releaseCandidate();
          if (signal.aborted) return;
          publish();
          if (inlinePreview) return;
          const line = error instanceof TypstRenderError ? error.diagnostics[0]?.line : undefined;
          const message = error instanceof Error ? error.message : String(error);
          fault = line ? `第 ${line} 行：${message}` : message;
        });
    }, 100);
    return () => {
      controller.abort();
      clearTimeout(timer);
      releaseCandidate();
    };
  });
</script>

{#snippet renderedImage(value: RenderedTranslation)}
  <img
    src={value.url}
    alt={value.snippet === snippet ? alt : lastAlt}
    draggable="false"
    style:width={`${value.width}px`}
    style:height={`${value.height}px`}
  />
{/snippet}

{#snippet ellipsis()}
  <span class="marker-tooltip-ellipsis" aria-label="译文过长，更多内容请在编辑器查看">…</span>
{/snippet}

{#if inline}
  {#if image}
    <div
      class="marker-translation-inline"
      style:--translation-background={image.foreground === effectiveForeground
        ? background
        : lastBackground}
      style:color={image.foreground}
    >
      {@render renderedImage(image)}
      {#if image.truncated}{@render ellipsis()}{/if}
    </div>
  {/if}
{:else}
  <div class="marker-tooltip-content">
    {#if image}
      {@render renderedImage(image)}
    {:else if fault}
      <span class="marker-tooltip-error">{fault}</span>
    {:else}
      <span>正在排版…</span>
    {/if}
  </div>
  {#if image?.truncated}{@render ellipsis()}{/if}
{/if}

<style>
  .marker-tooltip-content {
    max-width: max(1px, calc(var(--tooltip-max-width) - 18px));
    max-height: max(1px, calc(var(--tooltip-max-height) - 18px));
    overflow: hidden;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .marker-translation-inline {
    position: relative;
    width: max-content;
    padding: 9px;
    overflow: hidden;
    background: var(--translation-background);
  }
  img {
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
    background: var(--translation-background, var(--surface));
    font-size: 14px;
    line-height: 16px;
  }
</style>
