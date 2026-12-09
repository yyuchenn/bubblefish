<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { previewTypstFont, type TypstResource } from '../runtime/typst-backend';
  import {
    defaultTypstPreferences,
    previewTypesetting,
    readTypstPackage,
    readTypstResources,
    typesettingForeground,
    type TypstPreferences,
  } from '../runtime/typst-preferences';
  import { message } from '../runtime/workbench';
  import Icon from './Icon.svelte';

  let {
    preferences,
    onapply,
    language = 'simplifiedChinese',
  }: {
    preferences: TypstPreferences;
    onapply: (next: TypstPreferences) => Promise<void>;
    language?: string;
  } = $props();
  let draft = $state.raw(untrack(() => preferences));
  let busy = $state(false);
  let fault = $state('');
  let feedback = $state('');
  let sampleUrls = $state<string[]>([]);
  let disposed = false;

  interface FontSample {
    family: string;
    url?: string;
    width?: number;
    height?: number;
  }
  interface FontPreview {
    families: FontSample[];
    error?: string;
  }

  const importPackageOption = '__import_local_package__';
  let packageInput: HTMLInputElement;
  let fontInput: HTMLInputElement;
  let assetInput: HTMLInputElement;
  let resourceSummary: HTMLElement;
  let resourcesOpen = $state(false);
  let fontPreviews = $state.raw(new Map<TypstResource, FontPreview>());
  let previewTask = $state.raw<{ resource: TypstResource; controller: AbortController }>();
  const fontResources = $derived(draft.resources.filter((resource) => resource.kind === 'font'));
  const assetResources = $derived(draft.resources.filter((resource) => resource.kind === 'asset'));
  const resourceGroups = $derived([
    { label: '字体', resources: fontResources },
    { label: '其他资源', resources: assetResources },
  ]);

  $effect(() => {
    if (!resourcesOpen || busy || previewTask) return;
    const resource = fontResources.find((font) => !fontPreviews.has(font));
    if (resource) void loadFontPreview(resource);
  });

  function releaseFontSamples(families: FontSample[]) {
    for (const family of families) {
      if (family.url) URL.revokeObjectURL(family.url);
    }
  }

  async function loadFontPreview(resource: TypstResource) {
    const controller = new AbortController();
    previewTask = { resource, controller };
    const families: FontSample[] = [];
    let error: string | undefined;
    try {
      const previews = await previewTypstFont(resource, controller.signal);
      if (controller.signal.aborted) return;
      for (const { family, svg, width, height } of previews) {
        const url = svg
          ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
          : undefined;
        families.push({ family, url, width, height });
      }
      if (!families.length) error = '未能读取字体家族';
    } catch (cause) {
      releaseFontSamples(families);
      families.length = 0;
      error = message(cause);
    } finally {
      if (!disposed) previewTask = undefined;
    }
    if (!controller.signal.aborted) {
      fontPreviews = new Map(fontPreviews).set(resource, { families, error });
    }
  }

  function edit(change: Partial<TypstPreferences>) {
    if (change.resources) {
      const remaining = new Set(change.resources);
      if (previewTask && !remaining.has(previewTask.resource)) previewTask.controller.abort();
      const retained = new Map<TypstResource, FontPreview>();
      for (const [resource, preview] of fontPreviews) {
        if (remaining.has(resource)) retained.set(resource, preview);
        else releaseFontSamples(preview.families);
      }
      fontPreviews = retained;
    }
    draft = { ...draft, ...change };
    feedback = '';
    fault = '';
  }

  async function importFiles(input: HTMLInputElement, kind: 'package' | 'font' | 'asset') {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    const trigger = document.activeElement;
    busy = true;
    fault = '';
    try {
      if (kind === 'package') {
        const item = await readTypstPackage(files[0]);
        edit({
          packages: [...draft.packages.filter((pkg) => pkg.spec !== item.spec), item],
          packageSpec: item.spec,
        });
      } else {
        const additions = await readTypstResources(files, kind);
        const resources = new Map(draft.resources.map((item) => [item.path, item]));
        for (const item of additions) resources.set(item.path, item);
        edit({ resources: [...resources.values()] });
      }
    } catch (error) {
      fault = message(error);
    } finally {
      busy = false;
      if (trigger instanceof HTMLElement && trigger !== document.body) {
        await tick();
        if (!disposed && document.activeElement === document.body) trigger.focus();
      }
    }
  }

  async function apply() {
    busy = true;
    fault = '';
    feedback = '';
    try {
      const profile = draft;
      const snippet =
        '#strong[人类]#text("有「三大欲望」：")#emphasis-dot[食欲]#text("、")#strike[性欲]#text("、")#emph[睡眠欲]#text("！！")#linebreak()その#ruby([中], [なか])#text("でも、え~~、")#ruby([食欲], [しょくよく])は#ruby([人], [ひと])によって#ruby([生命維持], [せいめいいじ])の#ruby([為], [ため])に#ruby([必要], [ひつよう])な#ruby([行動], [こうどう])#text("であり、")#ruby([動物系], [どうぶつけい])においては#ruby([快感], [かいかん])を#ruby([齎], [もたら])#text("し、")#ruby([優先], [ゆうせん])して#ruby([行動], [こうどう])#text("するよう……")';
      const foreground = typesettingForeground(
        getComputedStyle(document.documentElement).getPropertyValue('--strong'),
      );
      const samples = [];
      for (const vertical of [false, true]) {
        const result = await previewTypesetting(profile, {
          snippet,
          vertical,
          width: 240,
          height: 240,
          language,
          foreground,
        });
        if (!result.svg) throw new Error('Typst 样张没有生成图像');
        samples.push(result.svg);
      }
      if (disposed) return;
      await onapply(profile);
      if (disposed) return;
      for (const url of sampleUrls) URL.revokeObjectURL(url);
      sampleUrls = samples.map((svg) =>
        URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })),
      );
      feedback = '已应用 Typst 设置';
    } catch (error) {
      fault = message(error);
    } finally {
      busy = false;
    }
  }

  onDestroy(() => {
    disposed = true;
    previewTask?.controller.abort();
    for (const preview of fontPreviews.values()) releaseFontSamples(preview.families);
    for (const url of sampleUrls) URL.revokeObjectURL(url);
  });
</script>

<fieldset class="typst-settings" disabled={busy}>
  <legend>Typst 渲染器</legend>
  <label>
    排版宏包
    <select
      value={draft.packageSpec}
      onchange={(event) => {
        const select = event.currentTarget;
        if (select.value === importPackageOption) {
          select.value = draft.packageSpec;
          packageInput.click();
        } else {
          edit({ packageSpec: select.value });
        }
      }}
    >
      <option value="">内置漫画宏包</option>
      {#each draft.packages as pkg (pkg.spec)}
        <option value={pkg.spec}>{pkg.spec}</option>
      {/each}
      <option value={importPackageOption}>导入本地宏包 ZIP…</option>
    </select>
  </label>
  <input
    bind:this={packageInput}
    type="file"
    accept=".zip,application/zip"
    hidden
    onchange={(event) => void importFiles(event.currentTarget, 'package')}
  />
  {#each draft.packages as pkg (pkg.spec)}
    <div class="typst-resource">
      <code>{pkg.spec}</code>
      <button
        aria-label={`移除 ${pkg.spec}`}
        onclick={() =>
          edit({
            packages: draft.packages.filter((item) => item.spec !== pkg.spec),
            ...(draft.packageSpec === pkg.spec ? { packageSpec: '' } : {}),
          })}>移除</button
      >
    </div>
  {/each}
  <label>
    Typst 前置代码
    <textarea
      rows="4"
      spellcheck="false"
      value={draft.preamble}
      oninput={(event) => edit({ preamble: event.currentTarget.value })}></textarea>
  </label>
  <small
    >可用 <code>#set text(font: "字体家族")</code> 选择导入的字体。宏包可用 <code>@local</code> 导入。</small
  >
  <div class="typst-imports">
    <button type="button" class="secondary-button" onclick={() => fontInput.click()}
      >导入字体</button
    >
    <button type="button" class="secondary-button" onclick={() => assetInput.click()}
      >导入其他资源</button
    >
  </div>
  <input
    bind:this={fontInput}
    type="file"
    accept=".ttf,.otf,.ttc,.otc"
    multiple
    hidden
    onchange={(event) => void importFiles(event.currentTarget, 'font')}
  />
  <input
    bind:this={assetInput}
    type="file"
    multiple
    hidden
    onchange={(event) => void importFiles(event.currentTarget, 'asset')}
  />
  <details
    class="typst-resource-list"
    ontoggle={(event) => (resourcesOpen = event.currentTarget.open)}
  >
    <summary bind:this={resourceSummary}>
      <Icon name={resourcesOpen ? 'down' : 'chevron'} size={14} />
      <span>已导入资源（字体 {fontResources.length} · 其他资源 {assetResources.length}）</span>
    </summary>
    {#if resourcesOpen}
      <div class="typst-resource-items">
        {#each resourceGroups as { label, resources } (label)}
          {#if resources.length}
            <section class="typst-resource-group">
              <h4>{label}</h4>
              <ul>
                {#each resources as resource (resource.path)}
                  <li>
                    <div class="typst-resource">
                      <code>/{resource.path}</code>
                      <button
                        type="button"
                        aria-label={`移除 ${resource.path}`}
                        onclick={(event) => {
                          if (document.activeElement === event.currentTarget)
                            resourceSummary.focus();
                          edit({ resources: draft.resources.filter((item) => item !== resource) });
                        }}>移除</button
                      >
                    </div>
                    {#if resource.kind === 'font'}
                      {@const preview = fontPreviews.get(resource)}
                      {#if !preview}
                        <small>正在准备字体预览…</small>
                      {:else if preview.error}
                        <small class="typst-error">字体预览不可用：{preview.error}</small>
                      {:else}
                        {#each preview.families as { family, url, width, height } (family)}
                          <div class="typst-font-family">
                            <strong>{family}</strong>
                            {#if url}
                              <div
                                class="typst-font-sample"
                                role="img"
                                aria-label={`字体预览 ${family}`}
                                style:mask-image={`url("${url}")`}
                                style:width={width ? `${width}px` : undefined}
                                style:height={height ? `${height}px` : undefined}
                              ></div>
                            {:else}
                              <small>字体预览不可用</small>
                            {/if}
                          </div>
                        {/each}
                      {/if}
                    {/if}
                  </li>
                {/each}
              </ul>
            </section>
          {/if}
        {/each}
        {#if !draft.resources.length}<small>尚未导入资源</small>{/if}
      </div>
    {/if}
  </details>
  <div class="typst-actions">
    <button class="secondary-button" onclick={() => edit({ ...defaultTypstPreferences })}
      >恢复默认</button
    >
    <button class="primary-button" onclick={() => void apply()}
      >{busy ? '处理中…' : '验证并应用'}</button
    >
  </div>
  {#if fault}<p class="typst-error" role="alert">{fault}</p>{/if}
  {#if feedback}<p role="status">{feedback}</p>{/if}
  {#if sampleUrls.length}
    <div class="typst-samples">
      {#each sampleUrls as url, index (url)}
        <img src={url} alt={index === 0 ? 'Typst 横排样张' : 'Typst 纵排样张'} />
      {/each}
    </div>
  {/if}
</fieldset>

<style>
  .typst-settings {
    display: grid;
    gap: 10px;
    min-width: 0;
    margin: 16px 0;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 7px;
  }
  label {
    display: grid;
    gap: 5px;
  }
  textarea,
  select {
    width: 100%;
    padding: 7px;
  }
  textarea {
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
    background: var(--surface);
    resize: vertical;
    font-family: monospace;
  }
  textarea:focus-visible {
    border-color: var(--accent);
    outline: 2px solid var(--accent-soft);
    outline-offset: 0;
  }
  small {
    color: var(--muted);
  }
  .typst-resource {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .typst-resource code {
    overflow-wrap: anywhere;
  }
  .typst-resource button {
    flex-shrink: 0;
  }
  .typst-imports {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .typst-imports button {
    height: auto;
    min-height: 36px;
    padding: 6px 8px;
    white-space: normal;
  }
  .typst-resource-list {
    min-width: 0;
    border: 1px solid var(--line);
    border-radius: var(--control-radius);
  }
  .typst-resource-list summary {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    font-weight: 550;
    cursor: pointer;
  }
  .typst-resource-list summary :global(svg) {
    flex-shrink: 0;
  }
  .typst-resource-items {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    padding: 0 10px 10px;
  }
  .typst-resource-group h4 {
    margin: 0 0 4px;
    color: var(--strong);
    font-size: 12px;
    font-weight: 600;
  }
  .typst-resource-group ul {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .typst-resource-group li + li {
    padding-top: 6px;
    border-top: 1px solid var(--line);
  }
  .typst-font-family {
    margin-top: 6px;
    overflow-wrap: anywhere;
  }
  .typst-font-family strong {
    display: block;
    color: var(--strong);
    font-weight: 600;
  }
  .typst-font-sample {
    max-width: 100%;
    height: 36px;
    background-color: var(--strong);
    mask-mode: alpha;
    mask-repeat: no-repeat;
    mask-position: left center;
    mask-size: contain;
  }
  .typst-actions,
  .typst-samples {
    display: flex;
    gap: 8px;
  }
  .typst-actions {
    justify-content: flex-end;
    flex-wrap: wrap;
  }
  .typst-samples {
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .typst-samples img {
    max-width: 100%;
  }
  .typst-error {
    color: var(--danger);
    overflow-wrap: anywhere;
  }
</style>
