<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import {
    defaultTypstPreferences,
    previewTypesetting,
    readTypstPackage,
    readTypstResources,
    typesettingForeground,
    type TypstPreferences,
  } from '../runtime/typst-preferences';
  import { message } from '../runtime/workbench';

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

  function edit(change: Partial<TypstPreferences>) {
    draft = { ...draft, ...change };
    feedback = '';
    fault = '';
  }

  async function importFiles(input: HTMLInputElement, kind: 'package' | 'font' | 'asset') {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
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
    }
  }

  async function apply() {
    busy = true;
    fault = '';
    feedback = '';
    try {
      const profile = draft;
      const snippet = '#strong[人类]#text("有「三大欲望」：")#emphasis-dot[食欲]#text("、")#strike[性欲]#text("、")#emph[睡眠欲]#text("！！")#linebreak()その#ruby([中], [なか])#text("でも、え~~、")#ruby([食欲], [しょくよく])は#ruby([人], [ひと])によって#ruby([生命維持], [せいめいいじ])の#ruby([為], [ため])に#ruby([必要], [ひつよう])な#ruby([行動], [こうどう])#text("であり、")#ruby([動物系], [どうぶつけい])においては#ruby([快感], [かいかん])を#ruby([齎], [もたら])#text("し、")#ruby([優先], [ゆうせん])して#ruby([行動], [こうどう])#text("するよう……")';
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
    for (const url of sampleUrls) URL.revokeObjectURL(url);
  });
</script>

<fieldset class="typst-settings" disabled={busy}>
  <legend>Typst 渲染器</legend>
  <label>
    排版宏包
    <select
      value={draft.packageSpec}
      onchange={(event) => edit({ packageSpec: event.currentTarget.value })}
    >
      <option value="">内置漫画宏包</option>
      {#each draft.packages as pkg (pkg.spec)}
        <option value={pkg.spec}>{pkg.spec}</option>
      {/each}
    </select>
  </label>
  <label>
    导入本地宏包 ZIP
    <input
      type="file"
      accept=".zip,application/zip"
      onchange={(event) => void importFiles(event.currentTarget, 'package')}
    />
  </label>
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
  <label>
    导入字体
    <input
      type="file"
      accept=".ttf,.otf,.ttc,.otc"
      multiple
      onchange={(event) => void importFiles(event.currentTarget, 'font')}
    />
  </label>
  <label>
    导入其他 Typst 资源
    <input
      type="file"
      multiple
      onchange={(event) => void importFiles(event.currentTarget, 'asset')}
    />
  </label>
  {#each draft.resources as resource (resource.path)}
    <div class="typst-resource">
      <code>/{resource.path}</code>
      <button
        aria-label={`移除 ${resource.path}`}
        onclick={() =>
          edit({
            resources: draft.resources.filter((item) => item.path !== resource.path),
          })}>移除</button
      >
    </div>
  {/each}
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
    resize: vertical;
    font-family: monospace;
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
