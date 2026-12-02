<script module lang="ts">
  const tabs = [
    { id: 'appearance', label: '外观', icon: 'sun' },
    { id: 'editor', label: '编辑', icon: 'settings' },
    { id: 'plugins', label: '插件', icon: 'plugins' },
    { id: 'updates', label: '更新', icon: 'download' },
  ] as const;

  export type SettingsTab = (typeof tabs)[number]['id'];
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';

  let {
    selected,
    onselect,
    appearance,
    editor,
    pluginManagement,
    updates,
  }: {
    selected: SettingsTab;
    onselect(tab: SettingsTab): void;
    appearance: Snippet;
    editor: Snippet;
    pluginManagement: Snippet;
    updates: Snippet;
  } = $props();
  const id = $props.id();
  const content = $derived({ appearance, editor, plugins: pluginManagement, updates });

  function navigate(event: KeyboardEvent, current: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
        next = (current + tabs.length - 1) % tabs.length;
        break;
      case 'ArrowDown':
        next = (current + 1) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const tab = tabs[next].id;
    onselect(tab);
    document.getElementById(`${id}-tab-${tab}`)?.focus();
  }
</script>

<div class="settings-layout">
  <div class="settings-tabs" role="tablist" aria-label="设置分类" aria-orientation="vertical">
    {#each tabs as tab, index (tab.id)}
      <button
        type="button"
        id={`${id}-tab-${tab.id}`}
        role="tab"
        aria-selected={selected === tab.id}
        aria-controls={`${id}-panel-${tab.id}`}
        tabindex={selected === tab.id ? 0 : -1}
        onkeydown={(event) => navigate(event, index)}
        onclick={(event) => {
          onselect(tab.id);
          event.currentTarget.focus();
        }}
      >
        <Icon name={tab.icon} size={16} />
        {tab.label}
      </button>
    {/each}
  </div>
  {#each tabs as tab (tab.id)}
    <div
      class="settings-tab-panel"
      id={`${id}-panel-${tab.id}`}
      role="tabpanel"
      aria-labelledby={`${id}-tab-${tab.id}`}
      tabindex="0"
      hidden={selected !== tab.id}
    >
      {@render content[tab.id]()}
    </div>
  {/each}
</div>

<style>
  .settings-layout {
    display: grid;
    flex: 1;
    grid-template-columns: 168px minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
  }
  .settings-tabs {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 16px 12px;
    border-inline-end: 1px solid var(--line);
    background: var(--surface2);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .settings-tabs button {
    position: relative;
    flex: 0 0 auto;
    justify-content: flex-start;
    gap: 9px;
    min-height: 40px;
    padding: 8px 12px;
    border-radius: var(--control-radius);
    white-space: nowrap;
  }
  .settings-tabs button[aria-selected='true'] {
    background: var(--accent-soft);
    color: var(--strong);
    font-weight: 600;
  }
  .settings-tabs button[aria-selected='true']::before {
    content: '';
    position: absolute;
    inset-block: 8px;
    inset-inline-start: 0;
    width: 3px;
    background: var(--accent);
    pointer-events: none;
  }
  .settings-tabs button:focus-visible,
  .settings-tab-panel:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .settings-tab-panel {
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
    min-height: 0;
    padding: 22px 24px 24px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  @media (max-width: 640px) {
    .settings-layout {
      grid-template-columns: 96px minmax(0, 1fr);
    }
    .settings-tabs {
      padding: 12px 7px;
    }
    .settings-tabs button {
      gap: 7px;
      padding-inline: 8px;
    }
    .settings-tab-panel {
      padding: 12px;
    }
  }
</style>
