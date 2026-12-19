<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { Geometry, ImageDocument, Marker } from '../generated/core';
  import { id, type AssetStore } from '../runtime/assets';
  import {
    createMarkerPreviewColorSampler,
    markerPreviewForeground,
  } from '../runtime/marker-preview-colors';
  import { usePopups } from '../runtime/popups';
  import type { MarkerViewMode } from '../runtime/preferences';
  import { defaultTypstPreferences, type TypstPreferences } from '../runtime/typst-preferences';
  import { translationSnippet } from '../runtime/translation';
  import MarkerTooltip from './MarkerTooltip.svelte';
  import MarkerTranslation from './MarkerTranslation.svelte';
  export type ZoomMode = 'fit' | 'width' | 'height' | 'free';
  let {
    projectId,
    image,
    assets,
    selectedId,
    pendingGeometries = {},
    hoverPreview = true,
    markerViewMode,
    markerPreviewBackground,
    markerPreviewAutoBackground,
    typstPreferences = defaultTypstPreferences,
    language = 'simplifiedChinese',
    foreground = '#172b43',
    hoveredId,
    onhover,
    onselect,
    onadd,
    onchange,
    onerror,
    onmenu,
    onview,
  }: {
    projectId: string;
    image: ImageDocument;
    assets: AssetStore;
    selectedId: string | null;
    pendingGeometries?: Record<string, Geometry>;
    hoverPreview?: boolean;
    markerViewMode: MarkerViewMode;
    markerPreviewBackground: string;
    markerPreviewAutoBackground: boolean;
    typstPreferences?: TypstPreferences;
    language?: string;
    foreground?: string;
    hoveredId: string | null;
    onhover: (id: string | null) => void;
    onselect: (id: string) => void;
    onadd: (geometry: Geometry, markerId?: string) => Promise<void>;
    onchange: (id: string, geometry: Geometry) => Promise<unknown>;
    onerror: (error: unknown) => void;
    onmenu: (id: string, action: 'delete' | 'convert') => void;
    onview: (view: { scale: number; mode: ZoomMode; outside: boolean }) => void;
  } = $props();
  let viewport: HTMLDivElement;
  let width = $state(0),
    height = $state(0),
    scale = $state(1),
    x = $state(0),
    y = $state(0);
  let mode = $state<ZoomMode>('fit');
  let preview = $state<{ id?: string; geometry: Geometry } | null>(null);
  type CreationFeedback = { markerId: string; geometry: Geometry; released: boolean };
  let drawingFeedback = $state.raw<CreationFeedback | null>(null);
  let releasedFeedback = $state.raw<CreationFeedback[]>([]);
  const creationFeedback = $derived(
    drawingFeedback ? [...releasedFeedback, drawingFeedback] : releasedFeedback,
  );
  let directHoveredId = $state<string | null>(null);
  type Rectangle = Extract<Geometry, { type: 'rectangle' }>;
  type ColorSample = { key: string; value?: string };
  type ColorSession = {
    scope: string;
    sampler: ReturnType<typeof createMarkerPreviewColorSampler>;
    colors: SvelteMap<string, ColorSample>;
  };
  let colorSession = $state.raw<ColorSession | null>(null);
  type MarkerLocation = { projectId: string; imageId: string; markerId: string };
  let pulse = $state.raw<(MarkerLocation & { token: number }) | null>(null);
  let pulseToken = 0;
  let lastSelection: (Omit<MarkerLocation, 'markerId'> & { markerId: string | null }) | undefined;
  let lastMarkerViewMode: MarkerViewMode | undefined;
  const popups = usePopups();
  const context = $derived(
    markerViewMode !== 'hidden' && $popups?.id === 'canvas-context'
      ? ($popups.marker ?? null)
      : null,
  );
  const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  type Gesture = {
    type: 'pan' | 'draw' | 'move' | 'resize';
    id: number;
    sx: number;
    sy: number;
    point: { x: number; y: number };
    original?: Geometry;
    markerId?: string;
    creationId?: string;
    handle?: string;
    viewX: number;
    viewY: number;
  };
  let gesture: Gesture | null = null;
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: {
    distance: number;
    scale: number;
    centerX: number;
    centerY: number;
    viewX: number;
    viewY: number;
  } | null = null;
  let lastImageId = '';
  let lastProjectId = '';
  let lastAssetId = '';
  const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n));
  const fitWidth = $derived(Math.max(1, width - 40) / image.width);
  const fitHeight = $derived(Math.max(1, height - 40) / image.height);
  const fitScale = $derived(clamp(Math.min(fitWidth, fitHeight), 0.001, 10));
  const previewScale = $derived(scale / fitScale);
  const outside = $derived(
    x + image.width * scale < 0 || y + image.height * scale < 0 || x > width || y > height,
  );
  const assetId = $derived(image.assetId);
  const imageId = $derived(image.id);
  const previewScope = $derived(JSON.stringify([projectId, imageId, assetId]));
  const src = $derived(assets.get(assetId)?.url ?? '');
  const rectangleSamples = $derived.by(() => {
    if (markerViewMode !== 'preview' || !markerPreviewAutoBackground) return;
    const rectangles = new Map<string, { geometry: Rectangle; key: string }>();
    for (const marker of image.markers) {
      const geometry = settledGeometry(marker);
      if (geometry.type === 'rectangle') {
        const key = `${geometry.x},${geometry.y},${geometry.width},${geometry.height}`;
        rectangles.set(marker.id, { geometry, key });
      }
    }
    return rectangles;
  });
  const hasRectangleSamples = $derived(!!rectangleSamples?.size);
  const pulseIndex = $derived(
    pulse?.projectId === projectId && pulse.imageId === imageId
      ? image.markers.findIndex((marker) => marker.id === pulse?.markerId)
      : -1,
  );
  const tooltipMarker = $derived(
    markerViewMode === 'classic' && hoverPreview && !$popups
      ? image.markers.find(
          (marker) =>
            marker.id === directHoveredId &&
            translationSnippet(marker.translation).trim().length > 0,
        )
      : undefined,
  );
  const tooltipAnchor = $derived.by(() => {
    if (!tooltipMarker) return { left: 0, right: 0, top: 0 };
    const geometry = displayGeometry(tooltipMarker),
      left = x + geometry.x * image.width * scale,
      top = y + geometry.y * image.height * scale;
    return geometry.type === 'point'
      ? { left: left - 12, right: left + 12, top: top - 32 }
      : { left, right: left + geometry.width * image.width * scale, top };
  });
  function clearDirectHover() {
    const previous = directHoveredId;
    directHoveredId = null;
    if (previous && hoveredId === previous) onhover(null);
  }
  function hoverMarker(event: PointerEvent, markerId: string) {
    if (
      event.pointerType !== 'mouse' ||
      event.buttons ||
      gesture ||
      pinch ||
      pointers.size ||
      $popups
    )
      return;
    directHoveredId = markerId;
    onhover(markerId);
  }
  function leaveMarker(markerId: string) {
    if (directHoveredId === markerId) clearDirectHover();
  }
  function settledGeometry(marker: Marker): Geometry {
    return pendingGeometries[marker.id] ?? marker.geometry;
  }
  function displayGeometry(marker: Marker): Geometry {
    return preview?.id === marker.id ? preview.geometry : settledGeometry(marker);
  }
  function geometryCenter(geometry: Geometry) {
    return geometry.type === 'rectangle'
      ? { x: geometry.x + geometry.width / 2, y: geometry.y + geometry.height / 2 }
      : geometry;
  }
  function previewBackground(marker: Marker): string {
    const session = colorSession;
    if (
      markerPreviewAutoBackground &&
      session?.scope === previewScope &&
      settledGeometry(marker).type === 'rectangle'
    ) {
      return session.colors.get(marker.id)?.value ?? markerPreviewBackground;
    }
    return markerPreviewBackground;
  }
  function flashMarker(markerId: string) {
    pulse = { projectId, imageId, markerId, token: ++pulseToken };
  }
  function point(clientX: number, clientY: number) {
    const rect = viewport.getBoundingClientRect();
    return {
      x: clamp((clientX - rect.left - x) / (image.width * scale)),
      y: clamp((clientY - rect.top - y) / (image.height * scale)),
    };
  }
  function rect(a: { x: number; y: number }, b: { x: number; y: number }): Rectangle {
    return {
      type: 'rectangle',
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    };
  }
  function creationGeometry(start: Gesture['point'], end: Gesture['point']): Geometry {
    const drawn = rect(start, end);
    return drawn.width >= 0.01 && drawn.height >= 0.01 ? drawn : { type: 'point', ...start };
  }
  function clearGesture() {
    gesture = null;
    preview = null;
    drawingFeedback = null;
  }
  function removeReleasedFeedback(markerId: string) {
    releasedFeedback = releasedFeedback.filter((feedback) => feedback.markerId !== markerId);
  }
  export function setMode(value: ZoomMode) {
    mode = value;
    if (!width || !height || !image.width || !image.height) return;
    if (value !== 'free')
      scale =
        value === 'fit' ? fitScale : clamp(value === 'width' ? fitWidth : fitHeight, 0.001, 10);
    x = (width - image.width * scale) / 2;
    y = (height - image.height * scale) / 2;
    if (value === 'width' && image.height * scale > height) y = 20;
    if (value === 'height' && image.width * scale > width) x = width - image.width * scale - 20;
  }
  export function zoomTo(value: number, anchorX = width / 2, anchorY = height / 2) {
    const next = clamp(value, 0.001, 10),
      ratio = next / scale;
    x = anchorX - (anchorX - x) * ratio;
    y = anchorY - (anchorY - y) * ratio;
    scale = next;
    mode = 'free';
  }
  export function reset() {
    setMode(mode === 'free' ? 'fit' : mode);
  }
  export function locate(marker: Marker, reveal = false) {
    const center = geometryCenter(displayGeometry(marker));
    x = width / 2 - center.x * image.width * scale;
    y = height / 2 - center.y * image.height * scale;
    if (reveal && markerViewMode === 'hidden') flashMarker(marker.id);
  }
  function pinchInfo() {
    const [a, b] = [...pointers.values()];
    return {
      distance: Math.hypot(a.x - b.x, a.y - b.y),
      centerX: (a.x + b.x) / 2,
      centerY: (a.y + b.y) / 2,
    };
  }
  function down(event: PointerEvent) {
    if (event.button !== 0 && event.pointerType !== 'touch') return;
    clearDirectHover();
    popups.close('interaction');
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    viewport.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      clearGesture();
      pinch = { ...pinchInfo(), scale, viewX: x, viewY: y };
      event.preventDefault();
      return;
    }
    if (pointers.size > 2) return;
    const pan = event.ctrlKey || event.metaKey || markerViewMode === 'hidden';
    const bounds = viewport.getBoundingClientRect(),
      localX = event.clientX - bounds.left,
      localY = event.clientY - bounds.top;
    if (
      !pan &&
      (localX < x ||
        localY < y ||
        localX > x + image.width * scale ||
        localY > y + image.height * scale)
    ) {
      clearGesture();
      return;
    }
    gesture = {
      type: pan ? 'pan' : 'draw',
      id: event.pointerId,
      sx: event.clientX,
      sy: event.clientY,
      point: point(event.clientX, event.clientY),
      creationId: !pan && markerViewMode === 'preview' ? id() : undefined,
      viewX: x,
      viewY: y,
    };
    event.preventDefault();
  }
  function markerDown(event: PointerEvent, marker: Marker, handle?: string) {
    if (markerViewMode === 'hidden' || event.ctrlKey || event.metaKey) return;
    if (event.button !== 0 && event.pointerType !== 'touch') return;
    clearDirectHover();
    event.stopPropagation();
    event.preventDefault();
    popups.close('interaction');
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    viewport.setPointerCapture(event.pointerId);
    if (pointers.size >= 2) {
      clearGesture();
      pinch = { ...pinchInfo(), scale, viewX: x, viewY: y };
      return;
    }
    onselect(marker.id);
    gesture = {
      type: handle ? 'resize' : 'move',
      id: event.pointerId,
      sx: event.clientX,
      sy: event.clientY,
      point: point(event.clientX, event.clientY),
      original: { ...displayGeometry(marker) },
      markerId: marker.id,
      handle,
      viewX: x,
      viewY: y,
    };
  }
  function move(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch && pointers.size >= 2) {
      const info = pinchInfo(),
        bounds = viewport.getBoundingClientRect();
      const next = clamp((pinch.scale * info.distance) / Math.max(1, pinch.distance), 0.001, 10),
        ratio = next / pinch.scale;
      x = info.centerX - bounds.left - (pinch.centerX - bounds.left - pinch.viewX) * ratio;
      y = info.centerY - bounds.top - (pinch.centerY - bounds.top - pinch.viewY) * ratio;
      scale = next;
      mode = 'free';
      return;
    }
    if (!gesture || gesture.id !== event.pointerId) return;
    const g = gesture,
      current = point(event.clientX, event.clientY);
    if (g.type === 'pan') {
      x = g.viewX + event.clientX - g.sx;
      y = g.viewY + event.clientY - g.sy;
      return;
    }
    if (g.type === 'draw') {
      if (g.creationId) {
        const geometry = creationGeometry(g.point, current);
        drawingFeedback =
          geometry.type === 'rectangle'
            ? { markerId: g.creationId, geometry, released: false }
            : null;
      } else preview = { geometry: rect(g.point, current) };
      return;
    }
    const original = g.original!;
    const dx = (event.clientX - g.sx) / (image.width * scale),
      dy = (event.clientY - g.sy) / (image.height * scale);
    if (g.type === 'move') {
      preview = {
        id: g.markerId,
        geometry: {
          ...original,
          x: clamp(original.x + dx, 0, original.type === 'rectangle' ? 1 - original.width : 1),
          y: clamp(original.y + dy, 0, original.type === 'rectangle' ? 1 - original.height : 1),
        },
      };
    } else if (original.type === 'rectangle') {
      let left = original.x,
        top = original.y,
        right = original.x + original.width,
        bottom = original.y + original.height;
      if (g.handle!.includes('w')) left = clamp(left + dx);
      if (g.handle!.includes('e')) right = clamp(right + dx);
      if (g.handle!.includes('n')) top = clamp(top + dy);
      if (g.handle!.includes('s')) bottom = clamp(bottom + dy);
      const next = rect({ x: left, y: top }, { x: right, y: bottom });
      if (next.width >= 0.001 && next.height >= 0.001) preview = { id: g.markerId, geometry: next };
    }
  }
  function up(event: PointerEvent, cancel = false) {
    if (cancel) clearDirectHover();
    pointers.delete(event.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      clearGesture();
      return;
    }
    const g = gesture;
    if (!g || g.id !== event.pointerId) return;
    if (!cancel && markerViewMode !== 'hidden') {
      if (g.type === 'draw') {
        const markerId = g.creationId;
        const creationMode = markerId ? 'preview' : 'classic';
        if (markerViewMode === creationMode) {
          const geometry = creationGeometry(g.point, point(event.clientX, event.clientY));
          if (markerId) {
            drawingFeedback = null;
            releasedFeedback = [...releasedFeedback, { markerId, geometry, released: true }];
          }
          void onadd(geometry, markerId).catch((error) => {
            if (markerId) removeReleasedFeedback(markerId);
            onerror(error);
          });
        }
      } else if (
        g.markerId &&
        preview &&
        Math.hypot(event.clientX - g.sx, event.clientY - g.sy) > 2
      )
        void onchange(g.markerId, preview.geometry).catch(onerror);
    }
    clearGesture();
  }
  function wheel(event: WheelEvent) {
    event.preventDefault();
    clearDirectHover();
    popups.close('interaction');
    if (event.ctrlKey || event.metaKey) {
      const r = viewport.getBoundingClientRect();
      zoomTo(
        scale * Math.exp(-event.deltaY * 0.002),
        event.clientX - r.left,
        event.clientY - r.top,
      );
    } else if (event.shiftKey) {
      x -= event.deltaY;
      y -= event.deltaX;
    } else {
      x -= event.deltaX;
      y -= event.deltaY;
    }
  }
  function openMenu(event: MouseEvent, markerId: string) {
    event.preventDefault();
    event.stopPropagation();
    clearDirectHover();
    onselect(markerId);
    const r = viewport.getBoundingClientRect();
    popups.open({
      id: 'canvas-context',
      trigger: event.currentTarget as HTMLElement,
      marker: {
        id: markerId,
        x: clamp(event.clientX - r.left, 0, Math.max(0, width - 180)),
        y: clamp(event.clientY - r.top, 0, Math.max(0, height - 100)),
      },
    });
  }
  onMount(() => {
    const observer = new ResizeObserver((entries) => {
      width = entries[0].contentRect.width;
      height = entries[0].contentRect.height;
      if (mode !== 'free') setMode(mode);
    });
    observer.observe(viewport);
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => {
      clearDirectHover();
      observer.disconnect();
      viewport.removeEventListener('wheel', wheel);
    };
  });
  $effect(() => {
    const pageChanged = imageId !== lastImageId || projectId !== lastProjectId;
    if (pageChanged || assetId !== lastAssetId) {
      clearDirectHover();
      lastImageId = imageId;
      lastProjectId = projectId;
      lastAssetId = assetId;
      clearGesture();
      releasedFeedback = [];
      pointers.clear();
      pinch = null;
      if (pageChanged) setMode(mode === 'free' ? 'fit' : mode);
    }
  });
  $effect(() => {
    onview({ scale, mode, outside });
  });
  $effect(() => {
    const value = markerViewMode;
    const previous = lastMarkerViewMode;
    if (value === previous) return;
    lastMarkerViewMode = value;
    untrack(() => {
      clearDirectHover();
      if ($popups?.id === 'canvas-context') popups.close('interaction');
      if (previous === 'preview') releasedFeedback = [];
      if (
        (value === 'hidden' && gesture?.type !== 'pan') ||
        (gesture?.type === 'draw' && (previous === 'preview' || value === 'preview'))
      )
        clearGesture();
    });
  });
  $effect(() => {
    const selection = { projectId, imageId, markerId: selectedId };
    const previous = lastSelection;
    lastSelection = selection;
    if (markerViewMode !== 'hidden' || !selection.markerId) pulse = null;
    else if (
      previous?.projectId !== selection.projectId ||
      previous?.imageId !== selection.imageId ||
      previous?.markerId !== selection.markerId
    ) {
      flashMarker(selection.markerId);
    }
  });
  $effect(() => {
    if (!hasRectangleSamples) {
      colorSession = null;
      return;
    }
    const sampler = createMarkerPreviewColorSampler(assets.file(assetId));
    colorSession = { scope: previewScope, sampler, colors: new SvelteMap() };
    return () => sampler.dispose();
  });
  $effect(() => {
    const session = colorSession;
    const rectangles = rectangleSamples;
    if (!session || session.scope !== previewScope || !rectangles) return;
    untrack(() => {
      for (const id of session.colors.keys()) if (!rectangles.has(id)) session.colors.delete(id);
      for (const [id, { geometry, key }] of rectangles) {
        const previous = session.colors.get(id);
        if (previous?.key === key) continue;
        const entry: ColorSample = { key, value: previous?.value };
        session.colors.set(id, entry);
        void session.sampler
          .sample(geometry)
          .catch(() => undefined)
          .then((value) => {
            if (
              colorSession === session &&
              session.scope === previewScope &&
              rectangleSamples?.get(id)?.key === key &&
              session.colors.get(id) === entry
            )
              session.colors.set(id, { key, value });
          });
      }
    });
  });
  $effect(() => {
    if ($popups || !image.markers.some((marker) => marker.id === directHoveredId))
      clearDirectHover();
  });
</script>

{#snippet markerBadge(geometry: Geometry, index: number | undefined)}
  {#if geometry.type === 'point'}
    <svg class="point-pin" viewBox="0 0 24 32" aria-hidden="true">
      <path
        fill="#fff"
        d="M12 0C5.373 0 0 5.373 0 12c0 6.6 5.2 12.8 12 20 6.8-7.2 12-13.4 12-20C24 5.373 18.627 0 12 0Z"
      />
      <path
        fill="currentColor"
        d="M12 2C6.477 2 2 6.477 2 12c0 5.3 4.3 10.9 10 17.1 5.7-6.2 10-11.8 10-17.1C22 6.477 17.523 2 12 2Z"
      />
    </svg>
  {/if}
  {#if index !== undefined}<span class="marker-number">{index + 1}</span>{/if}
{/snippet}

{#snippet resizeHandles(marker: Marker)}
  {#each handles as handle}
    <button
      class={`resize-handle ${handle}`}
      aria-label={`调整标记 ${handle}`}
      onpointerdown={(event) => markerDown(event, marker, handle)}
    ></button>
  {/each}
{/snippet}

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape') {
      clearDirectHover();
      clearGesture();
      popups.close('escape');
      pointers.clear();
      pinch = null;
    }
  }}
  onblur={() => {
    clearDirectHover();
    clearGesture();
    pointers.clear();
    pinch = null;
  }}
/>
<div
  class="canvas-viewport"
  data-popup-canvas
  bind:this={viewport}
  onpointerdown={down}
  onpointermove={move}
  onpointerup={(event) => up(event)}
  onpointercancel={(event) => up(event, true)}
  onlostpointercapture={(event) => {
    if (pointers.has(event.pointerId)) up(event, true);
  }}
  role="application"
  aria-label="图片标注画布"
  tabindex="-1"
  oncontextmenu={(event) => event.preventDefault()}
>
  <div
    class="canvas-sheet"
    style:left={`${x}px`}
    style:top={`${y}px`}
    style:width={`${image.width * scale}px`}
    style:height={`${image.height * scale}px`}
  >
    <img {src} alt={image.filename} draggable="false" class="canvas-image" />
    {#if markerViewMode === 'classic'}
      {#each image.markers as marker, index (marker.id)}
        {@const geometry = displayGeometry(marker)}
        <div
          class="canvas-marker"
          class:selected={selectedId === marker.id}
          class:hovered={hoveredId === marker.id}
          class:point={geometry.type === 'point'}
          class:rectangle={geometry.type === 'rectangle'}
          style:left={`${geometry.x * 100}%`}
          style:top={`${geometry.y * 100}%`}
          style:width={geometry.type === 'rectangle' ? `${geometry.width * 100}%` : undefined}
          style:height={geometry.type === 'rectangle' ? `${geometry.height * 100}%` : undefined}
          onpointerdown={(event) => markerDown(event, marker)}
          oncontextmenu={(event) => openMenu(event, marker.id)}
          onpointerenter={(event) => hoverMarker(event, marker.id)}
          onpointermove={(event) => hoverMarker(event, marker.id)}
          onpointerleave={() => leaveMarker(marker.id)}
          role="button"
          tabindex="-1"
          aria-label={`标记 ${index + 1}`}
        >
          {@render markerBadge(geometry, index)}
          {#if geometry.type === 'rectangle' && selectedId === marker.id}
            {@render resizeHandles(marker)}
          {/if}
        </div>
      {/each}
    {:else if markerViewMode === 'preview'}
      {#each image.markers as marker, index (marker.id)}
        {@const geometry = displayGeometry(marker)}
        {#if geometry.type === 'rectangle' && !marker.style.overlayText}
          <div
            class="canvas-preview-fill"
            style:left={`${geometry.x * 100}%`}
            style:top={`${geometry.y * 100}%`}
            style:width={`${geometry.width * 100}%`}
            style:height={`${geometry.height * 100}%`}
            style:background-color={previewBackground(marker)}
            onpointerdown={(event) => markerDown(event, marker)}
            oncontextmenu={(event) => openMenu(event, marker.id)}
            onpointerenter={(event) => hoverMarker(event, marker.id)}
            onpointermove={(event) => hoverMarker(event, marker.id)}
            onpointerleave={() => leaveMarker(marker.id)}
            role="button"
            tabindex="-1"
            aria-label={`标记 ${index + 1} 区域`}
          ></div>
        {/if}
      {/each}
      {#each image.markers as marker, index (marker.id)}
        {@const geometry = displayGeometry(marker)}
        {#if translationSnippet(marker.translation).trim()}
          {@const center = geometryCenter(geometry)}
          {@const background = previewBackground(marker)}
          <div
            class="canvas-preview-marker"
            class:selected={selectedId === marker.id}
            class:hovered={hoveredId === marker.id}
            style:left={`${center.x * 100}%`}
            style:top={`${center.y * 100}%`}
            style:transform={`translate(-50%, -50%) scale(${previewScale})`}
            onpointerdown={(event) => markerDown(event, marker)}
            oncontextmenu={(event) => openMenu(event, marker.id)}
            onpointerenter={(event) => hoverMarker(event, marker.id)}
            onpointermove={(event) => hoverMarker(event, marker.id)}
            onpointerleave={() => leaveMarker(marker.id)}
            role="button"
            tabindex="-1"
            aria-label={`标记 ${index + 1}`}
          >
            {#key previewScope}
              <MarkerTranslation
                translation={marker.translation}
                horizontal={marker.style.horizontal}
                preferences={typstPreferences}
                {language}
                foreground={markerPreviewForeground(foreground, background)}
                viewportWidth={width}
                viewportHeight={height}
                {background}
              />
            {/key}
          </div>
        {/if}
      {/each}
      {@const selected = image.markers.find((marker) => marker.id === selectedId)}
      {#if selected}
        {@const geometry = displayGeometry(selected)}
        {#if geometry.type === 'rectangle'}
          <div
            class="canvas-preview-handles"
            style:left={`${geometry.x * 100}%`}
            style:top={`${geometry.y * 100}%`}
            style:width={`${geometry.width * 100}%`}
            style:height={`${geometry.height * 100}%`}
          >
            {@render resizeHandles(selected)}
          </div>
        {/if}
      {/if}
      {#each creationFeedback as feedback (feedback.markerId)}
        {@const index = image.markers.findIndex((marker) => marker.id === feedback.markerId)}
        {@const marker = image.markers[index]}
        {@const geometry = marker ? displayGeometry(marker) : feedback.geometry}
        <div
          class="canvas-marker canvas-marker-creation selected"
          class:point={geometry.type === 'point'}
          class:rectangle={geometry.type === 'rectangle'}
          class:released={feedback.released}
          style:left={`${geometry.x * 100}%`}
          style:top={`${geometry.y * 100}%`}
          style:width={geometry.type === 'rectangle' ? `${geometry.width * 100}%` : undefined}
          style:height={geometry.type === 'rectangle' ? `${geometry.height * 100}%` : undefined}
          onanimationend={() => removeReleasedFeedback(feedback.markerId)}
          aria-hidden="true"
        >
          {@render markerBadge(geometry, marker ? index : undefined)}
        </div>
      {/each}
    {:else if pulse && pulseIndex >= 0}
      {@const geometry = displayGeometry(image.markers[pulseIndex])}
      {@const token = pulse.token}
      {#key token}
        <div
          class="canvas-marker canvas-marker-pulse selected"
          class:point={geometry.type === 'point'}
          class:rectangle={geometry.type === 'rectangle'}
          style:left={`${geometry.x * 100}%`}
          style:top={`${geometry.y * 100}%`}
          style:width={geometry.type === 'rectangle' ? `${geometry.width * 100}%` : undefined}
          style:height={geometry.type === 'rectangle' ? `${geometry.height * 100}%` : undefined}
          onanimationend={() => {
            if (pulse?.token === token) pulse = null;
          }}
          aria-hidden="true"
        >
          {@render markerBadge(geometry, pulseIndex)}
        </div>
      {/key}
    {/if}
    {#if markerViewMode === 'classic' && preview && !preview.id && preview.geometry.type === 'rectangle'}
      <div
        class="draw-preview"
        style:left={`${preview.geometry.x * 100}%`}
        style:top={`${preview.geometry.y * 100}%`}
        style:width={`${preview.geometry.width * 100}%`}
        style:height={`${preview.geometry.height * 100}%`}
      ></div>
    {/if}
  </div>
  {#if tooltipMarker}
    <MarkerTooltip
      translation={tooltipMarker.translation}
      horizontal={tooltipMarker.style.horizontal}
      preferences={typstPreferences}
      {language}
      {foreground}
      anchor={tooltipAnchor}
      viewportWidth={width}
      viewportHeight={height}
    />
  {/if}
  {#if outside}<button
      class="reset-image"
      onpointerdown={(event) => event.stopPropagation()}
      onclick={reset}>↺ 图片归位</button
    >{/if}
  {#if context}
    <div
      class="context-menu"
      style:left={`${context.x}px`}
      style:top={`${context.y}px`}
      onpointerdown={(event) => event.stopPropagation()}
      role="menu"
      tabindex="-1"
      use:popups.boundary={{ id: 'canvas-context', token: $popups?.token }}
    >
      <button
        onclick={() => {
          const id = context!.id;
          popups.close('action');
          onmenu(id, 'convert');
        }}
        >转换为{image.markers.find((m) => m.id === context!.id)?.geometry.type === 'point'
          ? '矩形'
          : '点'}标记</button
      >
      <button
        class="danger"
        onclick={() => {
          const id = context!.id;
          popups.close('action');
          onmenu(id, 'delete');
        }}>删除标记</button
      >
    </div>
  {/if}
</div>

<style>
  .canvas-preview-fill,
  .canvas-preview-marker,
  .canvas-preview-handles {
    position: absolute;
  }
  .canvas-preview-fill {
    cursor: move;
    z-index: 1;
  }
  .canvas-preview-marker {
    pointer-events: none;
    width: max-content;
    z-index: 2;
  }
  .canvas-preview-marker.hovered {
    z-index: 3;
  }
  .canvas-preview-marker.selected {
    z-index: 4;
  }
  .canvas-preview-marker :global(.marker-translation-inline) {
    cursor: move;
    pointer-events: auto;
  }
  .canvas-preview-handles {
    border: 2px solid #f19340;
    pointer-events: none;
    z-index: 5;
  }
  .canvas-preview-handles :global(.resize-handle) {
    pointer-events: auto;
  }
  .canvas-marker-creation.selected {
    pointer-events: none;
    z-index: 6;
  }
  .canvas-marker-creation.released {
    animation: creation-fade 160ms ease-in 1s both;
  }
  @keyframes creation-fade {
    from {
      opacity: 1;
    }
    to {
      opacity: 0;
    }
  }
  .canvas-marker-pulse {
    animation: marker-pulse 1280ms ease-in-out both;
    pointer-events: none;
  }
  @keyframes marker-pulse {
    0%,
    100% {
      opacity: 0;
    }
    9.375%,
    87.5% {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .canvas-marker-creation.released {
      animation-duration: 1ms;
      animation-timing-function: steps(1, end);
    }
    .canvas-marker-pulse {
      animation: marker-pulse-static 1s steps(1, end) both;
    }
    @keyframes marker-pulse-static {
      from {
        opacity: 1;
      }
      to {
        opacity: 0;
      }
    }
  }
</style>
