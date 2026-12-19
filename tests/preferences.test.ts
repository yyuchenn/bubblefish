import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASSISTANCE_TAB_ID,
  bottomPanelBounds,
  clampBottomHeight,
  readAssistancePreferences,
  readEditorPreferences,
  readLayout,
  readPreference,
  readThemePreference,
  writePreference,
  type EditorPreferences,
} from '../src/runtime/preferences';

const editorDefaults: EditorPreferences = {
  hoverPreview: true,
  autoLocateMarker: false,
  markerViewMode: 'classic',
  markerPreviewBackground: '#ffffff',
  markerPreviewAutoBackground: true,
};

afterEach(() => vi.unstubAllGlobals());

it('starts with fresh Bubblefish preferences without migrating or deleting next values', () => {
  const oldValue = JSON.stringify({ hoverPreview: false, autoLocateMarker: true });
  const values = new Map([['bubblefish-next.editor', oldValue]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  expect(readPreference('editor')).toBeNull();
  expect(readEditorPreferences()).toEqual(editorDefaults);
  writePreference('editor', '{}');
  expect(values.get('bubblefish.editor')).toBe('{}');
  expect(values.get('bubblefish-next.editor')).toBe(oldValue);
});

describe('theme preferences', () => {
  it.each(['ocean', 'fruit', 'dark'] as const)('restores an explicit %s choice', (theme) => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    writePreference('theme', theme);
    expect(values.get('bubblefish.theme')).toBe(theme);
    expect(readThemePreference()).toBe(theme);
  });

  it.each([null, '', 'system', 'DARK', '"dark"'])(
    'leaves missing or invalid choices unset without saving a default: %s',
    (stored) => {
      const setItem = vi.fn();
      vi.stubGlobal('localStorage', { getItem: () => stored, setItem });
      expect(readThemePreference()).toBeNull();
      expect(setItem).not.toHaveBeenCalled();
    },
  );

  it('keeps theme choices optional when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readThemePreference()).toBeNull();
    expect(() => writePreference('theme', 'dark')).not.toThrow();
  });
});

describe('assistance provider preferences', () => {
  it.each([null, 'not json', 'null', '[]', '42', '"provider"', '{}'])(
    'leaves both providers unselected for missing or invalid stored values: %s',
    (stored) => {
      vi.stubGlobal('localStorage', { getItem: () => stored });
      expect(readAssistancePreferences()).toEqual({ ocr: '', translator: '' });
    },
  );

  it('round-trips independent full provider IDs with the application namespace', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const selection = { ocr: 'example.first/provider', translator: 'example.second/provider' };
    writePreference('assistance', JSON.stringify(selection));
    expect(values.get('bubblefish.assistance')).toBe(JSON.stringify(selection));
    expect(readAssistancePreferences()).toEqual(selection);
  });

  it.each(['ocr', 'translator'] as const)(
    'remembers an explicit empty %s selection without clearing the other provider',
    (field) => {
      const values = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      });
      writePreference(
        'assistance',
        JSON.stringify({ ocr: 'example.first/ocr', translator: 'example.second/translator' }),
      );
      const selection = { ...readAssistancePreferences(), [field]: '' };
      writePreference('assistance', JSON.stringify(selection));
      expect(readAssistancePreferences()).toEqual(selection);
    },
  );

  it.each([
    [{ ocr: 'example.first/ocr' }, { ocr: 'example.first/ocr', translator: '' }],
    [
      { translator: 'example.second/translator' },
      { ocr: '', translator: 'example.second/translator' },
    ],
    [
      { ocr: false, translator: 'example.second/translator' },
      { ocr: '', translator: 'example.second/translator' },
    ],
    [
      { ocr: 'example.first/ocr', translator: 42 },
      { ocr: 'example.first/ocr', translator: '' },
    ],
    [
      { ocr: null, translator: [] },
      { ocr: '', translator: '' },
    ],
  ])('validates each provider independently: %j', (stored, expected) => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored) });
    expect(readAssistancePreferences()).toEqual(expected);
  });

  it('keeps provider preferences optional when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readAssistancePreferences()).toEqual({ ocr: '', translator: '' });
    expect(() => writePreference('assistance', '{"ocr":"example.first/ocr"}')).not.toThrow();
  });
});

describe('editor preferences', () => {
  it.each([null, 'not json', 'null', '[]', '42', '{"hoverPreview":"false","autoLocateMarker":1}'])(
    'uses editor defaults for missing or invalid stored values: %s',
    (stored) => {
      vi.stubGlobal('localStorage', { getItem: () => stored });
      expect(readEditorPreferences()).toEqual(editorDefaults);
    },
  );

  it('adds marker display defaults without losing previous editor settings', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    writePreference('editor', JSON.stringify({ hoverPreview: false, autoLocateMarker: true }));
    expect(values.has('bubblefish.editor')).toBe(true);
    expect(readEditorPreferences()).toEqual({
      ...editorDefaults,
      hoverPreview: false,
      autoLocateMarker: true,
    });
    values.set('bubblefish.editor', '{"hoverPreview":false}');
    expect(readEditorPreferences()).toEqual({ ...editorDefaults, hoverPreview: false });
  });

  it.each(['classic', 'preview', 'hidden'] as const)(
    'restores %s mode and custom background settings',
    (markerViewMode) => {
      const stored = {
        markerViewMode,
        markerPreviewBackground: '#a8C5B9',
        markerPreviewAutoBackground: false,
      };
      vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored) });
      expect(readEditorPreferences()).toEqual({
        ...editorDefaults,
        ...stored,
        markerPreviewBackground: '#a8c5b9',
      });
    },
  );

  it.each(['#abc', '#a8c5b900', 'red', 'not a color'])(
    'rejects invalid or translucent background %s without losing valid settings',
    (markerPreviewBackground) => {
      vi.stubGlobal('localStorage', {
        getItem: () => JSON.stringify({ markerViewMode: 'preview', markerPreviewBackground }),
      });
      expect(readEditorPreferences()).toEqual({ ...editorDefaults, markerViewMode: 'preview' });
    },
  );

  it('uses independent defaults for invalid mode and automatic background values', () => {
    vi.stubGlobal('localStorage', {
      getItem: () =>
        JSON.stringify({
          markerViewMode: 'view',
          markerPreviewBackground: '#a8c5b9',
          markerPreviewAutoBackground: 'false',
        }),
    });
    expect(readEditorPreferences()).toEqual({
      ...editorDefaults,
      markerPreviewBackground: '#a8c5b9',
    });
  });

  it('keeps settings optional when storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readEditorPreferences()).toEqual(editorDefaults);
    expect(() => writePreference('editor', '{}')).not.toThrow();
  });
});

describe('bottom-panel layout preferences', () => {
  beforeEach(() => vi.stubGlobal('window', { innerHeight: 1000 }));

  it('restores the search sidebar while retaining the shared panel dimensions', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => JSON.stringify({ sidebar: 'search', leftWidth: 310 }),
    });
    expect(readLayout()).toMatchObject({ sidebar: 'search', leftWidth: 310 });
  });

  it.each([null, 'not json', 'null', '[]', '42'])(
    'opens the built-in tools by default when layout is missing or damaged: %s',
    (stored) => {
      vi.stubGlobal('localStorage', { getItem: () => stored });
      expect(readLayout()).toMatchObject({
        bottomOpen: true,
        bottomHeight: 240,
        selectedBottomTab: ASSISTANCE_TAB_ID,
      });
    },
  );

  it('adds bottom-panel defaults without losing an older saved layout', () => {
    vi.stubGlobal('localStorage', {
      getItem: () =>
        JSON.stringify({
          leftOpen: false,
          rightOpen: false,
          sidebar: 'settings',
          leftWidth: 300,
          rightWidth: 500,
          editorHeight: 320,
        }),
    });
    expect(readLayout()).toEqual({
      leftOpen: false,
      rightOpen: false,
      sidebar: 'settings',
      leftWidth: 300,
      rightWidth: 500,
      editorHeight: 320,
      bottomOpen: true,
      bottomHeight: 240,
      selectedBottomTab: ASSISTANCE_TAB_ID,
    });
  });

  it('restores the collapsed panel, height and plugin tab independently', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    writePreference(
      'layout',
      JSON.stringify({
        bottomOpen: false,
        bottomHeight: 320,
        selectedBottomTab: 'example.tools/history',
      }),
    );
    expect(values.has('bubblefish.layout')).toBe(true);
    expect(readLayout()).toMatchObject({
      bottomOpen: false,
      bottomHeight: 320,
      selectedBottomTab: 'example.tools/history',
    });
  });

  it.each([
    '{"bottomOpen":"false","bottomHeight":"320","selectedBottomTab":null}',
    '{"bottomOpen":0,"bottomHeight":null,"selectedBottomTab":""}',
    '{"bottomHeight":1e999,"selectedBottomTab":42}',
  ])('rejects invalid bottom-panel field types: %s', (stored) => {
    vi.stubGlobal('localStorage', { getItem: () => stored });
    expect(readLayout()).toMatchObject({
      bottomOpen: true,
      bottomHeight: 240,
      selectedBottomTab: ASSISTANCE_TAB_ID,
    });
  });

  it.each([
    [-100, 150],
    [10000, 350],
  ])('fits stored height %s into the current window', (height, expected) => {
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ bottomHeight: height }) });
    expect(readLayout().bottomHeight).toBe(expected);
  });

  it('fits default tools into short windows and caps the panel in large windows', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('window', { innerHeight: 400 });
    expect(readLayout().bottomHeight).toBe(140);
    expect(bottomPanelBounds(400)).toEqual({ min: 60, max: 140 });
    expect(clampBottomHeight(240, 400)).toBe(140);
    expect(clampBottomHeight(20, 1000)).toBe(150);
    expect(bottomPanelBounds(2000)).toEqual({ min: 200, max: 600 });
    expect(clampBottomHeight(1000, 2000)).toBe(600);
  });

  it('keeps bottom-panel defaults when preference storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readLayout()).toMatchObject({
      bottomOpen: true,
      bottomHeight: 240,
      selectedBottomTab: ASSISTANCE_TAB_ID,
    });
  });
});
