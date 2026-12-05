import { t } from "../../shared/i18n";
import {
  useEffect,
  useRef,
  forwardRef,
  useImperativeHandle,
} from "react";
import type { InsertionDraft } from "../../shared/resources";
import {
  lineStarts,
  lowerBound,
  searchPosition,
  type FindMatches,
  type SearchHit,
} from "../services/document-find";
import * as monaco from "monaco-editor/editor";
import "monaco-editor/features/register.all.js";
import "monaco-editor/languages/definitions/register.all.js";
import "monaco-editor/languages/features/json/register.js";
import { language as iniLanguage } from "monaco-editor/languages/definitions/ini/ini.js";
import EditorWorker from "monaco-editor/editor/editor.worker?worker&inline";
import JsonWorker from "monaco-editor/languages/features/json/json.worker?worker&inline";
import { sourceIssue } from "../../shared/source-diagnostics";
import type { SourceLocation } from "../../shared/mdk";
import type { ResolvedAppTheme } from "../../shared/desktop";

(
  globalThis as typeof globalThis & { MonacoEnvironment: monaco.Environment }
).MonacoEnvironment = {
  getWorker: (_moduleId, label) =>
    label === "json" ? new JsonWorker() : new EditorWorker(),
};
monaco.editor.defineTheme("mdk-light", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "comment", foreground: "6b7f9e" },
    { token: "number", foreground: "2563eb" },
    { token: "metatag", foreground: "315b9e" },
  ],
  colors: {
    "editor.background": "#ffffff",
    "editorCursor.foreground": "#2563eb",
    "editor.selectionBackground": "#dbeafe",
  },
});
monaco.editor.defineTheme("mdk-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [{ token: "comment", foreground: "a6a6a6" }],
  colors: {
    "editor.background": "#141414",
    "editor.foreground": "#d4d4d4",
    "editorCursor.foreground": "#d4d4d4",
    "editor.selectionBackground": "#383838",
    "editor.inactiveSelectionBackground": "#2a2a2a",
    "editor.lineHighlightBorder": "#2b2b2b",
  },
});
monaco.editor.defineTheme("mdk-warm", {
  base: "vs",
  inherit: true,
  rules: [{ token: "comment", foreground: "675748" }],
  colors: {
    "editor.background": "#f8f2e5",
    "editor.foreground": "#443a2d",
    "editorCursor.foreground": "#2563eb",
    "editor.selectionBackground": "#dbeafe",
  },
});
monaco.languages.register({ id: "toml", extensions: [".toml"] });
monaco.languages.setMonarchTokensProvider("toml", iniLanguage);
monaco.languages.setLanguageConfiguration("toml", {
  comments: { lineComment: "#" },
  brackets: [
    ["[", "]"],
    ["{", "}"],
  ],
  autoClosingPairs: [
    { open: "[", close: "]" },
    { open: "{", close: "}" },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
});
monaco.languages.registerCompletionItemProvider("toml", {
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = new monaco.Range(
      position.lineNumber,
      word.startColumn,
      position.lineNumber,
      word.endColumn,
    );
    const templates: Record<string, [string, string][]> = {
      "/mdk.toml": [
        ["format_version", "format_version = 2"],
        ["metadata", '[metadata]\ntitle = "${1:Title}"\nlanguage = "${2:en}"'],
      ],
      "/contents.toml": [
        [
          "documents",
          '[[documents]]\nid = "${1:body}"\npath = "markdown/${2:001.md}"',
        ],
        [
          "nodes",
          '[[nodes]]\nid = "${1:chapter}"\nkind = "document"\ndocument = "${2:body}"\norder = ${3:1}',
        ],
        [
          "group",
          '[[nodes]]\nid = "${1:group}"\nkind = "group"\ntitle = "${2:Group}"\norder = ${3:1}',
        ],
      ],
      "/settings.toml": [["body", "[body]\nfont_size = 16\nline_height = 1.7"]],
      "/publication.toml": [
        [
          "presets",
          '[[presets]]\nid = "${1:print}"\nformat = "pdf"\n\n[presets.pdf]\nlayout = "flow"\npage_width = 148\npage_height = 210',
        ],
      ],
    };
    return {
      suggestions: (templates[model.uri.path] ?? []).map(
        ([label, insertText]) => ({
          label,
          insertText,
          insertTextRules:
            monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          kind: monaco.languages.CompletionItemKind.Snippet,
          range,
        }),
      ),
    };
  },
});
function language(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const languages = monaco.languages.getLanguages();
  const exact = languages.find((entry) =>
    entry.filenames?.some((filename) => filename.toLowerCase() === name),
  );
  return (exact ?? languages.find((entry) => entry.extensions?.some((extension) =>
    name.endsWith(extension.toLowerCase()),
  )))?.id ?? "plaintext";
}

export interface SourceEditorHandle {
  insertMarkdown: (text: string) => void;
  focus: () => void;
  scrollTo: (ratio: number) => void;
  dropDraft: (x: number, y: number, marker: string) => InsertionDraft;
  applyValue: (content: string) => void;
  selectionOffsets: () => { start: number; end: number } | undefined;
  moveSection: (before: string, content: string) => boolean;
  firstVisibleLine: () => number;
}
export function ConflictDiff({
  path,
  disk,
  local,
  theme,
}: {
  path: string;
  disk: string;
  local: string;
  theme: ResolvedAppTheme;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const original = monaco.editor.createModel(disk, language(path));
    const modified = monaco.editor.createModel(local, language(path));
    const editor = monaco.editor.createDiffEditor(host.current!, {
      readOnly: true,
      originalEditable: false,
      automaticLayout: true,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      minimap: { enabled: false },
      maxComputationTime: 2000,
    });
    editor.setModel({ original, modified });
    return () => {
      editor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [path, disk, local]);
  useEffect(() => {
    monaco.editor.setTheme(`mdk-${theme}`);
  }, [theme]);
  return <div className="disk-diff" ref={host} />;
}
export interface SourceModelPool {
  id: string;
  models: Map<string, monaco.editor.ITextModel>;
}
const modelText = new WeakMap<
  monaco.editor.ITextModel,
  { version: number; value: string }
>();
const exactSectionVersions = new WeakMap<
  monaco.editor.ITextModel,
  Map<number, string>
>();
const movingSection = new WeakSet<monaco.editor.ITextModel>();
function readModel(model: monaco.editor.ITextModel) {
  const version = model.getVersionId();
  const cached = modelText.get(model);
  if (cached?.version === version) return cached.value;
  const value = exactSectionVersions.get(model)?.get(model.getAlternativeVersionId()) ??
    model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true);
  modelText.set(model, { version, value });
  return value;
}
// Monaco keeps a leading BOM in the model metadata, outside its visible columns.
function diagnosticRange(model: monaco.editor.ITextModel, location: SourceLocation) {
  const shift = location.line === 1 && readModel(model).startsWith("\uFEFF") ? 1 : 0;
  return model.validateRange(new monaco.Range(
    location.line, Math.max(1, location.column - shift),
    location.line, Math.max(1, location.endColumn - shift),
  ));
}
export const SourceEditor = forwardRef<
  SourceEditorHandle,
  {
    path: string;
    value: string;
    readOnly: boolean;
    theme: ResolvedAppTheme;
    zoom: number;
    largeDocument?: boolean;
    mdkV2Mode?: string;
    resumeCursor?: { line: number; column: number };
    onChange: (value: string) => void;
    onPosition: (line: number, column: number) => void;
    onScroll?: (ratio: number, firstLine: number) => void;
    onViewportReady?: () => void;
    reveal?: { path: string; line: number; key: number };
    diagnostic?: SourceLocation;
    findReveal?: SearchHit;
    findMatches?: FindMatches;
    modelPool?: SourceModelPool;
  }
>(function SourceEditor(
  {
    path,
    value,
    readOnly,
    theme,
    zoom,
    largeDocument,
    mdkV2Mode,
    resumeCursor,
    onChange,
    onPosition,
    onScroll,
    onViewportReady,
    reveal,
    diagnostic,
    findReveal,
    findMatches,
    modelPool,
  },
  ref,
) {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const models = useRef(
    modelPool?.models ?? new Map<string, monaco.editor.ITextModel>(),
  );
  const views = useRef(new Map<string, monaco.editor.ICodeEditorViewState>());
  function release(path: string, model: monaco.editor.ITextModel | null) {
    if (
      !model ||
      monaco.editor.getEditors().some((item) => item.getModel() === model)
    )
      return;
    if (models.current.get(path) === model) models.current.delete(path);
    if (!model.isDisposed()) model.dispose();
  }
  const selected = useRef("");
  const updating = useRef(false);
  const changingModel = useRef(false);
  const session = useRef(modelPool?.id ?? crypto.randomUUID());
  function insertMarkdown(
    text: string,
    range?: monaco.IRange,
    placeholder?: string,
  ) {
    const editor = instance.current,
      model = editor?.getModel();
    if (
      !editor ||
      !model ||
      editor.getOption(monaco.editor.EditorOption.readOnly)
    )
      return;
    const target = range ?? editor.getSelection()!;
    const offset = model.getOffsetAt({
      lineNumber: target.startLineNumber,
      column: target.startColumn,
    });
    editor.pushUndoStop();
    editor.executeEdits("markdown-command", [{ range: target, text }]);
    editor.pushUndoStop();
    const start = placeholder ? text.indexOf(placeholder) : -1;
    const from = model.getPositionAt(
      offset + (start >= 0 ? start : text.length),
    );
    const to = model.getPositionAt(
      offset + (start >= 0 ? start + placeholder!.length : text.length),
    );
    editor.setSelection(
      new monaco.Selection(
        from.lineNumber,
        from.column,
        to.lineNumber,
        to.column,
      ),
    );
    editor.revealPositionInCenterIfOutsideViewport(to);
    editor.focus();
  }
  const callbacks = useRef({
    onChange,
    onPosition,
    onScroll,
    onViewportReady,
    path,
    mdkV2Mode,
  });
  function editModel(
    editor: monaco.editor.IStandaloneCodeEditor,
    model: monaco.editor.ITextModel,
    content: string,
  ) {
    const eol = model.getEOL();
    const before = model.getValue();
    const text = content.startsWith("\ufeff") && readModel(model).startsWith("\ufeff")
      ? content.slice(1)
      : content;
    const next = text.replace(/\r\n|\r|\n/g, eol);
    if (before === next) return;
    let start = 0, tail = 0;
    while (start < Math.min(before.length, next.length) && before[start] === next[start]) start++;
    while (tail < Math.min(before.length, next.length) - start &&
      before[before.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    // A Monaco position cannot sit between CR and LF.
    if (before[start - 1] === "\r") start--;
    if (before[before.length - tail] === "\n" && eol === "\r\n") tail--;
    model.pushStackElement();
    model.pushEditOperations(
      editor.getSelections(),
      [{
        range: monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(before.length - tail)),
        text: next.slice(start, next.length - tail),
      }],
      () => null,
    );
    model.pushStackElement();
  }
  useImperativeHandle(
    ref,
    () => ({
      insertMarkdown,
      focus() {
        instance.current?.focus();
      },
      scrollTo(ratio) {
        const editor = instance.current;
        if (editor)
          editor.setScrollTop(
            Math.max(
              0,
              editor.getScrollHeight() - editor.getLayoutInfo().height,
            ) * ratio,
            monaco.editor.ScrollType.Immediate,
          );
      },
      firstVisibleLine() {
        return instance.current?.getVisibleRanges()[0]?.startLineNumber ?? 1;
      },
      dropDraft(x, y, marker) {
        const editor = instance.current,
          model = editor?.getModel();
        if (!editor || !model) throw new Error(t("源码编辑器尚未就绪。"));
        const point =
          editor.getTargetAtClientPoint(x, y)?.position ??
          editor.getPosition()!;
        const content = model.getValue(
            monaco.editor.EndOfLinePreference.TextDefined,
            true,
          ),
          offset =
            model.getOffsetAt(point) + (content.startsWith("\ufeff") ? 1 : 0);
        return {
          content:
            content.slice(0, offset) +
            "\n\n" +
            marker +
            "\n\n" +
            content.slice(offset),
          marker,
        };
      },
      selectionOffsets() {
        const editor = instance.current, model = editor?.getModel(), selection = editor?.getSelection();
        if (!model || !selection) return;
        const source = readModel(model);
        const starts = lineStarts(source);
        const bom = source.startsWith("\ufeff") && selection.startLineNumber === 1 ? 1 : 0;
        return {
          start: starts[selection.startLineNumber - 1] + selection.startColumn - 1 + bom,
          end: starts[selection.endLineNumber - 1] + selection.endColumn - 1 + (selection.endLineNumber === 1 ? bom : 0),
        };
      },
      applyValue(content) {
        const editor = instance.current,
          model = editor?.getModel();
        if (!editor || !model) return;
        // Authorized programmatic changes also run while the view is locked
        // during an atomic import or view switch. Edit the shared model so the
        // operation is retained on its undo stack even when the view is readonly.
        editModel(editor, model, content);
      },
      moveSection(before, content) {
        const editor = instance.current;
        const model = editor?.getModel();
        if (
          !editor || !model || editor.getOption(monaco.editor.EditorOption.readOnly) ||
          readModel(model) !== before
        ) return false;
        const remember = (value: string) => {
          // Monaco normalizes line endings internally. Keep the exact source at
          // the move's undo/redo boundaries for mixed and classic Mac files.
          if (value === model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)) return;
          let versions = exactSectionVersions.get(model);
          if (!versions) {
            versions = new Map();
            exactSectionVersions.set(model, versions);
          }
          versions.set(model.getAlternativeVersionId(), value);
        };
        remember(before);
        movingSection.add(model);
        try {
          editModel(editor, model, content);
          remember(content);
          modelText.set(model, { version: model.getVersionId(), value: content });
        } finally {
          movingSection.delete(model);
        }
        callbacks.current.onChange(content);
        return true;
      },
    }),
    [],
  );
  callbacks.current = {
    onChange,
    onPosition,
    onScroll,
    onViewportReady,
    path,
    mdkV2Mode,
  };
  useEffect(() => {
    const editor = monaco.editor.create(element.current!, {
      model: null,
      automaticLayout: true,
      fontSize: Math.round((14 * zoom) / 100),
      fontFamily: 'Consolas, "Cascadia Code", monospace',
      minimap: { enabled: false },
      lineNumbers: "on",
      folding: true,
      bracketPairColorization: { enabled: false },
      wordWrap: largeDocument ? "off" : "on",
      unicodeHighlight: { ambiguousCharacters: false },
      renderWhitespace: "selection",
      scrollBeyondLastLine: false,
      ariaLabel: t("源码编辑器"),
      // Monaco's forced screen reader mode sends entire visible lines to the
      // input surface. In auto mode it bounds that text unless a reader is active.
      accessibilitySupport: largeDocument ? "auto" : "on",
      readOnly: false,
      tabSize: 2,
      insertSpaces: true,
      contextmenu: true,
      padding: { top: 16, bottom: 16 },
      fixedOverflowWidgets: true,
    });
    instance.current = editor;
    const change = editor.onDidChangeModelContent(() => {
      if (updating.current) return;
      const model = editor.getModel();
      if (!model || movingSection.has(model)) return;
      callbacks.current.onChange(readModel(model));
    });
    const cursor = editor.onDidChangeCursorPosition((e) =>
      callbacks.current.onPosition(e.position.lineNumber, e.position.column),
    );
    const scroll = editor.onDidScrollChange((e) => {
      if (!e.scrollTopChanged || changingModel.current) return;
      const range = editor.getScrollHeight() - editor.getLayoutInfo().height;
      if (range > 0)
        callbacks.current.onScroll?.(
          editor.getScrollTop() / range,
          editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
        );
    });
    return () => {
      change.dispose();
      cursor.dispose();
      scroll.dispose();
      const model = editor.getModel();
      editor.dispose();
      instance.current = null;
      views.current.clear();
      release(selected.current, model);
      if (!modelPool) {
        models.current.forEach((model) => model.dispose());
        models.current.clear();
      }
    };
  }, []);
  useEffect(() => {
    monaco.editor.setTheme(`mdk-${theme}`);
  }, [theme]);
  useEffect(() => {
    const editor = instance.current;
    if (!editor || !path) return;
    if (selected.current !== path) {
      const previousPath = selected.current;
      const previousModel = editor.getModel();
      const previous = editor.saveViewState();
      if (previous) views.current.set(selected.current, previous);
      if (views.current.size > 32)
        views.current.delete(views.current.keys().next().value!);
      let model = models.current.get(path);
      if (!model) {
        model = monaco.editor.createModel(
          value,
          language(path),
          monaco.Uri.from({
            scheme: "mdk",
            authority: session.current,
            path: "/" + path,
          }),
        );
        models.current.set(path, model);
        model.onWillDispose(() => modelText.delete(model!));
        modelText.set(model, { version: model.getVersionId(), value });
      }
      selected.current = path;
      changingModel.current = true;
      editor.setModel(model);
      release(previousPath, previousModel);
      const view = views.current.get(path);
      if (view) editor.restoreViewState(view);
      const position = editor.getPosition();
      if (position)
        callbacks.current.onPosition(position.lineNumber, position.column);
      changingModel.current = false;
      callbacks.current.onViewportReady?.();
    }
    const model = editor.getModel();
    if (model && readModel(model) !== value) {
      // Loading or refreshing a model must never mark an untouched source dirty.
      // Monaco internally normalizes mixed line endings, while the saved buffer
      // retains the original bytes until an actual user edit.
      updating.current = true;
      try {
        exactSectionVersions.delete(model);
        model.setValue(value);
        modelText.set(model, { version: model.getVersionId(), value });
      } finally {
        updating.current = false;
      }
    }
    if (model) {
      const issue = sourceIssue(path, value, mdkV2Mode);
      const location = issue?.location;
      monaco.editor.setModelMarkers(model, "mdk", issue && location ? [{
        severity: monaco.MarkerSeverity.Error, message: issue.message,
        ...diagnosticRange(model, location),
      }] : []);
    }
  }, [path, value, mdkV2Mode]);
  useEffect(() => {
    const editor = instance.current;
    if (!editor || !resumeCursor) return;
    editor.setPosition({ lineNumber: resumeCursor.line, column: resumeCursor.column });
    editor.focus();
  }, [path, resumeCursor]);
  useEffect(() => {
    instance.current?.updateOptions({ readOnly });
    // The source view stays mounted while hidden. Lay it out immediately when
    // activated, before keyboard selection uses stale wrapped-line geometry.
    if (!readOnly) instance.current?.layout();
  }, [readOnly]);
  useEffect(() => {
    instance.current?.updateOptions({
      fontSize: Math.round((14 * zoom) / 100),
    });
  }, [zoom]);
  useEffect(() => {
    instance.current?.updateOptions({
      wordWrap: largeDocument ? "off" : "on",
      accessibilitySupport: largeDocument ? "auto" : "on",
    });
  }, [largeDocument]);
  useEffect(() => {
    if (!reveal || reveal.path !== path || !instance.current) return;
    const line = Math.min(
      reveal.line,
      instance.current.getModel()?.getLineCount() ?? 1,
    );
    instance.current.setPosition({ lineNumber: line, column: 1 });
    instance.current.revealLineInCenter(line);
    instance.current.focus();
  }, [reveal, path]);
  useEffect(() => {
    const editor = instance.current;
    const model = editor?.getModel();
    if (
      !editor ||
      !model ||
      findMatches?.document.path !== path ||
      findMatches.document.content !== value
    )
      return;
    const { offsets, length } = findMatches;
    const lines = lineStarts(value);
    const position = (offset: number) => {
      const line = lowerBound(lines.length, (index) => lines[index] > offset);
      const bom = line === 1 && value.charCodeAt(0) === 0xfeff ? 1 : 0;
      return { lineNumber: line, column: offset - lines[line - 1] - bom + 1 };
    };
    const marks = editor.createDecorationsCollection();
    let paintedFrom = -1,
      paintedTo = -1;
    function paint(from: number, to: number) {
      if (from === paintedFrom && to === paintedTo) return;
      paintedFrom = from;
      paintedTo = to;
      marks.set(
        offsets.slice(from, to).map((offset) => ({
          range: monaco.Range.fromPositions(
            position(offset),
            position(offset + length),
          ),
          options: { inlineClassName: "document-find-match" },
        })),
      );
    }
    let scroll: monaco.IDisposable | undefined;
    let layout: monaco.IDisposable | undefined;
    if (offsets.length > 4096) {
      const update = () => {
        if (editor.getModel() !== model) return;
        const visible = editor.getVisibleRanges();
        if (!visible.length) return;
        const start = lines[Math.max(0, visible[0].startLineNumber - 25)];
        const end = lines[visible.at(-1)!.endLineNumber + 24] ?? value.length;
        paint(
          lowerBound(
            offsets.length,
            (index) => offsets[index] + length > start,
          ),
          lowerBound(offsets.length, (index) => offsets[index] >= end),
        );
      };
      update();
      scroll = editor.onDidScrollChange(update);
      layout = editor.onDidLayoutChange(update);
    } else paint(0, offsets.length);
    return () => {
      scroll?.dispose();
      layout?.dispose();
      if (editor.getModel()) marks.clear();
    };
  }, [findMatches, path, value]);
  useEffect(() => {
    const editor = instance.current;
    const model = editor?.getModel();
    if (
      !editor ||
      !model ||
      findReveal?.path !== path ||
      findReveal.content !== value
    )
      return;
    const start = searchPosition(value, findReveal.start);
    const end = searchPosition(value, findReveal.end);
    const range = monaco.Range.fromPositions(start, end);
    const marks = editor.createDecorationsCollection([
      {
        range,
        options: { inlineClassName: "document-find-current" },
      },
    ]);
    const frame = requestAnimationFrame(() => {
      editor.layout();
      editor.revealRangeInCenter(range);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (editor.getModel()) marks.clear();
    };
  }, [findReveal, path, value]);
  useEffect(() => {
    const editor = instance.current;
    const model = editor?.getModel();
    if (!editor || !model || !diagnostic || diagnostic.path !== path) return;
    const range = diagnosticRange(model, diagnostic);
    const marks = editor.createDecorationsCollection([
      { range, options: { isWholeLine: true, className: "diagnostic-line", linesDecorationsClassName: "diagnostic-gutter" } },
      { range, options: { inlineClassName: "diagnostic-range" } },
    ]);
    const frame = requestAnimationFrame(() => {
      editor.layout();
      editor.setPosition(range.getStartPosition());
      editor.revealRangeInCenter(range);
      editor.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      if (editor.getModel()) marks.clear();
    };
  }, [diagnostic, path]);
  return <div className="monaco-source" ref={element} data-file={path} />;
});
