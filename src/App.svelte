<script module lang="ts">
  function focusInput(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
  function modalFocus(node: HTMLDivElement) {
    const previous = document.activeElement as HTMLElement | null;
    const settings = node.classList.contains('settings-modal');
    queueMicrotask(() => {
      if (node.contains(document.activeElement)) return;
      (
        node.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
        node.querySelector<HTMLElement>('input:not([type=file])') ??
        node.querySelector<HTMLElement>('button:not(:disabled)') ??
        node
      ).focus();
    });
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const all = [
        ...node.querySelectorAll<HTMLElement>(
          'button,input,select,textarea,a[href],summary,[tabindex]',
        ),
      ].filter(
        (element) =>
          element.tabIndex >= 0 &&
          !element.matches(':disabled') &&
          element.getClientRects().length > 0,
      );
      const first = all[0],
        last = all.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    node.addEventListener('keydown', handler);
    return {
      destroy() {
        node.removeEventListener('keydown', handler);
        queueMicrotask(() => {
          if (
            previous?.isConnected &&
            previous !== document.body &&
            previous.getClientRects().length &&
            !previous.closest('[inert]')
          )
            previous.focus({ preventScroll: true });
          else if (settings)
            document.querySelector<HTMLElement>('[data-settings-trigger]')?.focus();
        });
      },
    };
  }
</script>

<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { APP_NAME } from './runtime/app-identity';
  import { SoftwareUpdater } from './runtime/updater';
  import { AppExitCoordinator } from './runtime/app-exit';
  import SoftwareUpdateSection from './components/SoftwareUpdateSection.svelte';
  import SettingsTabs, { type SettingsTab } from './components/SettingsTabs.svelte';
  import Canvas, { type ZoomMode } from './components/Canvas.svelte';
  import TranslationPanel from './components/TranslationPanel.svelte';
  import TypstSettings from './components/TypstSettings.svelte';
  import {
    defaultTypstPreferences,
    readTypstPreferences,
    saveTypstPreferences,
    typesettingForeground,
    type TypstPreferences,
  } from './runtime/typst-preferences';
  import ImageSidebar from './components/ImageSidebar.svelte';
  import SearchSidebar from './components/SearchSidebar.svelte';
  import type { SearchMatch } from './runtime/search';
  import WorkspaceHeader from './components/WorkspaceHeader.svelte';
  import Icon from './components/Icon.svelte';
  import PendingPreview from './components/PendingPreview.svelte';
  import PluginCenter from './components/PluginCenter.svelte';
  import PluginPanel from './components/PluginPanel.svelte';
  import BottomPanel from './components/BottomPanel.svelte';
  import PluginCommandNotice from './components/PluginCommandNotice.svelte';
  import { commandPending } from './components/CommandFeedback.svelte';
  import { PluginManager } from './runtime/plugins';
  import { createPluginHost } from './runtime/plugin-host';
  import { AssistanceService } from './runtime/assistance';
  import {
    Workbench,
    message,
    pendingGeometriesForImage,
    type OpenDraft,
  } from './runtime/workbench';
  import { platform, type PickedFile, type WindowChromeState } from './runtime/platform';
  import { observeWindowChrome } from './runtime/window-chrome';
  import { naturalCompare, checksumKey, id } from './runtime/assets';
  import { snapshots, type Snapshot } from './runtime/snapshots';
  import { projectStatistics } from './runtime/project-statistics';
  import type { Geometry, ImageDocument, Marker } from './generated/core';
  import {
    readLayout,
    ASSISTANCE_TAB_ID,
    clampBottomHeight,
    readEditorPreferences,
    readThemePreference,
    writePreference,
    type Theme,
  } from './runtime/preferences';
  import { providePopups } from './runtime/popups';

  let { initialChrome = null }: { initialChrome?: WindowChromeState | null } = $props();
  const bootstrapChrome = untrack(() => initialChrome);
  let chrome = $state.raw<WindowChromeState | null>(bootstrapChrome);
  const workbench = new Workbench();
  const updater = new SoftwareUpdater();
  const plugins: PluginManager = new PluginManager(
    createPluginHost(
      workbench,
      (pluginId) =>
        plugins.value.plugins.find((plugin) => plugin.manifest.id === pluginId)?.manifest
          .permissions ?? [],
    ),
    {
      onBottomPanelOpen: ({ pluginId, panelId }) => {
        selectedBottomTab = `${pluginId}/${panelId}`;
        bottomOpen = true;
      },
    },
  );
  workbench.mutations.intercept = (proposal) => plugins.intercept(proposal);
  workbench.onDomainEvent = (event, data) => plugins.emit(event, data);
  workbench.hasInterceptors = () =>
    plugins.value.plugins.some((plugin) => plugin.enabled && plugin.hooksState === 'ready');
  const assistance = new AssistanceService(workbench, plugins);
  const exit = new AppExitCoordinator({ workbench, plugins, assistance, updater });
  const popups = providePopups();
  const layout = readLayout();
  const mac = bootstrapChrome
      ? bootstrapChrome.platform === 'macos'
      : /Mac|iPhone|iPad/.test(navigator.platform),
    mod = mac ? '⌘' : 'Ctrl+';
  const modalTitles = {
    new: '新建项目',
    open: '匹配项目图片',
    snapshots: '项目快照',
    settings: '设置',
    statistics: '项目统计',
  };
  let modal = $state<keyof typeof modalTitles | null>(null);
  let settingsTab = $state<SettingsTab>('appearance');
  const statusBusy = $derived(!$workbench.ready || $workbench.pending > 0);
  let statusVisible = $state(false);
  let commandFocus = $state<string | undefined>();
  const commandNoticeRun = $derived(
    $plugins.commandRuns.find((entry) => entry.id === $plugins.commandNotice?.runId),
  );
  let newName = $state('未命名项目'),
    newFiles = $state<PickedFile[]>([]),
    working = $state(false);
  let openDraft = $state<OpenDraft | null>(null),
    candidates = $state<ImageDocument[]>([]),
    assignments = $state<Record<string, string>>({});
  let openImportSession: ReturnType<Workbench['beginImportSession']> | null = null;
  const nativeCandidates = new Map<string, string>();
  let hashMatching = $state(false),
    hashMatchStatus = $state('');
  let disposed = false;
  let snapshotList = $state<Snapshot[]>([]),
    recent = $state<string[]>([]);
  let sidebar = $state<'images' | 'settings' | 'search'>(layout.sidebar),
    leftOpen = $state(layout.leftOpen),
    rightOpen = $state(layout.rightOpen),
    bottomOpen = $state(layout.bottomOpen),
    selectedBottomTab = $state(layout.selectedBottomTab),
    bottomHeight = $state(layout.bottomHeight),
    viewportHeight = $state(window.innerHeight);
  const actualBottomHeight = $derived(clampBottomHeight(bottomHeight, viewportHeight));
  let preferredTheme = $state<Theme | null>(readThemePreference());
  const systemColorScheme = window.matchMedia?.('(prefers-color-scheme: dark)');
  let systemDark = $state(systemColorScheme?.matches ?? false);
  const theme = $derived(preferredTheme ?? (systemDark ? 'dark' : 'ocean'));
  const themeOptions = [
    ['ocean', '海洋', '清爽的蓝色工作台'],
    ['fruit', '果实', '温暖的橙色调'],
    ['dark', '夜间', '适合低亮度环境'],
  ] as const;
  function chooseTheme(value: Theme) {
    preferredTheme = value;
    writePreference('theme', value);
  }
  let editorPreferences = $state(readEditorPreferences());
  let typstPreferences = $state.raw(defaultTypstPreferences);
  let typstPreferencesReady = $state(false);
  let previewForeground = $state('#172b43');
  async function applyTypstPreferences(preferences: TypstPreferences) {
    await saveTypstPreferences(preferences);
    typstPreferences = preferences;
  }
  let leftWidth = $state(layout.leftWidth),
    rightWidth = $state(layout.rightWidth),
    editorHeight = $state(layout.editorHeight);
  let canvas = $state<Canvas>(),
    translationPanel = $state<TranslationPanel>(),
    bottomPanel = $state<BottomPanel>();
  let searchSidebar = $state<SearchSidebar>(),
    searchHighlight = $state.raw<SearchMatch | null>(null);
  let beforeSearchFocus: HTMLElement | null = null;
  let view = $state({ scale: 1, mode: 'fit' as ZoomMode, outside: false });
  let jump = $state(false),
    jumpValue = $state(''),
    tipIndex = $state(0),
    hovered = $state<string | null>(null);
  let dragNew = $state<number | null>(null),
    lastMenu = '';
  let resize: { kind: 'left' | 'right' | 'editor' | 'bottom'; start: number; size: number } | null =
    null;
  const exitPreparing = $derived($exit.phase === 'preparing' || $exit.phase === 'committed');
  let dismissedUpdate = $state('');
  const pendingRelease = $derived(
    $updater.release?.id !== $updater.ready?.id ? $updater.release : undefined,
  );
  const updateNoticeKey = $derived(
    pendingRelease
      ? `available:${pendingRelease.id}`
      : $updater.ready
        ? `ready:${$updater.ready.id}`
        : '',
  );
  let locateRequest = 0;
  const externalOpenQueue: string[] = [];
  let openingExternal = false;
  const project = $derived($workbench.projects.find((p) => p.id === $workbench.activeId));
  const statistics = $derived(
    modal === 'statistics' && project ? projectStatistics(project) : null,
  );
  const image = $derived(project?.images.find((i) => i.id === $workbench.imageId));
  const pendingGeometries = $derived(
    pendingGeometriesForImage($workbench.pendingGeometries, project?.id ?? '', image?.id ?? ''),
  );
  const marker = $derived(image?.markers.find((m) => m.id === $workbench.markerId));
  const windowTitle = $derived(
    platform.desktop
      ? project
        ? `${project.name}${workbench.dirty(project) ? '[*]' : ''}`
        : APP_NAME
      : `${project ? `${workbench.dirty(project) ? '● ' : ''}${project.name} — ` : ''}${APP_NAME}`,
  );
  const page = $derived(project?.images.findIndex((i) => i.id === $workbench.imageId) ?? -1);
  const allMatched = $derived(
    !!openDraft && openDraft.document.images.every((i) => !!assignments[i.id]),
  );
  const hashMatchPages = $derived(
    openDraft?.document.images.filter(
      (image) => !assignments[image.id] && /^[a-f0-9]{32}$/.test(checksumKey(image.checksum) ?? ''),
    ) ?? [],
  );
  const tips = [
    `使用 ${platform.desktop ? mod : mod + (mac ? '⌥' : 'Alt+')}N 快速创建新项目`,
    `使用 ${mod}O 快速打开项目`,
    `使用 ${mod}← / ${mod}→ 切换图片`,
    `使用 ${mod}Z / ${mod}Shift+Z 撤销重做编辑操作`,
    '选中标记时，使用 Tab / Shift+Tab 切换下一个 / 上一个标记',
    `使用 ${mod}S 及时保存`,
    `按住 ${mac ? '⌘' : 'Ctrl'} 滑动滚轮可以缩放图片`,
    `按住 ${mac ? '⌘' : 'Ctrl'} 可以拖拽图片`,
    '按住 Shift 滑动滚轮可以横向滚动',
    '点击状态栏上的缩放百分比可以选择缩放模式',
    '点击状态栏页码，输入数字跳转到指定页面',
    '图片完全移出可视区域时，点击“图片归位”恢复位置',
    '点击顶部项目名称，可以切换已打开的项目',
    '触摸屏和触控板支持双指缩放',
    '触摸屏支持双指平移图片',
    '长按右侧翻译项一秒后，可以拖动调整编号',
    '意外退出忘记保存？从“更多 → 快照”恢复标注',
    '交流与反馈 QQ 群：1060743685',
  ];
  const languages = [
    ['japanese', '日语'],
    ['english', '英语'],
    ['simplifiedChinese', '简体中文'],
    ['traditionalChinese', '繁体中文'],
  ];
  const run = (operation: () => Promise<unknown>) => {
    void operation().catch((error) => workbench.notice(message(error)));
  };
  async function openSearch() {
    if (!(document.activeElement as HTMLElement | null)?.closest('[data-search-panel]'))
      beforeSearchFocus = document.activeElement as HTMLElement | null;
    popups.close('action');
    sidebar = 'search';
    leftOpen = true;
    await tick();
    searchSidebar?.focus();
  }
  async function revealSearchMatch(match: SearchMatch, isCurrent: () => boolean) {
    const request = ++locateRequest;
    if (!(await workbench.revealSearchMatch(match, () => request === locateRequest && isCurrent())))
      return;
    if (request !== locateRequest || $workbench.activeId !== match.projectId) return;
    if (match.field === 'translation') rightOpen = true;
    else {
      bottomOpen = true;
      selectedBottomTab = ASSISTANCE_TAB_ID;
    }
    await tick();
    if (
      request !== locateRequest ||
      $workbench.activeId !== match.projectId ||
      $workbench.imageId !== match.imageId ||
      $workbench.markerId !== match.markerId
    )
      return;
    const target = image?.markers.find((item) => item.id === match.markerId);
    if (target) canvas?.locate(target);
  }
  function interruptAutoLocate<T>(operation: () => Promise<T>): Promise<T> {
    locateRequest++;
    return operation();
  }
  async function selectAndLocate(operation: () => Promise<unknown>) {
    const request = ++locateRequest;
    const before = {
      projectId: $workbench.activeId,
      imageId: $workbench.imageId,
      markerId: $workbench.markerId,
    };
    await operation();
    const selected = {
      projectId: $workbench.activeId,
      imageId: $workbench.imageId,
      markerId: $workbench.markerId,
    };
    await tick();
    if (
      request !== locateRequest ||
      !editorPreferences.autoLocateMarker ||
      modal ||
      selected.projectId !== before.projectId ||
      selected.projectId !== $workbench.activeId ||
      selected.imageId !== $workbench.imageId ||
      selected.markerId !== $workbench.markerId ||
      (selected.imageId === before.imageId && selected.markerId === before.markerId)
    )
      return;
    const target = image?.markers.find((item) => item.id === selected.markerId);
    if (target) canvas?.locate(target);
  }
  async function busy(operation: () => Promise<void>) {
    if (working || disposed) return;
    working = true;
    try {
      await operation();
    } catch (error) {
      if (!disposed) workbench.notice(message(error));
    } finally {
      working = false;
    }
  }
  async function newProject() {
    locateRequest++;
    popups.close('action');
    await workbench.barrier();
    newName = '未命名项目';
    newFiles = [];
    modal = 'new';
  }
  function picked(files: FileList | null): PickedFile[] {
    return Array.from(files ?? [], (file) => ({ name: file.name, file }));
  }
  function appendNew(files: PickedFile[]) {
    newFiles = [...newFiles, ...files];
  }
  async function createProject() {
    if (!newName.trim() || !newFiles.length) return;
    await busy(async () => {
      const session = workbench.beginImportSession();
      try {
        await workbench.create(newName, await session.import(newFiles));
        modal = null;
        newFiles = [];
      } finally {
        session.release();
      }
    });
  }
  async function importAndAddImages(files: PickedFile[]) {
    const session = workbench.beginImportSession();
    try {
      await workbench.addImages(await session.import(files));
    } finally {
      session.release();
    }
  }
  async function addImages() {
    const files = await platform.pickImages();
    if (files.length) await busy(() => importAndAddImages(files));
  }
  function releaseOpenImport() {
    openImportSession?.release();
    openImportSession = null;
    nativeCandidates.clear();
    hashMatching = false;
    hashMatchStatus = '';
  }
  async function chooseOpen() {
    if (working) return;
    popups.close('action');
    const file = await platform.pickProject();
    if (file) await openFile(file);
  }
  async function openFile(file: PickedFile) {
    locateRequest++;
    popups.close('action');
    await busy(async () => {
      const draft = await workbench.parseProject(file);
      if (disposed) return;
      releaseOpenImport();
      const session = (openImportSession = workbench.beginImportSession());
      openDraft = draft;
      candidates = [];
      assignments = {};
      modal = 'open';
      if (platform.desktop && draft.path)
        await matchProjectImages(draft.path, draft.document.images, 'exact');
      if (
        session === openImportSession &&
        !draft.warnings.length &&
        !draft.forceSaveAs &&
        (!draft.document.images.length ||
          (draft.path && draft.document.images.every((image) => assignments[image.id])))
      )
        await completeOpen();
    });
  }
  async function matchProjectImages(
    projectPath: string,
    pages: ImageDocument[],
    mode: 'exact' | 'hash',
  ) {
    const session = openImportSession;
    if (!session || !pages.length) return;
    const matches = await platform.matchProjectImages(projectPath, pages, mode);
    if (session !== openImportSession) return;

    const keyed = matches.map((file) => ({
      key: JSON.stringify([file.path, checksumKey(file.probe.checksum)]),
      file,
    }));
    const fresh = new Map(
      keyed.filter(({ key }) => !nativeCandidates.has(key)).map(({ key, file }) => [key, file]),
    );
    if (fresh.size) {
      const images = await session.import([...fresh.values()]);
      if (session !== openImportSession) return;
      [...fresh.keys()].forEach((key, index) => nativeCandidates.set(key, images[index].assetId));
      candidates = [...candidates, ...images];
    }

    const options = new Map<string, Set<string>>();
    for (const { key, file } of keyed) {
      const assetId = nativeCandidates.get(key)!;
      for (const pageId of file.pageIds) {
        const assets = options.get(pageId) ?? new Set<string>();
        assets.add(assetId);
        options.set(pageId, assets);
      }
    }
    const next = { ...assignments };
    let matched = 0;
    let ambiguous = false;
    for (const page of pages) {
      if (next[page.id]) continue;
      const assets = options.get(page.id);
      if (assets?.size === 1) {
        next[page.id] = [...assets][0];
        matched++;
      } else if (assets && assets.size > 1) {
        ambiguous = true;
      }
    }
    assignments = next;
    return { matched, ambiguous };
  }
  async function matchMissingImages() {
    const path = openDraft?.path;
    const session = openImportSession;
    if (!platform.desktop || !path || !session || !hashMatchPages.length) return;
    await busy(async () => {
      hashMatching = true;
      hashMatchStatus = '';
      try {
        const result = await matchProjectImages(path, hashMatchPages, 'hash');
        if (!result || session !== openImportSession) return;
        hashMatchStatus = result.matched
          ? `已按哈希匹配 ${result.matched} 页`
          : '未找到可自动匹配的图片';
        if (result.ambiguous) hashMatchStatus += '。有多张哈希相同的图片，请手动选择。';
      } catch (error) {
        if (session === openImportSession) hashMatchStatus = `哈希匹配失败：${message(error)}`;
      } finally {
        if (session === openImportSession) hashMatching = false;
      }
    });
  }
  async function addCandidates(files: PickedFile[]) {
    const session = openImportSession;
    if (!files.length || !session) return;
    const images = await session.import(files);
    if (session !== openImportSession) return;
    candidates = [...candidates, ...images];
    const next = { ...assignments };
    for (const required of openDraft?.document.images ?? []) {
      if (next[required.id]) continue;
      const checksum = required.checksum
        ? candidates.filter((i) => checksumKey(i.checksum) === checksumKey(required.checksum))
        : [];
      const named = candidates.filter((i) => i.filename === required.filename);
      const matches = required.checksum ? checksum : named;
      if (matches.length === 1) next[required.id] = matches[0].assetId;
    }
    assignments = next;
  }
  async function completeOpen() {
    if (!openDraft || !openDraft.document.images.every((i) => assignments[i.id])) return;
    const session = openImportSession;
    const draft = openDraft;
    const document = {
      ...draft.document,
      images: draft.document.images.map((required) => {
        const match = candidates.find((i) => i.assetId === assignments[required.id])!;
        return {
          ...required,
          assetId: match.assetId,
          width: match.width,
          height: match.height,
          checksum: match.checksum,
        };
      }),
    };
    await workbench.finishOpen({ ...draft, document });
    if (session !== openImportSession) return;
    releaseOpenImport();
    modal = null;
    openDraft = null;
    recent = await platform.recentFiles();
  }
  async function drainExternalOpen() {
    if (openingExternal || modal || working || exitPreparing || !$workbench.ready) return;
    openingExternal = true;
    try {
      while (externalOpenQueue.length && !modal && !working && !exitPreparing) {
        const path = externalOpenQueue.shift()!;
        await openFile({ name: path.split(/[/\\]/).pop()!, path });
      }
    } finally {
      openingExternal = false;
    }
  }
  async function action(name: string) {
    if (exitPreparing && name !== 'app.quit') return;
    if (name !== 'app.previousMarker' && name !== 'app.nextMarker') locateRequest++;
    popups.close('action');
    if (modal && name !== 'app.quit') return;
    if (name.startsWith('app.openRecent:')) {
      const path = decodeURIComponent(name.slice('app.openRecent:'.length));
      return openFile({ name: path.split(/[/\\]/).pop()!, path });
    }
    if (name === 'app.new') return newProject();
    if (name === 'app.open') return chooseOpen();
    if (name === 'app.quit') return closeWindow();
    if (name === 'app.checkUpdates') return openUpdates(true);
    if (modal && name !== 'app.snapshots') return;
    switch (name) {
      case 'app.find':
        await openSearch();
        break;
      case 'app.save':
        await workbench.save();
        recent = await platform.recentFiles();
        break;
      case 'app.saveAs':
        await workbench.save(true);
        recent = await platform.recentFiles();
        break;
      case 'app.exportLabelplus':
        await workbench.save(true, 'labelplus');
        break;
      case 'app.exportBundle':
        await workbench.exportBundle();
        break;
      case 'app.closeCurrent':
        await workbench.close();
        break;
      case 'app.undo':
        if (project) await workbench.history('undo');
        break;
      case 'app.redo':
        if (project) await workbench.history('redo');
        break;
      case 'app.previousImage':
        await workbench.navigateImage(-1);
        break;
      case 'app.nextImage':
        await workbench.navigateImage(1);
        break;
      case 'app.previousMarker':
        await selectAndLocate(() => workbench.navigateMarker(-1));
        break;
      case 'app.nextMarker':
        await selectAndLocate(() => workbench.navigateMarker(1));
        break;
      case 'view.fit':
        canvas?.setMode('fit');
        break;
      case 'view.width':
        canvas?.setMode('width');
        break;
      case 'view.height':
        canvas?.setMode('height');
        break;
      case 'view.toggleLeft':
        leftOpen = !leftOpen;
        break;
      case 'view.toggleRight':
        await workbench.barrier();
        rightOpen = !rightOpen;
        break;
      case 'view.toggleBottom':
        bottomOpen = !bottomOpen;
        break;
      case 'app.settings':
        await openSettings();
        break;
      case 'app.statistics':
        if (project) {
          await workbench.barrier();
          if (project && !modal && !$plugins.activePanel) modal = 'statistics';
        }
        break;
      case 'app.snapshots':
        await workbench.barrier();
        snapshotList = await snapshots.list();
        modal = 'snapshots';
        break;
    }
  }
  async function restoreSnapshot(item: Snapshot) {
    if (!item.document)
      return openFile({
        name: `${item.projectName}.bf`,
        file: new File([new Uint8Array(item.bytes)], `${item.projectName}.bf`),
      });
    await workbench.barrier();
    releaseOpenImport();
    openImportSession = workbench.beginImportSession();
    openDraft = {
      document: { ...JSON.parse(JSON.stringify(item.document)), id: id() },
      warnings: item.exportError ? [`此快照保留了原始项目，BF 导出失败：${item.exportError}`] : [],
      forceSaveAs: true,
      format: 'bf',
      restored: true,
    };
    candidates = [];
    assignments = {};
    modal = 'open';
    if (!openDraft.document.images.length) await completeOpen();
  }
  function selectSettingsTab(tab: SettingsTab) {
    settingsTab = tab;
    if (tab !== 'plugins') commandFocus = undefined;
  }
  async function openSettings(tab: SettingsTab = 'appearance', pluginId?: string) {
    if (modal || $plugins.activePanel || exitPreparing) return false;
    await workbench.barrier();
    if (modal || $plugins.activePanel || exitPreparing) return false;
    selectSettingsTab(tab);
    commandFocus = pluginId;
    modal = 'settings';
    return true;
  }
  async function openUpdates(check = false) {
    if (!platform.desktop) return;
    if ((await openSettings('updates')) && check) void updater.check();
  }
  async function closeWindow() {
    if (!platform.desktop) return;
    await exit.request('quit');
  }
  async function markerAction(markerId: string, name: 'delete' | 'convert') {
    popups.close('action');
    const projectId = project?.id,
      imageId = image?.id;
    if (!projectId || !imageId) return;
    await workbench.barrier();
    const target = workbench.value.projects
      .find((item) => item.id === projectId)
      ?.images.find((item) => item.id === imageId)
      ?.markers.find((item) => item.id === markerId);
    if (!target) return;
    if (name === 'delete')
      await workbench.documentCommand(
        { type: 'removeMarker', imageId, markerId },
        '删除标记',
        projectId,
      );
    else {
      const g = target.geometry;
      const geometry: Geometry =
        g.type === 'rectangle'
          ? { type: 'point', x: g.x + g.width / 2, y: g.y }
          : {
              type: 'rectangle',
              x: Math.max(0, Math.min(0.9, g.x - 0.05)),
              y: Math.max(0, Math.min(0.9, g.y)),
              width: 0.1,
              height: 0.1,
            };
      await workbench.documentCommand(
        { type: 'updateMarker', imageId, markerId, geometry },
        '转换标记',
        projectId,
      );
    }
  }
  async function removeImage(imageId: string) {
    if (!project) return;
    if (window.confirm('删除这张图片及其标记？此操作可以撤销。'))
      await workbench.documentCommand({ type: 'removeImage', imageId }, '删除图片');
  }
  async function sortImages() {
    if (project)
      await workbench.documentCommand(
        {
          type: 'reorderImages',
          imageIds: [...project.images]
            .sort((a, b) => naturalCompare(a.filename, b.filename))
            .map((i) => i.id),
        },
        '按文件名排序',
      );
  }
  function startResize(event: PointerEvent, kind: 'left' | 'right' | 'editor' | 'bottom') {
    event.preventDefault();
    resize = {
      kind,
      start: kind === 'editor' || kind === 'bottom' ? event.clientY : event.clientX,
      size:
        kind === 'left'
          ? leftWidth
          : kind === 'right'
            ? rightWidth
            : kind === 'bottom'
              ? actualBottomHeight
              : editorHeight,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  function resizeMove(event: PointerEvent) {
    if (!resize) return;
    const delta =
      (resize.kind === 'editor' || resize.kind === 'bottom' ? event.clientY : event.clientX) -
      resize.start;
    if (resize.kind === 'left') leftWidth = Math.max(180, Math.min(420, resize.size + delta));
    else if (resize.kind === 'right')
      rightWidth = Math.max(270, Math.min(620, resize.size - delta));
    else if (resize.kind === 'bottom')
      bottomHeight = clampBottomHeight(resize.size - delta, viewportHeight);
    else editorHeight = Math.max(170, Math.min(window.innerHeight * 0.65, resize.size - delta));
  }
  function keydown(event: KeyboardEvent) {
    if (exitPreparing) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      if ($plugins.activePanel) {
        plugins.closePanel();
        return;
      }
      if (modal && !working) modal = null;
      else if (
        leftOpen &&
        sidebar === 'search' &&
        (event.target as HTMLElement)?.closest('[data-search-panel]')
      ) {
        event.preventDefault();
        leftOpen = false;
        if (beforeSearchFocus?.isConnected) beforeSearchFocus.focus();
        else document.querySelector<HTMLElement>('.canvas-viewport')?.focus();
      }
      return;
    }
    if (modal || $plugins.activePanel) return;
    const normal = (event.target as HTMLElement)?.closest('input,textarea,select');
    const modifier = mac ? event.metaKey : event.ctrlKey;
    if (modifier && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      run(openSearch);
      return;
    }
    if (normal) {
      if (
        normal.hasAttribute('data-assistance-editor') &&
        modifier &&
        event.key.toLowerCase() === 's'
      ) {
        event.preventDefault();
        run(() => action(event.shiftKey ? 'app.saveAs' : 'app.save'));
      }
      return;
    }
    let command: string | undefined;
    if (modifier) {
      switch (event.key.toLowerCase()) {
        case 'n':
          if (platform.desktop ? !event.altKey : event.altKey) command = 'app.new';
          break;
        case 'o':
          command = 'app.open';
          break;
        case 's':
          command = event.shiftKey ? 'app.saveAs' : 'app.save';
          break;
        case 'z':
          command = event.shiftKey ? 'app.redo' : 'app.undo';
          break;
        case 'y':
          command = 'app.redo';
          break;
        case 'arrowleft':
          event.preventDefault();
          run(() => interruptAutoLocate(() => workbench.navigateImage(-1)));
          return;
        case 'arrowright':
          event.preventDefault();
          run(() => interruptAutoLocate(() => workbench.navigateImage(1)));
          return;
      }
    }
    if (command) {
      event.preventDefault();
      run(() => action(command!));
    } else if (
      event.key === 'Tab' &&
      marker &&
      !(event.target as HTMLElement)?.closest('[data-bottom-panel],[data-search-panel]')
    ) {
      event.preventDefault();
      run(() => selectAndLocate(() => workbench.navigateMarker(event.shiftKey ? -1 : 1)));
    }
  }
  function jumpPage() {
    const value = Number(jumpValue);
    if (project && Number.isInteger(value) && value >= 1 && value <= project.images.length)
      run(() => interruptAutoLocate(() => workbench.selectImage(project.images[value - 1].id)));
    jump = false;
  }
  async function dropFiles(event: DragEvent) {
    event.preventDefault();
    if (working) return;
    const files = picked(event.dataTransfer?.files ?? null);
    if (!files.length) return;
    if (modal === 'new') {
      appendNew(files);
      return;
    }
    if (modal === 'open') {
      await busy(() => addCandidates(files));
      return;
    }
    const doc = files.find((f) => /\.(bf|txt|lp)$/i.test(f.name));
    if (doc) {
      await openFile(doc);
      return;
    }
    if (project) await busy(() => importAndAddImages(files));
    else {
      await newProject();
      newFiles = files;
    }
  }
  $effect(() => {
    document.documentElement.dataset.theme = theme;
    previewForeground = typesettingForeground(
      getComputedStyle(document.documentElement).getPropertyValue('--strong'),
    );
  });
  $effect(() => {
    writePreference('editor', JSON.stringify(editorPreferences));
  });
  $effect(() => {
    writePreference(
      'layout',
      JSON.stringify({
        sidebar,
        leftOpen,
        rightOpen,
        bottomOpen,
        bottomHeight: actualBottomHeight,
        selectedBottomTab,
        leftWidth,
        rightWidth,
        editorHeight,
      }),
    );
  });
  $effect(() => {
    const title = windowTitle;
    document.title = title;
    if (platform.desktop)
      void platform.setWindowTitle(title).catch((error) => workbench.notice(message(error)));
  });
  $effect(() => {
    if (!platform.desktop) return;
    const menu = {
        enabled: !modal && !exitPreparing,
        hasProject: !!project && !modal && !exitPreparing,
        canUndo: !!project?.canUndo && !modal && !exitPreparing,
        canRedo: !!project?.canRedo && !modal && !exitPreparing,
        undoLabel: project?.undoLabel,
        redoLabel: project?.redoLabel,
        recentFiles: recent,
        leftOpen,
        rightOpen,
        bottomOpen,
      },
      key = JSON.stringify(menu);
    if (key !== lastMenu) {
      lastMenu = key;
      void platform.syncMenu(menu).catch((error) => workbench.notice(message(error)));
    }
  });
  $effect(() => {
    if (!statusBusy) {
      statusVisible = false;
      return;
    }
    const timer = setTimeout(() => (statusVisible = true), 100);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    workbench.editorBarrier = async (allowTransition) => {
      await translationPanel?.barrier(allowTransition);
      await bottomPanel?.barrier();
    };
    workbench.editorTransition = (operation, inputProposal) =>
      translationPanel ? translationPanel.exclusive(operation, inputProposal) : operation();
    workbench.editorBookmark = () => translationPanel?.selectionBookmark();
  });
  $effect(() => {
    if (
      $plugins.ready &&
      selectedBottomTab !== ASSISTANCE_TAB_ID &&
      !$plugins.panels.some(
        (panel) => panel.info.location === 'bottom' && panel.id === selectedBottomTab,
      )
    )
      selectedBottomTab = ASSISTANCE_TAB_ID;
  });
  $effect(() => {
    popups.setScope($workbench.activeId, $workbench.imageId);
    if (modal) popups.close('modal');
    const active = $popups;
    if (active?.marker && !image?.markers.some((item) => item.id === active.marker!.id))
      popups.close('target-removed', active.token);
  });
  $effect(() => {
    const selected = $workbench.imageId;
    if (selected)
      void tick().then(() =>
        document.querySelector('.image-row.current')?.scrollIntoView({ block: 'nearest' }),
      );
  });
  $effect(() => {
    if (!modal && !working && !exitPreparing && $workbench.ready) run(drainExternalOpen);
  });
  $effect(() => {
    if (!modal && !working) {
      releaseOpenImport();
      workbench.releaseStagedAssets();
      candidates = [];
      openDraft = null;
    }
  });
  onMount(() => {
    tipIndex = Math.floor(Math.random() * tips.length);
    void workbench.initialize();
    void plugins.initialize().catch((error) => workbench.notice(message(error)));
    void updater.initialize();
    void readTypstPreferences()
      .then((preferences) => {
        if (!disposed) typstPreferences = preferences;
      })
      .catch((error) => {
        if (!disposed) workbench.notice(message(error));
      })
      .finally(() => {
        if (!disposed) typstPreferencesReady = true;
      });
    const cleanups: (() => void)[] = [popups.mount()];
    if (systemColorScheme) {
      const updateSystemColorScheme = () => {
        systemDark = systemColorScheme.matches;
      };
      systemColorScheme.addEventListener('change', updateSystemColorScheme);
      updateSystemColorScheme();
      cleanups.push(() => systemColorScheme.removeEventListener('change', updateSystemColorScheme));
    }
    if (platform.desktop)
      cleanups.push(
        observeWindowChrome(
          platform,
          chrome,
          (state) => (chrome = state),
          (error) => workbench.notice(message(error)),
        ),
      );
    void Promise.all([
      platform.listenActions((name) => run(() => action(name))),
      platform.listenOpen((paths) => {
        externalOpenQueue.push(...paths);
        run(drainExternalOpen);
      }),
      platform.listenClose(closeWindow),
    ]).then((unlisteners) => {
      if (disposed) unlisteners.forEach((stop) => stop());
      else cleanups.push(...unlisteners);
    });
    void platform.recentFiles().then((files) => (recent = files));
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if ($exit.phase === 'committed') return;
      if (
        $workbench.pending ||
        $workbench.geometryPending ||
        $workbench.projects.some((p) => workbench.dirty(p))
      ) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    // A later pointer/view interaction must not be recentered by an older navigation.
    const interruptLocate = () => {
      locateRequest++;
    };
    window.addEventListener('pointerdown', interruptLocate, true);
    window.addEventListener('wheel', interruptLocate, { capture: true, passive: true });
    window.addEventListener('blur', interruptLocate);
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pointerdown', interruptLocate, true);
      window.removeEventListener('wheel', interruptLocate, true);
      window.removeEventListener('blur', interruptLocate);
      assistance.dispose();
      updater.dispose();
      void plugins.dispose();
      releaseOpenImport();
      workbench.dispose();
    };
  });
  let pluginContextKey = '';
  $effect(() => {
    const context = {
      theme,
      locale: 'zh-CN',
      projectId: $workbench.activeId,
      imageId: $workbench.imageId,
      markerId: $workbench.markerId,
    };
    const key = JSON.stringify(context);
    if (key !== pluginContextKey) {
      pluginContextKey = key;
      plugins.emit('context.changed', context);
    }
  });
</script>

<svelte:window
  bind:innerHeight={viewportHeight}
  onkeydown={keydown}
  onpointermove={(event) => {
    resizeMove(event);
  }}
  onpointerup={(event) => {
    resize = null;
  }}
  onpointercancel={() => {
    resize = null;
  }}
  ondragover={(event) => event.preventDefault()}
  ondrop={(event) => {
    if (!exitPreparing) run(() => dropFiles(event));
  }}
/>

<div
  class="app-shell"
  data-ready={$workbench.ready}
  inert={!!modal || !!$plugins.activePanel || exitPreparing}
  role="application"
  aria-label="Bubblefish 工作区"
>
  <WorkspaceHeader
    {workbench}
    {chrome}
    {recent}
    {leftOpen}
    {rightOpen}
    {bottomOpen}
    pluginCommands={$plugins.commands.map((entry) => ({
      id: entry.id,
      title: entry.info.title,
      disabled: commandPending($plugins.commandRuns.find((run) => run.pluginId === entry.pluginId)),
    }))}
    onplugincommand={(commandId) => {
      void plugins.runUserCommand(commandId, null, 'menu').catch(() => {});
    }}
    onminimize={() => run(() => platform.minimizeWindow())}
    onmaximize={() => run(() => platform.toggleMaximizeWindow())}
    onquit={() => run(closeWindow)}
    onaction={(name) => run(() => action(name))}
    onnew={() => run(newProject)}
    onopen={() => run(chooseOpen)}
    onproject={(projectId) =>
      run(() => interruptAutoLocate(() => workbench.switchProject(projectId)))}
    onclose={(projectId) => run(() => interruptAutoLocate(() => workbench.close(projectId)))}
    onlefttoggle={() => (leftOpen = !leftOpen)}
    onrighttoggle={() =>
      run(async () => {
        await workbench.barrier();
        rightOpen = !rightOpen;
      })}
    onbottomtoggle={() => run(() => action('view.toggleBottom'))}
    onzoom={(mode) => canvas?.setMode(mode)}
    onsettings={() => run(() => action('app.settings'))}
  />

  <div class="work-area">
    <aside class="activity-bar" aria-label="功能栏">
      <button
        class:active={leftOpen && sidebar === 'images'}
        title="图片"
        aria-label="图片面板"
        onclick={() => {
          if (sidebar === 'images') leftOpen = !leftOpen;
          else {
            sidebar = 'images';
            leftOpen = true;
          }
        }}><Icon name="images" size={22} /></button
      >
      <button
        class:active={leftOpen && sidebar === 'search'}
        title={`查找替换 (${mod}F)`}
        aria-label="查找替换面板"
        onclick={() => {
          if (sidebar === 'search' && leftOpen) leftOpen = false;
          else run(openSearch);
        }}><Icon name="search" size={22} /></button
      >
      <button
        class:active={leftOpen && sidebar === 'settings'}
        title="项目配置"
        aria-label="项目配置"
        onclick={() => {
          if (sidebar === 'settings') leftOpen = !leftOpen;
          else {
            sidebar = 'settings';
            leftOpen = true;
          }
        }}><Icon name="settings" size={22} /></button
      >
      <div class="activity-spacer"></div>
      <button title="快照" aria-label="快照" onclick={() => run(() => action('app.snapshots'))}
        ><Icon name="history" size={21} /></button
      >
      <button
        title="设置"
        aria-label="设置"
        aria-haspopup="dialog"
        data-settings-trigger
        onclick={() => run(() => action('app.settings'))}><Icon name="sun" size={21} /></button
      >
    </aside>
    <SearchSidebar
      bind:this={searchSidebar}
      {project}
      {workbench}
      open={leftOpen && sidebar === 'search'}
      width={leftWidth}
      onselect={revealSearchMatch}
      onhighlight={(match) => (searchHighlight = match)}
    />
    {#if leftOpen}
      {#if sidebar !== 'search'}
        <ImageSidebar
          {project}
          assets={workbench.assets}
          selectedImageId={$workbench.imageId}
          mode={sidebar}
          width={leftWidth}
          onselect={(imageId) =>
            run(() => interruptAutoLocate(() => workbench.selectImage(imageId)))}
          onadd={() => run(addImages)}
          onremove={(imageId) => run(() => removeImage(imageId))}
          onreorder={(projectId, imageIds) =>
            workbench.documentCommand({ type: 'reorderImages', imageIds }, '重排图片', projectId)}
          onerror={(error) => workbench.notice(message(error))}
          onsort={() => run(sortImages)}
          onprojectchange={(patch, label) =>
            run(() => workbench.documentCommand({ type: 'updateProject', ...patch }, label))}
        />
      {/if}

      <div
        class="splitter vertical"
        role="separator"
        aria-label="调整左侧面板"
        aria-orientation="vertical"
        tabindex="-1"
        onpointerdown={(event) => startResize(event, 'left')}
      ></div>
    {/if}
    <main class="main-panel">
      <div class="canvas-area">
        {#if image}
          <Canvas
            bind:this={canvas}
            projectId={project?.id ?? ''}
            {image}
            {pendingGeometries}
            assets={workbench.assets}
            selectedId={$workbench.markerId}
            markerViewMode={editorPreferences.markerViewMode}
            markerPreviewBackground={editorPreferences.markerPreviewBackground}
            markerPreviewAutoBackground={editorPreferences.markerPreviewAutoBackground}
            hoverPreview={editorPreferences.hoverPreview && !modal}
            {typstPreferences}
            language={project?.targetLanguage}
            foreground={previewForeground}
            hoveredId={hovered}
            onhover={(value) => (hovered = value)}
            onselect={(markerId) =>
              run(() => interruptAutoLocate(() => workbench.selectMarker(markerId)))}
            onadd={(geometry, markerId) => workbench.addMarker(geometry, markerId)}
            onchange={(markerId, geometry) =>
              workbench.commitGeometry(project!.id, image!.id, markerId, geometry)}
            onerror={(error) => workbench.notice(message(error))}
            onmenu={(markerId, name) => run(() => markerAction(markerId, name))}
            onview={(value) => (view = value)}
          />
        {:else}
          <div class="welcome">
            <div class="welcome-glow"></div>
            <img
              class="welcome-logo"
              src={`${import.meta.env.BASE_URL}icon-192.png`}
              alt="Bubblefish logo"
            /><span class="eyebrow">{APP_NAME.toUpperCase()}</span>
            {#if project}
              <h1>准备好下一页故事</h1>
              <p>添加图片，继续你的漫画翻译项目</p>
            {/if}
            <div class="welcome-buttons">
              <button
                class="primary-button"
                disabled={!$workbench.ready}
                onclick={() => run(project ? addImages : newProject)}
                ><Icon name="plus" />{project ? '添加图片' : '新建项目'}</button
              ><button
                class="secondary-button"
                disabled={!$workbench.ready}
                onclick={() => run(chooseOpen)}><Icon name="folder" />打开项目</button
              >
            </div>
            <button class="welcome-tip" onclick={() => (tipIndex = (tipIndex + 1) % tips.length)}
              ><span>✧</span>{tips[tipIndex]}<span class="tip-next">↻</span></button
            >
          </div>
        {/if}
      </div>
      <BottomPanel
        bind:this={bottomPanel}
        {workbench}
        {plugins}
        {assistance}
        {searchHighlight}
        open={bottomOpen}
        height={actualBottomHeight}
        selectedTab={selectedBottomTab}
        {viewportHeight}
        onselect={(id) => (selectedBottomTab = id)}
        onresize={(event) => startResize(event, 'bottom')}
        onheight={(height) => (bottomHeight = clampBottomHeight(height, viewportHeight))}
      />
    </main>
    {#if rightOpen}
      <div
        class="splitter vertical"
        role="separator"
        aria-label="调整翻译面板"
        aria-orientation="vertical"
        tabindex="-1"
        onpointerdown={(event) => startResize(event, 'right')}
      ></div>
      <TranslationPanel
        bind:this={translationPanel}
        {workbench}
        inspectTranslation={(snippet) => workbench.inspectTranslation(snippet)}
        {searchHighlight}
        intercepting={$plugins.plugins.some(
          (plugin) => plugin.enabled && plugin.hooksState === 'ready',
        )}
        width={rightWidth}
        {editorHeight}
        markerViewMode={editorPreferences.markerViewMode}
        bind:hovered
        onselect={(markerId) => selectAndLocate(() => workbench.selectMarker(markerId))}
        onlocate={(item) => canvas?.locate(item, true)}
        onmarkeraction={markerAction}
        onaction={action}
        onresize={(event) => startResize(event, 'editor')}
      />
    {/if}
  </div>
  <footer class="statusbar">
    <span class="status-left">
      {#if project}
        <button
          class="statistics-button"
          aria-label="查看项目统计"
          title="项目统计"
          aria-haspopup="dialog"
          onclick={() => run(() => action('app.statistics'))}
          >{project.images.reduce((n, i) => n + i.markers.length, 0)} 个标记</button
        >
      {/if}
      {#if statusBusy && statusVisible}
        {#if project}<span class="status-separator">/</span>{/if}
        <span class="status-indicator" aria-hidden="true"></span>
        <span>{$workbench.ready ? '正在记录…' : '正在启动核心…'}</span>
      {/if}
    </span>
    <div class="status-right">
      {#if image}<span>{image.width} × {image.height}</span>
        <label class="marker-view-mode">
          <span>标记查看模式</span>
          <select title="标记查看模式" bind:value={editorPreferences.markerViewMode}>
            <option value="classic">经典</option>
            <option value="preview">预览</option>
            <option value="hidden">隐藏</option>
          </select>
        </label>
        <details
          class="zoom-menu"
          open={$popups?.id === 'zoom'}
          use:popups.boundary={{ id: 'zoom' }}
        >
          <summary
            data-popup-trigger
            onclick={(event) => {
              event.preventDefault();
              popups.toggle({ id: 'zoom', trigger: event.currentTarget });
            }}>{Math.round(view.scale * 100)}% <Icon name="down" size={11} /></summary
          >
          <div class="zoom-popover">
            <input
              aria-label="缩放比例"
              type="range"
              min="1"
              max="500"
              value={view.scale * 100}
              oninput={(event) => canvas?.zoomTo(Number(event.currentTarget.value) / 100)}
            />{#each [['fit', '适合屏幕'], ['width', '适合宽度'], ['height', '适合高度']] as [value, label]}<button
                class:chosen={view.mode === value}
                onclick={() => {
                  popups.close('action');
                  canvas?.setMode(value as ZoomMode);
                }}>{label}</button
              >{/each}
          </div>
        </details>{/if}
      <button
        class="page-arrow"
        aria-label="上一张图片"
        disabled={!project || page <= 0}
        onclick={() => run(() => workbench.navigateImage(-1))}>‹</button
      >
      {#if jump}<input
          class="page-jump"
          aria-label="跳转页码"
          bind:value={jumpValue}
          onkeydown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') jumpPage();
            if (event.key === 'Escape') jump = false;
          }}
          onblur={() => (jump = false)}
          use:focusInput
        />{:else}<button
          class="page-number"
          disabled={!project?.images.length}
          title="点击输入页码"
          onclick={() => {
            jumpValue = String(page + 1);
            jump = true;
          }}>{page + 1} / {project?.images.length ?? 0}</button
        >{/if}
      <button
        class="page-arrow"
        aria-label="下一张图片"
        disabled={!project || page >= project.images.length - 1}
        onclick={() => run(() => workbench.navigateImage(1))}>›</button
      >
    </div>
  </footer>
  {#if $workbench.notice}<div class="toast" role="status">
      <span>{$workbench.notice}</span><button
        aria-label="关闭提示"
        onclick={() => workbench.notice('')}><Icon name="close" size={16} /></button
      >
    </div>{/if}
  {#if $workbench.queueError}<div class="queue-error" role="alert">
      <strong>编辑尚未确认，草稿已保留</strong><span>{$workbench.queueError}</span><button
        onclick={() => workbench.retry()}>重试提交</button
      >
    </div>{/if}
  {#if $workbench.progress}<div class="progress-overlay">
      <div>
        <span>正在读取图片 {$workbench.progress.done} / {$workbench.progress.total}</span><progress
          value={$workbench.progress.done}
          max={$workbench.progress.total}
        ></progress>
      </div>
    </div>{/if}
</div>

{#if commandNoticeRun && !modal && !$plugins.activePanel}
  <PluginCommandNotice
    run={commandNoticeRun}
    pluginName={$plugins.plugins.find((plugin) => plugin.manifest.id === commandNoticeRun.pluginId)
      ?.manifest.name ?? commandNoticeRun.pluginId}
    onview={() => {
      const pluginId = commandNoticeRun?.pluginId;
      if (!pluginId) return;
      run(async () => {
        if (await openSettings('plugins', pluginId)) plugins.dismissCommandNotice();
      });
    }}
    ondismiss={() => plugins.dismissCommandNotice()}
  />
{/if}

{#if platform.desktop && updateNoticeKey && updateNoticeKey !== dismissedUpdate && !modal && !$plugins.activePanel && !exitPreparing}
  <div class="software-update-notice" role="status">
    <span
      >{pendingRelease
        ? `发现新版本 ${pendingRelease.version}`
        : `更新 ${$updater.ready?.version} 已下载并验证`}</span
    >
    <button onclick={() => run(() => openUpdates())}>查看更新</button>
    <button aria-label="隐藏更新提示" onclick={() => (dismissedUpdate = updateNoticeKey)}>×</button>
  </div>
{/if}

{#if exitPreparing}
  <div class="app-exit-overlay" role="status"><p>正在确认项目并准备退出…</p></div>
{/if}
{#if $exit.error}
  <div class="app-exit-error" role="alert">
    <p>退出或安装未完成：{$exit.error}。项目仍然保留。</p>
    <div>
      <button class="secondary-button" onclick={() => run(() => exit.request($exit.mode))}
        >重试</button
      >
      <button class="secondary-button" onclick={() => run(() => exit.request('quit', true))}
        >跳过更新并退出</button
      >
      <button class="secondary-button" onclick={() => exit.clearError()}>继续编辑</button>
    </div>
  </div>
{/if}

{#if modal}
  <div
    class="modal-backdrop"
    class:settings-backdrop={modal === 'settings'}
    inert={!!$plugins.activePanel || exitPreparing}
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget && !working) modal = null;
    }}
  >
    <div
      class="modal"
      class:wide={modal === 'new' || modal === 'open'}
      class:settings-modal={modal === 'settings'}
      role="dialog"
      aria-modal="true"
      aria-label={modalTitles[modal]}
      tabindex="-1"
      use:modalFocus
    >
      <div class="modal-heading">
        <div>
          {#if modal !== 'settings'}<span class="eyebrow">BUBBLEFISH</span>{/if}
          <h2>{modalTitles[modal]}</h2>
        </div>
        <button
          class="icon-button"
          disabled={working}
          aria-label="关闭弹窗"
          onclick={() => (modal = null)}><Icon name="close" /></button
        >
      </div>
      {#if modal === 'new'}
        <label class="field-label"
          >项目名称<input
            aria-label="项目名称"
            bind:value={newName}
            placeholder="给这个故事起一个名字"
          /></label
        >
        <div class="modal-section-heading">
          <span>漫画图片 <small>{newFiles.length} 张</small></span><button
            class="subtle-button"
            onclick={() =>
              (newFiles = [...newFiles].sort((a, b) => naturalCompare(a.name, b.name)))}
            ><Icon name="sort" size={15} />按名称排序</button
          >
        </div>
        <label class="upload-zone"
          ><Icon name="images" size={28} /><strong>选择或拖入漫画图片</strong><small
            >PNG · JPG · GIF · WebP · BMP</small
          ><input
            aria-label="选择图片"
            type="file"
            accept=".png,.jpg,.jpeg,.gif,.webp,.bmp"
            multiple
            onchange={(event) => appendNew(picked(event.currentTarget.files))}
          /></label
        >
        <div class="new-file-list">
          {#each newFiles as file, index}<div
              role="group"
              aria-label={`待添加图片 ${index + 1}`}
              draggable="true"
              ondragstart={() => (dragNew = index)}
              ondragover={(event) => event.preventDefault()}
              ondrop={(event) => {
                event.stopPropagation();
                event.preventDefault();
                if (dragNew !== null) {
                  const next = [...newFiles];
                  const [moved] = next.splice(dragNew, 1);
                  next.splice(index, 0, moved);
                  newFiles = next;
                }
                dragNew = null;
              }}
            >
              <Icon name="grip" size={15} /><PendingPreview picked={file} /><span>{index + 1}</span
              ><strong>{file.name}</strong><button
                aria-label={`移除 ${file.name}`}
                onclick={() => (newFiles = newFiles.filter((_, i) => i !== index))}
                ><Icon name="close" size={14} /></button
              >
            </div>{/each}
        </div>
        <div class="modal-footer">
          <span class="muted">图片按列表顺序加入，可以拖动重排</span><button
            class="primary-button"
            disabled={working || !newName.trim() || !newFiles.length}
            onclick={() => run(createProject)}
            >{working ? '正在创建…' : '创建项目'}<Icon name="chevron" size={15} /></button
          >
        </div>
      {:else if modal === 'open' && openDraft}
        <p class="modal-description">
          {openDraft.document.name} · 标注文件不包含图片，请关联原始漫画页。
        </p>
        {#each openDraft.warnings as warning}<p class="warning-note">{warning}</p>{/each}
        <div class="matching-actions">
          <label class="upload-zone compact"
            ><Icon name="folder" size={22} /><strong>选择对应图片</strong><input
              aria-label="匹配图片"
              type="file"
              accept=".png,.jpg,.jpeg,.gif,.webp,.bmp"
              multiple
              disabled={working}
              onchange={(event) => {
                const files = picked(event.currentTarget.files);
                run(() => busy(() => addCandidates(files)));
              }}
            /></label
          >
          {#if platform.desktop && openDraft.path && hashMatchPages.length}
            <button
              class="secondary-button"
              disabled={working}
              title="在项目所在文件夹中按哈希匹配缺失页"
              onclick={() => run(matchMissingImages)}>哈希匹配</button
            >
          {/if}
        </div>
        {#if platform.desktop && openDraft.path}
          <p
            class="matching-status muted"
            class:has-feedback={hashMatching || !!hashMatchStatus}
            role="status"
          >
            {hashMatching ? '正在按哈希匹配…' : hashMatchStatus}
          </p>
        {/if}
        <div class="matching-list">
          {#each openDraft.document.images as required, index}<div>
              <span class:matched={!!assignments[required.id]} class="match-state"
                >{assignments[required.id] ? '✓' : '○'}</span
              ><span>{index + 1}. {required.filename}</span><select
                aria-label={`匹配 ${required.filename}`}
                value={assignments[required.id] ?? ''}
                disabled={working}
                onchange={(event) =>
                  (assignments = { ...assignments, [required.id]: event.currentTarget.value })}
                ><option value="">等待选择图片</option>{#each candidates as candidate}<option
                    value={candidate.assetId}
                    >{candidate.filename}{required.checksum &&
                    checksumKey(candidate.checksum) !== checksumKey(required.checksum)
                      ? '（校验不同）'
                      : ''}</option
                  >{/each}</select
              >
            </div>{/each}
        </div>
        <div class="modal-footer">
          <span class="muted"
            >已匹配 {Object.keys(assignments).filter((key) => assignments[key]).length} / {openDraft
              .document.images.length}</span
          ><button
            class="primary-button"
            disabled={working || !allMatched}
            onclick={() => run(() => busy(completeOpen))}
            >打开项目<Icon name="chevron" size={15} /></button
          >
        </div>
      {:else if modal === 'snapshots'}
        <p class="modal-description">
          自动保留本地标注快照。恢复会打开为新项目，并按需重新关联图片。
        </p>
        <div class="snapshot-list">
          {#each snapshotList as item}<div>
              <div>
                <strong>{item.projectName}</strong><small
                  >{new Date(item.date).toLocaleString()} · {Math.ceil(item.bytes.length / 1024)} KB</small
                >
              </div>
              <button title="恢复快照" onclick={() => run(() => restoreSnapshot(item))}>恢复</button
              ><button
                title={item.exportError
                  ? `已保留本地恢复快照；无法下载 BF：${item.exportError}`
                  : '下载快照'}
                disabled={!item.bytes.length}
                onclick={() =>
                  run(() =>
                    platform.save(item.bytes, {
                      suggestedName: `${item.projectName}.bf`,
                      saveAs: true,
                      format: 'bf',
                    }),
                  )}><Icon name="download" size={16} /></button
              ><button
                title="删除快照"
                onclick={() =>
                  run(async () => {
                    await snapshots.remove(item.id);
                    snapshotList = await snapshots.list();
                  })}><Icon name="trash" size={16} /></button
              >
            </div>{:else}<div class="panel-empty">
              <Icon name="history" size={30} />
              <p>还没有快照</p>
              <small>编辑满 30 秒或完成 20 次操作后自动生成</small>
            </div>{/each}
        </div>
      {:else if modal === 'statistics' && statistics}
        <dl class="project-statistics">
          <div>
            <dt>总标记数</dt>
            <dd>{statistics.totalMarkers}</dd>
          </div>
          <div>
            <dt>非空标记数</dt>
            <dd>{statistics.nonEmptyMarkers}</dd>
          </div>
          <div>
            <dt>总字数</dt>
            <dd>{statistics.totalCharacters}</dd>
          </div>
        </dl>
      {:else if modal === 'settings'}
        <SettingsTabs selected={settingsTab} onselect={selectSettingsTab}>
          {#snippet appearance()}
            <h3 class="settings-section-title">工作台外观</h3>
            <div class="theme-options">
              {#each themeOptions as [value, label, description]}
                <button
                  class={`theme-card ${value}`}
                  aria-pressed={theme === value}
                  onclick={() => chooseTheme(value)}
                >
                  <span class="theme-preview" aria-hidden="true"><i></i><i></i><i></i></span>
                  <strong>{label}</strong>
                  <small>{description}</small>
                </button>
              {/each}
            </div>
          {/snippet}
          {#snippet editor()}
            <fieldset class="editor-preferences">
              <legend>编辑器体验</legend>
              <label>
                <input
                  type="checkbox"
                  aria-label="悬浮气泡预览"
                  bind:checked={editorPreferences.hoverPreview}
                />
                <span
                  >悬浮气泡预览<small
                    >经典模式下，鼠标悬浮图片标记时预览译文，方向跟随“横排”设置。</small
                  ></span
                >
              </label>
              <label>
                <input
                  type="checkbox"
                  aria-label="切换标记时自动定位到标记"
                  bind:checked={editorPreferences.autoLocateMarker}
                />
                <span
                  >切换标记时自动定位到标记<small
                    >使用 Tab 或翻译列表切换时居中定位；图片点选保持当前视图。</small
                  ></span
                >
              </label>
              <label>
                <input
                  class="marker-preview-background"
                  type="color"
                  aria-label="预览默认背景色"
                  bind:value={editorPreferences.markerPreviewBackground}
                />
                <span>预览默认背景色<small>用于点标记和无法识别背景色的矩形标记。</small></span>
              </label>
              <label>
                <input
                  type="checkbox"
                  aria-label="自动识别矩形背景色"
                  bind:checked={editorPreferences.markerPreviewAutoBackground}
                />
                <span
                  >自动识别矩形背景色<small>预览模式下，从图片中提取矩形区域的背景色。</small></span
                >
              </label>
            </fieldset>
            {#if typstPreferencesReady}
              <TypstSettings
                preferences={typstPreferences}
                language={project?.targetLanguage}
                onapply={applyTypstPreferences}
              />
            {/if}
          {/snippet}
          {#snippet pluginManagement()}
            <PluginCenter
              {plugins}
              focusPluginId={commandFocus}
              onpanel={() => {
                if (modal === 'settings') modal = null;
              }}
            />
          {/snippet}
          {#snippet updates()}
            <SoftwareUpdateSection
              {updater}
              oninstall={() => run(() => exit.request('install-restart'))}
            />
          {/snippet}
        </SettingsTabs>
      {/if}
    </div>
  </div>
{/if}

{#if $plugins.activePanel}
  <div inert={exitPreparing}>
    {#key `${$plugins.activePanel.pluginId}/${$plugins.activePanel.panelId}`}
      <PluginPanel
        {plugins}
        pluginId={$plugins.activePanel.pluginId}
        panelId={$plugins.activePanel.panelId}
      />
    {/key}
  </div>
{/if}

<style>
  .marker-view-mode {
    display: flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }
  .marker-view-mode select {
    padding: 1px 3px;
  }
  .marker-preview-background {
    flex: none;
    width: 28px;
    height: 21px;
    padding: 2px;
  }
  @media (max-width: 540px) {
    .status-right {
      gap: 5px;
    }
    .marker-view-mode span {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }
</style>
