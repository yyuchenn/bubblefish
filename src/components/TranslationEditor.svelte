<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Fragment, Schema, Slice, type Mark, type Node as PMNode } from 'prosemirror-model';
  import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
  import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
  import { keymap } from 'prosemirror-keymap';
  import {
    baseKeymap,
    toggleMark,
    selectTextblockStart,
    selectTextblockEnd,
  } from 'prosemirror-commands';
  import { Mapping, StepMap, type Step } from 'prosemirror-transform';
  import type {
    EditorBookmark,
    EditorMode,
    HistoryMeta,
    Marker,
    RichText,
    TextMark,
    TextRun,
  } from '../generated/core';
  import { translationFromRuns, translationSnippet } from '../runtime/translation';
  import type { ViewState } from '../runtime/workbench';
  import {
    textOffsetToEditorPosition,
    validSearchRange,
    type SearchHighlight,
  } from '../runtime/search-highlight';

  let {
    marker,
    imageId,
    restore,
    onchange,
    onboundary,
    onaction,
    inspectTranslation,
    autofocus = true,
    intercepting = false,
    onrecover,
    searchHighlight = null,
  }: {
    marker: Marker;
    imageId: string;
    restore: ViewState['editorRestore'];
    onchange: (value: RichText, history: HistoryMeta) => void;
    onboundary: () => void;
    onaction: (name: string) => void;
    inspectTranslation: (snippet: string) => Promise<RichText>;
    autofocus?: boolean;
    intercepting?: boolean;
    onrecover: (draft: { imageId: string; marker: Marker }) => void;
    searchHighlight?: SearchHighlight | null;
  } = $props();
  let element: HTMLDivElement;
  let view = $state.raw<EditorView>();
  type RubyRange = { from: number; to: number; mark?: Mark };
  let mode = $state<EditorMode>('visual');
  let changingMode = $state(false);
  let modeMessage = $state('');
  let visualOrigin: { doc: PMNode; value: RichText } | undefined;
  let rubySelection = $state.raw<RubyRange | null>(null);
  let rubyDraft = $state.raw<(RubyRange & { doc: PMNode }) | null>(null);
  let rubyReading = $state('');
  let rubyInput = $state<HTMLInputElement>();
  let nextRubyGroup = 0;
  let composing = false,
    disposed = false,
    restoredVersion = -1;
  let group = '',
    previousKind = '',
    previousEnd = -1,
    previousTime = 0;
  let compositionGroup: string | undefined,
    inputType = '';
  let active = $state<TextMark[]>([]);
  let transition = false,
    bufferedSteps: Step[] = [],
    bufferedSelection: EditorBookmark | undefined;
  let bufferedBatches: { before: PMNode; steps: Step[]; selection: EditorBookmark }[] = [];
  let transitionDone: Promise<void> = Promise.resolve();
  let pendingDraft: RichText | undefined;
  let compositionBefore: EditorBookmark | undefined,
    compositionPending = false,
    compositionFlush = 0;
  const marks: TextMark[] = ['bold', 'italic', 'strike', 'emphasis'];
  const schema = new Schema({
    nodes: {
      doc: { content: 'paragraph+' },
      paragraph: {
        content: 'text*',
        group: 'block',
        parseDOM: [{ tag: 'p' }],
        toDOM: () => ['p', 0],
      },
      text: { group: 'inline' },
    },
    marks: {
      ruby: {
        attrs: { group: {}, text: {} },
        inclusive: false,
        parseDOM: [
          {
            tag: 'ruby',
            getAttrs: (dom) => {
              const text = dom.querySelector('rt')?.textContent;
              const groupAttribute = dom.getAttribute('data-ruby-group');
              const group = groupAttribute === null ? NaN : Number(groupAttribute);
              return text
                ? {
                    text,
                    group: group >= 0 && Number.isSafeInteger(group) ? group : ++nextRubyGroup,
                  }
                : false;
            },
          },
          { tag: 'rt', ignore: true },
          { tag: 'rp', ignore: true },
        ],
        toDOM: (mark) => [
          'ruby',
          { 'data-ruby-group': String(mark.attrs.group) },
          ['span', 0],
          ['rt', { contenteditable: 'false' }, String(mark.attrs.text)],
        ],
      },
      bold: {
        parseDOM: [{ tag: 'strong' }, { tag: 'b' }, { style: 'font-weight=bold' }],
        toDOM: () => ['strong', 0],
      },
      italic: { parseDOM: [{ tag: 'i' }, { tag: 'em' }], toDOM: () => ['em', 0] },
      strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM: () => ['s', 0] },
      emphasis: {
        parseDOM: [{ tag: 'span[data-emphasis]' }],
        toDOM: () => ['span', { 'data-emphasis': 'true', class: 'emphasis' }, 0],
      },
    },
  });
  function sourceParagraphs(text: string) {
    return text
      .split('\n')
      .map((line) => schema.node('paragraph', null, line ? schema.text(line) : undefined));
  }
  function toDoc(value: RichText, editorMode: EditorMode): PMNode {
    if (editorMode === 'source')
      return schema.node('doc', null, sourceParagraphs(translationSnippet(value)));
    const paragraphs: PMNode[] = [];
    let content: PMNode[] = [];
    for (const run of value.runs) {
      const runMarks = run.marks.map((mark) => schema.mark(mark));
      if (run.ruby) {
        nextRubyGroup = Math.max(nextRubyGroup, run.ruby.group);
        runMarks.unshift(schema.mark('ruby', run.ruby));
      }
      const parts = run.text.split('\n');
      parts.forEach((part, index) => {
        if (index) {
          paragraphs.push(schema.node('paragraph', null, content));
          content = [];
        }
        if (part) content.push(schema.text(part, runMarks));
      });
    }
    paragraphs.push(schema.node('paragraph', null, content));
    return schema.node('doc', null, paragraphs);
  }
  function plainText(doc: PMNode) {
    return doc.textBetween(0, doc.content.size, '\n');
  }
  function fromDoc(doc: PMNode): RichText {
    if (mode === 'source') return { runs: [], snippet: plainText(doc), sourceOnly: true };
    if (visualOrigin?.doc.eq(doc)) return visualOrigin.value;
    const runs: TextRun[] = [];
    const append = (text: string, runMarks: TextMark[], ruby?: TextRun['ruby']) => {
      if (!text) return;
      const last = runs.at(-1);
      if (
        last &&
        last.marks.join() === runMarks.join() &&
        last.ruby?.group === ruby?.group &&
        last.ruby?.text === ruby?.text
      ) {
        last.text += text;
      } else {
        runs.push({ text, marks: runMarks, ...(ruby ? { ruby } : {}) });
      }
    };
    doc.forEach((paragraph, _offset, index) => {
      if (index) append('\n', []);
      paragraph.forEach((node) => {
        const mark = schema.marks.ruby.isInSet(node.marks);
        append(
          node.text ?? '',
          marks.filter((name) => node.marks.some((m) => m.type.name === name)),
          mark ? { group: Number(mark.attrs.group), text: String(mark.attrs.text) } : undefined,
        );
      });
    });
    return translationFromRuns(runs);
  }
  function searchDecorations(
    state: EditorState,
    highlight: SearchHighlight | null,
    editorMode: EditorMode,
  ) {
    if (
      !highlight ||
      highlight.field !== 'translation' ||
      !!highlight.sourceOnly !== (editorMode === 'source') ||
      highlight.imageId !== imageId ||
      highlight.markerId !== marker.id
    )
      return DecorationSet.empty;
    const text = plainText(state.doc);
    if (!validSearchRange(highlight, text)) return DecorationSet.empty;
    const from = textOffsetToEditorPosition(text, highlight.from),
      to = textOffsetToEditorPosition(text, highlight.to);
    const decoration =
      from === to
        ? Decoration.widget(
            from,
            () => {
              const cursor = element.ownerDocument.createElement('span');
              cursor.className = 'search-current-insertion';
              cursor.setAttribute('aria-hidden', 'true');
              cursor.textContent = '\u200b';
              return cursor;
            },
            { side: 1, key: `search:${from}` },
          )
        : Decoration.inline(from, to, { class: 'search-current-match' });
    const decorations = [decoration];
    for (let offset = highlight.from; offset < highlight.to; offset++) {
      if (text[offset] !== '\n') continue;
      decorations.push(
        Decoration.widget(
          textOffsetToEditorPosition(text, offset),
          () => {
            const linebreak = element.ownerDocument.createElement('span');
            linebreak.className = 'search-current-linebreak';
            linebreak.setAttribute('aria-hidden', 'true');
            linebreak.textContent = '↵';
            return linebreak;
          },
          { side: -1, key: `search-linebreak:${offset}` },
        ),
      );
    }
    return DecorationSet.create(state.doc, decorations);
  }
  function bookmark(state: EditorState): EditorBookmark {
    return {
      imageId,
      markerId: marker.id,
      anchor: state.selection.anchor,
      head: state.selection.head,
      mode,
      storedMarks: marks.filter((name) =>
        (state.storedMarks ?? state.selection.$from.marks()).some(
          (mark) => mark.type.name === name,
        ),
      ),
    };
  }
  function rubyRange(state: EditorState): RubyRange | null {
    if (mode === 'source') return null;
    const { $from: startPosition, $to: endPosition, from, to, empty } = state.selection;
    if (!startPosition.sameParent(endPosition)) return null;
    const type = schema.marks.ruby;
    const mark =
      type.isInSet(startPosition.nodeAfter?.marks ?? []) ??
      (empty ? type.isInSet(startPosition.nodeBefore?.marks ?? []) : undefined);
    if (mark) {
      let start = from;
      let end = from;
      startPosition.parent.forEach((node, offset) => {
        if (!mark.isInSet(node.marks)) return;
        const position = startPosition.start() + offset;
        start = Math.min(start, position);
        end = Math.max(end, position + node.nodeSize);
      });
      if (end >= to && end > start) return { from: start, to: end, mark };
    }
    return empty ? null : { from, to };
  }
  function refreshSelection(state: EditorState) {
    active = bookmark(state).storedMarks;
    rubySelection = rubyRange(state);
  }
  function openRuby() {
    if (!view || composing || view.composing || transition) return;
    syncDOMSelection(view);
    const range = rubyRange(view.state);
    if (!range) return;
    rubyDraft = { ...range, doc: view.state.doc };
    rubyReading = range.mark ? String(range.mark.attrs.text) : '';
    void tick().then(() => {
      rubyInput?.focus();
      rubyInput?.select();
    });
  }
  function closeRuby() {
    rubyDraft = null;
    view?.focus();
  }
  function saveRuby(text: string | null) {
    const draft = rubyDraft;
    if (!view || !draft || transition || !draft.doc.eq(view.state.doc)) return;
    if (text !== null && !text.trim()) return;
    const { from, to, mark } = draft;
    const type = schema.marks.ruby;
    const transaction = view.state.tr.removeMark(from, to, type);
    if (text !== null)
      transaction.addMark(
        from,
        to,
        type.create({ group: mark?.attrs.group ?? ++nextRubyGroup, text }),
      );
    endGroup();
    apply(transaction.setMeta('uiEvent', 'format'));
    closeRuby();
  }
  function editorAttributes(editorMode: EditorMode) {
    return {
      role: 'textbox',
      'aria-label': editorMode === 'source' ? 'Typst 源码' : '翻译内容',
      'aria-multiline': 'true',
      spellcheck: 'false',
    };
  }
  function modeFor(value: RichText, preferred: EditorMode): EditorMode {
    return value.sourceOnly ? 'source' : preferred;
  }
  function displayValue(
    value: RichText,
    editorMode: EditorMode,
    selection?: EditorBookmark,
    preservedDoc?: PMNode,
  ) {
    if (!view) return;
    const doc = preservedDoc ?? toDoc(value, editorMode);
    const clamp = (position: number) => Math.max(1, Math.min(doc.content.size - 1, position));
    mode = editorMode;
    modeMessage = '';
    rubyDraft = null;
    visualOrigin = editorMode === 'visual' ? { doc, value } : undefined;
    view.setProps({ attributes: editorAttributes(editorMode) });
    view.updateState(
      EditorState.create({
        schema,
        doc,
        plugins: view.state.plugins,
        selection: selection
          ? TextSelection.create(doc, clamp(selection.anchor), clamp(selection.head))
          : TextSelection.atEnd(doc),
        storedMarks:
          selection && editorMode === 'visual'
            ? selection.storedMarks.map((mark) => schema.mark(mark))
            : null,
      }),
    );
    refreshSelection(view.state);
  }
  async function switchMode() {
    if (!view || changingMode) return;
    changingMode = true;
    try {
      await barrier();
      if (!view || disposed) return;
      const draft = fromDoc(view.state.doc);
      if (mode === 'visual') {
        displayValue(draft, 'source');
      } else {
        const snippet = translationSnippet(draft);
        const inspected = await inspectTranslation(snippet);
        if (!view || disposed || mode !== 'source' || plainText(view.state.doc) !== snippet) return;
        if (inspected.sourceOnly) {
          modeMessage = '该片段包含只能在 Typst 源码中编辑的内容。';
          return;
        }
        displayValue(inspected, 'visual');
      }
      view.focus();
    } catch (error) {
      if (!disposed) modeMessage = error instanceof Error ? error.message : String(error);
    } finally {
      changingMode = false;
    }
  }
  function syncDOMSelection(editor: EditorView) {
    if (composing || editor.composing) return;
    const selection = editor.dom.ownerDocument.getSelection();
    if (
      !selection?.anchorNode ||
      !selection.focusNode ||
      !editor.dom.contains(selection.anchorNode) ||
      !editor.dom.contains(selection.focusNode)
    )
      return;
    try {
      const anchor = editor.posAtDOM(selection.anchorNode, selection.anchorOffset),
        head = editor.posAtDOM(selection.focusNode, selection.focusOffset);
      if (anchor !== editor.state.selection.anchor || head !== editor.state.selection.head)
        editor.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head)),
        );
    } catch {
      /* A composition or DOM mutation may still be settling; ProseMirror owns its recovery. */
    }
  }
  function endGroup() {
    group = '';
    previousKind = '';
    previousEnd = -1;
    if (!composing && !view?.composing) compositionGroup = undefined;
    onboundary();
  }
  function apply(transaction: Transaction) {
    if (!view) return;
    const before = view.state;
    const result = before.applyTransaction(transaction);
    view.updateState(result.state);
    refreshSelection(result.state);
    if (transaction.docChanged) modeMessage = '';
    if (transition) {
      const steps = result.transactions.flatMap((tr) => tr.steps);
      bufferedSteps.push(...steps);
      bufferedSelection = bookmark(result.state);
      bufferedBatches.push({ before: before.doc, steps, selection: bookmark(result.state) });
      if (steps.length) pendingDraft = fromDoc(result.state.doc);
      return;
    }
    if (!result.transactions.some((tr) => tr.docChanged)) {
      if (!composing && !view.composing && (transaction.selectionSet || transaction.storedMarksSet))
        endGroup();
      return;
    }
    const now = performance.now();
    const composition = transaction.getMeta('composition');
    const event = transaction.getMeta('uiEvent') as string | undefined;
    const delta = result.state.doc.content.size - before.doc.content.size;
    const kind =
      event ??
      (delta > 0
        ? 'insert'
        : delta < 0
          ? `delete-${inputType.includes('Forward') ? 'forward' : 'backward'}`
          : 'replace');
    const boundary = event || kind === 'replace' || !before.selection.empty;
    const replayGroup = transaction.getMeta('inputReplay') as string | undefined;
    if (replayGroup) group = replayGroup;
    else if (composition != null || composing || view.composing) {
      compositionGroup ??= `ime-${crypto.randomUUID()}`;
      group = compositionGroup;
    } else if (
      !group ||
      group.startsWith('ime-') ||
      boundary ||
      kind !== previousKind ||
      previousEnd !== before.selection.head ||
      now - previousTime > 1000
    )
      group = crypto.randomUUID();
    if (
      intercepting &&
      (composition != null || composing || view.composing || compositionPending)
    ) {
      compositionBefore ??= bookmark(before);
      compositionPending = true;
    } else
      onchange(fromDoc(result.state.doc), {
        label: '编辑翻译',
        groupId: group,
        before: bookmark(before),
        after: bookmark(result.state),
      });
    previousKind = kind;
    previousEnd = result.state.selection.head;
    previousTime = now;
    if (
      !replayGroup &&
      (event || kind === 'replace') &&
      !composing &&
      composition == null &&
      !view.composing
    )
      group = '';
  }
  function flushComposition() {
    if (!compositionPending || !view || disposed || composing || view.composing || transition)
      return;
    compositionPending = false;
    const before = compositionBefore ?? bookmark(view.state);
    compositionBefore = undefined;
    const groupId = compositionGroup ?? `ime-${crypto.randomUUID()}`;
    compositionGroup = undefined;
    onchange(fromDoc(view.state.doc), {
      label: '编辑翻译',
      groupId,
      before,
      after: bookmark(view.state),
    });
    group = '';
  }
  async function settleComposition() {
    const token = ++compositionFlush;
    while (!disposed && (composing || view?.composing))
      await new Promise((resolve) => setTimeout(resolve, 16));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    if (token === compositionFlush) flushComposition();
  }
  function format(mark: TextMark) {
    if (!view || composing || mode === 'source') return;
    endGroup();
    toggleMark(schema.marks[mark])(view.state, (tr) => {
      tr.setMeta('uiEvent', 'format');
      apply(tr);
    });
    view.focus();
  }
  function preparePaste(slice: Slice) {
    const groups = new Map<number, Mark>();
    function update(fragment: Fragment): Fragment {
      const nodes: PMNode[] = [];
      fragment.forEach((node) => {
        if (!node.isLeaf) {
          nodes.push(node.copy(update(node.content)));
          return;
        }
        if (mode === 'source') {
          nodes.push(node.mark([]));
          return;
        }
        const ruby = schema.marks.ruby.isInSet(node.marks);
        if (!ruby) {
          nodes.push(node);
          return;
        }
        const originalGroup = Number(ruby.attrs.group);
        let pasteMark = groups.get(originalGroup);
        if (!pasteMark) {
          pasteMark = schema.mark('ruby', { group: ++nextRubyGroup, text: ruby.attrs.text });
          groups.set(originalGroup, pasteMark);
        }
        nodes.push(node.mark(pasteMark.addToSet(ruby.removeFromSet(node.marks))));
      });
      return Fragment.fromArray(nodes);
    }
    return new Slice(update(slice.content), slice.openStart, slice.openEnd);
  }
  export async function barrier(allowTransition = false) {
    while (transition && !allowTransition) await transitionDone;
    if (!view || disposed) return;
    while (!disposed && (composing || view.composing))
      await new Promise((resolve) => setTimeout(resolve, 16));
    // The DOM compositionend event can precede ProseMirror's final transaction.
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    flushComposition();
    while (transition && !allowTransition) await transitionDone;
    endGroup();
  }
  export function focus() {
    view?.focus();
  }
  export function selectionBookmark() {
    return view ? bookmark(view.state) : undefined;
  }
  /** Keep edits arriving while native/WASM Undo is in flight, then rebase them. */
  export async function exclusive(
    operation: () => Promise<unknown>,
    inputProposal = false,
  ): Promise<unknown> {
    if (transition) {
      await transitionDone;
      return exclusive(operation, inputProposal);
    }
    if (!view || disposed) return operation();
    transition = true;
    pendingDraft = undefined;
    bufferedSteps = [];
    bufferedBatches = [];
    bufferedSelection = undefined;
    const base = view.state.doc,
      initialSelection = bookmark(view.state);
    const baseValue = fromDoc(base),
      submittedDraft = inputProposal ? baseValue : undefined,
      proposalGroup = group;
    const originalMarker: Marker = JSON.parse(JSON.stringify(marker));
    const recover = onrecover,
      originalImageId = imageId;
    let draftValue: RichText | undefined,
      replayTransaction: Transaction | undefined,
      operationError: unknown,
      operationResult: unknown;
    let finish!: () => void;
    transitionDone = new Promise((resolve) => (finish = resolve));
    try {
      operationResult = await operation();
      await tick();
    } catch (error) {
      operationError = error;
      await tick();
    } finally {
      try {
        if (!disposed && (composing || view?.composing)) await settleComposition();
        draftValue = pendingDraft ?? submittedDraft;
        if (
          (disposed && (bufferedSteps.length || inputProposal)) ||
          (operationError && inputProposal)
        ) {
          recover({
            imageId: originalImageId,
            marker: { ...originalMarker, translation: draftValue ?? originalMarker.translation },
          });
        }
        if (view && !disposed) {
          const restored =
            restore &&
            restore.version !== restoredVersion &&
            restore.bookmark.markerId === marker.id &&
            restore.bookmark.imageId === imageId
              ? restore
              : undefined;
          if (restored) restoredVersion = restored.version;
          const selection = restored?.bookmark ?? initialSelection;
          const nextMode = modeFor(marker.translation, selection.mode ?? mode);
          // Visual and source documents use different positions. Preserve Ruby group IDs
          // when an acknowledgement returns the same snippet as the submitted document.
          const canReplay = nextMode === mode;
          displayValue(
            marker.translation,
            nextMode,
            (canReplay ? bufferedSelection : undefined) ??
              ((selection.mode ?? mode) === nextMode ? selection : undefined),
            canReplay && translationSnippet(marker.translation) === translationSnippet(baseValue)
              ? base
              : undefined,
          );
          if (!inputProposal) {
            group = '';
            previousKind = '';
            previousEnd = -1;
          }
          const replay = view.state.tr;
          let failed = !canReplay && bufferedSteps.length > 0;
          for (const batch of canReplay ? bufferedBatches : []) {
            const start = batch.before.content.findDiffStart(replay.doc.content),
              end = batch.before.content.findDiffEnd(replay.doc.content);
            // A hook may replace every character while retaining the exact
            // UTF-16 positions. Do not map that replacement as deleted input.
            const samePositions =
              batch.before.childCount === replay.doc.childCount &&
              batch.before.content.size === replay.doc.content.size &&
              Array.from(
                { length: batch.before.childCount },
                (_, index) =>
                  batch.before.child(index).nodeSize === replay.doc.child(index).nodeSize,
              ).every(Boolean);
            let mapping = new Mapping(
              samePositions || start === null || !end
                ? []
                : [new StepMap([start, Math.max(0, end.a - start), Math.max(0, end.b - start)])],
            );
            for (const step of batch.steps) {
              const mapped = step.map(mapping);
              if (mapped) {
                const result = replay.maybeStep(mapped);
                if (result.failed) failed = true;
                mapping = new Mapping([
                  step.getMap().invert(),
                  ...mapping.maps,
                  ...(!result.failed ? [mapped.getMap()] : []),
                ]);
              } else {
                failed = true;
                mapping = new Mapping([step.getMap().invert(), ...mapping.maps]);
              }
            }
            const selection = batch.selection;
            const max = replay.doc.content.size - 1;
            replay.setSelection(
              TextSelection.create(
                replay.doc,
                Math.max(1, Math.min(max, mapping.map(selection.anchor))),
                Math.max(1, Math.min(max, mapping.map(selection.head))),
              ),
            );
            replay.setStoredMarks(selection.storedMarks.map((mark) => schema.mark(mark)));
          }
          if (!failed && bufferedSteps.length) {
            replayTransaction = replay.setMeta(
              'inputReplay',
              compositionGroup ??
                (inputProposal && proposalGroup ? proposalGroup : crypto.randomUUID()),
            );
            compositionGroup = undefined;
            compositionBefore = undefined;
          }
          if (failed && draftValue && !(operationError && inputProposal))
            recover({
              imageId: originalImageId,
              marker: { ...originalMarker, translation: draftValue },
            });
        }
      } finally {
        transition = false;
        bufferedSteps = [];
        bufferedBatches = [];
        bufferedSelection = undefined;
        pendingDraft = undefined;
        finish();
      }
    }
    // Start the next proposal only after releasing this transition. Otherwise
    // its synchronous setup would be cleared by this transition's cleanup.
    if (replayTransaction) apply(replayTransaction);
    flushComposition();
    if (operationError) throw operationError;
    return operationResult;
  }
  const workspaceKey = (name: string) => () => {
    if (composing || view?.composing) return false;
    onaction(name);
    return true;
  };
  onMount(() => {
    mode = modeFor(marker.translation, 'visual');
    const doc = toDoc(marker.translation, mode);
    if (mode === 'visual') visualOrigin = { doc, value: marker.translation };
    view = new EditorView(element, {
      state: EditorState.create({
        schema,
        doc,
        plugins: [
          keymap({
            ...baseKeymap,
            'Mod-b': (state, dispatch) =>
              mode === 'source' || toggleMark(schema.marks.bold)(state, dispatch),
            'Mod-i': (state, dispatch) =>
              mode === 'source' || toggleMark(schema.marks.italic)(state, dispatch),
            'Mod-z': workspaceKey('app.undo'),
            'Mod-Shift-z': workspaceKey('app.redo'),
            'Mod-y': workspaceKey('app.redo'),
            'Mod-ArrowLeft': workspaceKey('app.previousImage'),
            'Mod-ArrowRight': workspaceKey('app.nextImage'),
            Tab: workspaceKey('app.nextMarker'),
            'Shift-Tab': workspaceKey('app.previousMarker'),
            Home: selectTextblockStart,
            End: selectTextblockEnd,
          }),
        ],
      }),
      dispatchTransaction: apply,
      attributes: editorAttributes(mode),
      handleDOMEvents: {
        compositionstart: (editor) => {
          syncDOMSelection(editor);
          composing = true;
          compositionGroup = `ime-${crypto.randomUUID()}`;
          group = compositionGroup;
          if (intercepting) compositionBefore = bookmark(editor.state);
          return false;
        },
        compositionend: () => {
          composing = false;
          if (intercepting || compositionPending) void settleComposition();
          return false;
        },
        beforeinput: (editor, event) => {
          syncDOMSelection(editor);
          inputType = (event as InputEvent).inputType;
          return false;
        },
        paste: (editor, event) => {
          syncDOMSelection(editor);
          if (mode !== 'source' || editor.composing || !event.clipboardData) return false;
          event.preventDefault();
          const text = event.clipboardData.getData('text/plain');
          if (text) {
            const slice = new Slice(Fragment.fromArray(sourceParagraphs(text)), 1, 1);
            editor.dispatch(
              editor.state.tr.replaceSelection(slice).scrollIntoView().setMeta('uiEvent', 'paste'),
            );
          }
          return true;
        },
        keydown: (_view, event) => {
          if (event.key === 'Backspace') inputType = 'deleteContentBackward';
          else if (event.key === 'Delete') inputType = 'deleteContentForward';
          return false;
        },
        blur: () => {
          if (!composing) endGroup();
          return false;
        },
      },
      transformPasted: preparePaste,
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, '\n'),
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    if (autofocus) view.focus();
    return () => {
      disposed = true;
      view?.destroy();
      view = undefined;
    };
  });
  $effect(() => {
    const value = restore;
    if (
      !view ||
      transition ||
      !value ||
      value.version === restoredVersion ||
      value.bookmark.markerId !== marker.id ||
      value.bookmark.imageId !== imageId
    )
      return;
    restoredVersion = value.version;
    const preferred = value.bookmark.mode ?? mode;
    const nextMode = modeFor(marker.translation, preferred);
    displayValue(marker.translation, nextMode, nextMode === preferred ? value.bookmark : undefined);
    if (value.bookmark.focusEditor !== false) view.focus();
    group = '';
  });
  $effect(() => {
    const editor = view,
      highlight = searchHighlight,
      editorMode = mode;
    if (!editor) return;
    editor.setProps({ decorations: (state) => searchDecorations(state, highlight, editorMode) });
    let current = true;
    void tick().then(() => {
      if (!current || editor !== view) return;
      editor.dom
        .querySelector(
          '.search-current-match, .search-current-insertion, .search-current-linebreak',
        )
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    return () => {
      current = false;
    };
  });
</script>

<div class="translation-editor">
  <div class="format-toolbar" aria-label="文字格式">
    {#if mode === 'visual'}
      {#each marks as mark, index}
        <button
          class:chosen={active.includes(mark)}
          aria-label={['加粗', '斜体', '删除线', '着重点'][index]}
          title={['加粗 (Ctrl/⌘+B)', '斜体 (Ctrl/⌘+I)', '删除线', '着重点'][index]}
          onpointerdown={(event) => event.preventDefault()}
          onclick={() => format(mark)}>{['B', 'I', 'S', 'Ȧ'][index]}</button
        >
      {/each}
      <button
        class="ruby-button"
        class:chosen={rubySelection?.mark !== undefined}
        aria-label="Ruby 注音"
        title="添加、编辑或删除注音"
        disabled={!rubySelection}
        onpointerdown={(event) => event.preventDefault()}
        onclick={openRuby}>注音</button
      >
    {/if}
    <button class="mode-switch" disabled={changingMode} onclick={switchMode}
      >{mode === 'visual' ? 'Typst 源码' : '可视编辑'}</button
    >
  </div>
  {#if rubyDraft}
    <form
      class="ruby-form"
      onsubmit={(event) => {
        event.preventDefault();
        saveRuby(rubyReading);
      }}
    >
      <input
        type="text"
        aria-label="注音"
        placeholder="输入注音"
        bind:this={rubyInput}
        bind:value={rubyReading}
        onkeydown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          closeRuby();
        }}
      />
      <button type="submit" disabled={!rubyReading.trim()}>应用</button>
      {#if rubyDraft.mark}
        <button type="button" onclick={() => saveRuby(null)}>移除注音</button>
      {/if}
      <button type="button" onclick={closeRuby}>取消</button>
    </form>
  {/if}
  {#if modeMessage}
    <div class="raw-notice" role="status">{modeMessage}</div>
  {:else if marker.translation.raw}
    <div class="raw-notice">保留了 LabelPlus 原文。编辑后将按当前内容重新编码。</div>
  {/if}
  <div class="editor-content" class:source-mode={mode === 'source'} bind:this={element}></div>
</div>

<style>
  .format-toolbar > .mode-switch,
  .format-toolbar > .ruby-button {
    width: auto;
    padding-inline: 6px;
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
  }
  .mode-switch {
    margin-left: auto;
  }
  .ruby-form {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
    border-bottom: 1px solid var(--line);
  }
  .ruby-form input {
    flex: 1;
    min-width: 0;
    padding: 3px 5px;
    font-size: 12px;
  }
  .ruby-form button {
    padding-inline: 4px;
    font-size: 12px;
    white-space: nowrap;
  }
  .source-mode :global(.ProseMirror) {
    font-family: ui-monospace, Consolas, monospace;
    font-size: 13px;
    tab-size: 2;
  }
  .editor-content :global(ruby) {
    ruby-position: over;
  }
  .editor-content :global(rt) {
    font-size: 0.65em;
    user-select: none;
    pointer-events: none;
  }
  .editor-content :global(.search-current-match) {
    background: color-mix(in srgb, var(--accent) 28%, transparent);
    box-shadow: 0 0 0 1px var(--accent);
    border-radius: 2px;
  }
  .editor-content :global(.search-current-insertion) {
    border-left: 2px solid var(--accent);
    margin-left: -1px;
    pointer-events: none;
  }
  .editor-content :global(.search-current-linebreak) {
    color: var(--accent-deep);
    background: var(--accent-soft);
    user-select: none;
    pointer-events: none;
  }
</style>
