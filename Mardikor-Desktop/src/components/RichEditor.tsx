import { allMarkdownFeatures, markdownFeatures } from "../../shared/markdown-features";
import { preserveRichSource, richExtensionSource, richFootnoteNumbers, richSourceExtensions } from "../services/rich-extension-source";
import { t } from "../../shared/i18n";
import { keyboardComposing } from "../../shared/shortcuts";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, SelectionBookmark } from "@tiptap/pm/state";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { editorExtensions } from "../services/rich-markdown";
import { chapterHeadingNumberer } from "../../shared/heading-numbering";
import type { MdkSettings } from "../../shared/mdk";
import { clientHeadingTypography, styleDeclarations } from "../../shared/v2-typography";
import type { DocumentPages, EditPageWindow } from "../services/document-pages";
import { richSectionHistory } from "../services/rich-section-history";
import {
  loadRichPages,
  replaceRichBlocks,
  richPageChanges,
  richPageParts,
  RichPages,
  type RichPage,
  type RichPageChange,
} from "../services/rich-pages";
export { editorExtensions } from "../services/rich-markdown";
export { RichToolbar } from "./RichToolbar";
export { richDropDraft } from "../services/rich-markdown";

export type RichSectionView = {
  content: string;
  pagination?: DocumentPages;
  window?: EditPageWindow;
  page?: number;
};

export interface RichSectionHandle {
  move: (before: string, next: RichSectionView) => boolean;
}

export function richWindowPages({
  content,
  pagination,
  window,
}: RichSectionView) {
  if (!pagination || !window) return undefined;
  return pagination.pages
    .slice(window.first, window.last + 1)
    .map((entry, offset) => {
      const index = window.first + offset;
      return {
        index,
        text: content.slice(entry.start, pagination.pages[index + 1]?.start),
        final: index === pagination.pages.length - 1,
      };
    });
}

function syncRichDocument(editor: Editor, markdown: string, selection?: SelectionBookmark) {
  const parsed = editor.schema.nodeFromJSON(editor.markdown!.parse(markdown));
  const desired = editor.schema.topNodeType.createAndFill(null, parsed.content);
  if (!desired) return;
  const transaction = editor.state.tr;
  replaceRichBlocks(transaction, 0, transaction.doc.content, desired.content);
  if (selection) transaction.setSelection(selection.resolve(transaction.doc));
  if (transaction.docChanged || transaction.selectionSet)
    editor.view.dispatch(transaction.setMeta("preventUpdate", true).setMeta("addToHistory", false));
}

export function RichEditor({
  content,
  settings,
  revision,
  editable,
  onChange,
  onReady,
  resolveResource,
  chapterPosition,
  priorHeadingLevels,
  reservedSections,
  pageWindow,
  documentView,
  onSectionChange,
  onShortcut,
  sectionRef,
  standalone,
  editExtension,
  replaceExtension,
  openFootnote,
}: {
  content: string;
  settings: MdkSettings;
  revision: number;
  editable: boolean;
  onChange: (value: string) => string | void;
  onReady: (editor: Editor | null) => void;
  resolveResource: (src: string) => Promise<string>;
  chapterPosition?: string;
  priorHeadingLevels?: number[];
  reservedSections?: ReadonlySet<string>;
  documentView: RichSectionView;
  onSectionChange: (view: RichSectionView) => void;
  onShortcut: (event: KeyboardEvent) => boolean;
  sectionRef: Ref<RichSectionHandle>;
  standalone?: boolean;
  editExtension: (position: number, source: string) => void;
  replaceExtension: (position: number, source: string, value: string) => boolean;
  openFootnote: (label: string) => void;
  pageWindow?: {
    pages: RichPage[];
    update: (changes: RichPageChange[]) =>
      | {
          content: string;
          pagination: DocumentPages;
          applied: RichPageChange[];
        }
      | undefined;
    expand: (direction: -1 | 1) => void;
  };
}) {
  const features = settings.markdownFeatures ?? (standalone ? allMarkdownFeatures : undefined);
  const footnotes = useMemo(
    () => documentView.pagination
      ? documentView.pagination.footnoteNumbers ?? {}
      : richFootnoteNumbers(documentView.content, features),
    [documentView.content, documentView.pagination, features],
  );
  const noteKey = JSON.stringify(footnotes);
  const tools = useRef({ settings, features, editExtension, replaceExtension, footnotes, openFootnote });
  tools.current = { settings, features, editExtension, replaceExtension, footnotes, openFootnote };
  const parseContent = (source: string) => richExtensionSource(source, tools.current.features).replace(/^\ufeff/, "");
  const changeRef = useRef(onChange);
  const shortcut = useRef(onShortcut);
  shortcut.current = onShortcut;
  const editorText = useRef("");
  const featureKey = [...new Set(features)].sort().join("\0");
  const loadedFeatures = useRef(featureKey);
  const pagesRef = useRef(pageWindow);
  pagesRef.current = pageWindow;
  const loadedPages = useRef(new Map<number, string>());
  const lastState = useRef<EditorState>(undefined);
  const previousState = useRef<EditorState>(undefined);
  const currentView = useRef(documentView);
  const accepted = useRef(documentView.content);
  currentView.current = documentView;
  const sectionChange = useRef(onSectionChange);
  sectionChange.current = onSectionChange;
  const [sectionHistory] = useState(() =>
    richSectionHistory(
      () => ({
        view: currentView.current,
        loaded: new Map(loadedPages.current),
      }),
      ({ view, loaded }) => {
        accepted.current = view.content;
        currentView.current = view;
        editorText.current = view.content;
        loadedPages.current = loaded;
        sectionChange.current(view);
      },
    ),
  );
  changeRef.current = onChange;
  const resolveRef = useRef(resolveResource);
  resolveRef.current = resolveResource;
  const [extensions] = useState(() => [
    ...editorExtensions((src) => resolveRef.current(src), !!pageWindow, true,
      () => !!tools.current.features?.includes(markdownFeatures.headings)),
    ...richSourceExtensions(
      () => tools.current.settings,
      () => tools.current.features,
      (position, source) => tools.current.editExtension(position, source),
      (position, source, value) => tools.current.replaceExtension(position, source, value),
      (source) => resolveRef.current(source),
      () => tools.current.footnotes,
      (label) => tools.current.openFootnote(label),
    ),
    sectionHistory.extension,
    ...(pageWindow ? [RichPages] : []),
  ]);
  const editor = useEditor({
    extensions,
    shouldRerenderOnTransaction: false,
    content: "",
    contentType: "markdown",
    editable,
    editorProps: {
      handleDOMEvents: {
        keydown: (view, event) => view.composing || keyboardComposing(event),
      },
      handleKeyDown: (_view, event) => shortcut.current(event),
      attributes: {
        class: "document-body",
        spellcheck: "false",
        "aria-label": t("正文编辑器"),
      },
    },
    onTransaction: ({ editor }) => {
      previousState.current = lastState.current;
      lastState.current = editor.state;
    },
    onUpdate: ({ editor, transaction }) => {
      if (!isHistoryTransaction(transaction)) sectionHistory.branch();
      if (pagesRef.current) {
        if (!previousState.current) return;
        const changes = richPageChanges(
          editor,
          previousState.current,
          editor.state.doc,
          richPageParts(editor.state),
          tools.current.features?.length ? loadedPages.current : undefined,
        );
        const next = changes.length
          ? pagesRef.current.update(changes)
          : undefined;
        if (next) {
          accepted.current = next.content;
          currentView.current = {
            ...currentView.current,
            content: next.content,
            pagination: next.pagination,
          };
          for (const change of next.applied)
            loadedPages.current.set(change.index, change.text);
        }
        return;
      }
      const bom = editorText.current.startsWith("\ufeff") ? "\ufeff" : "";
      let markdown = bom + editor.getMarkdown();
      const before = previousState.current?.doc;
      if (tools.current.features?.length && before) {
        const patched = preserveRichSource(editor, editorText.current, before, editor.state.doc);
        if (patched === undefined && /\ue000MDK-SOURCE:/.test(parseContent(editorText.current))) {
          syncRichDocument(editor, parseContent(editorText.current), previousState.current?.selection.getBookmark());
          return;
        }
        markdown = patched ?? markdown;
      }
      editorText.current = changeRef.current(markdown) ?? markdown;
      accepted.current = editorText.current;
      currentView.current = { content: editorText.current };
    },
  });
  useImperativeHandle(
    sectionRef,
    () => ({
      move(before, next) {
        if (
          !editor?.isEditable ||
          editor.view.composing ||
          accepted.current !== before
        )
          return false;
        const pages = richWindowPages(next);
        if (!!pages !== !!pagesRef.current) return false;
        sectionHistory.record(editor);
        if (pages) {
          loadRichPages(editor, pages, loadedPages.current, parseContent);
          loadedPages.current = new Map(
            pages.map(({ index, text }) => [index, text]),
          );
        } else {
          syncRichDocument(editor, parseContent(next.content));
        }
        accepted.current = editorText.current = next.content;
        currentView.current = next;
        sectionChange.current(next);
        return true;
      },
    }),
    [editor, sectionHistory],
  );
  useLayoutEffect(() => {
    if (accepted.current !== documentView.content) {
      // An edit from another pane invalidates full-source checkpoints here.
      sectionHistory.clear();
      accepted.current = documentView.content;
    }
  }, [documentView.content, sectionHistory]);
  useLayoutEffect(() => {
    const pages = pagesRef.current?.pages;
    if (!editor || !pages?.length) return;
    const loaded = loadedFeatures.current === featureKey ? loadedPages.current : new Map<number, string>();
    loadedFeatures.current = featureKey;
    if (
      loaded.size === pages.length &&
      pages.every(({ index, text }) => loaded.get(index) === text)
    )
      return;
    loadRichPages(editor, pages, loaded, parseContent);
    loadedPages.current = new Map(
      pages.map(({ index, text }) => [index, text]),
    );
  }, [editor, revision, pageWindow?.pages, featureKey]);
  useEffect(() => {
    if (!editor || !pagesRef.current) return;
    let frame = 0;
    function expand() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!editor || !editor.view.hasFocus() || editor.view.composing) return;
        const { from, to, empty } = editor.state.selection;
        const size = editor.state.doc.content.size;
        if (!empty) return;
        if (to > size - 160) pagesRef.current?.expand(1);
        else if (from < 160) pagesRef.current?.expand(-1);
      });
    }
    editor.on("selectionUpdate", expand);
    editor.on("focus", expand);
    editor.view.dom.addEventListener("compositionend", expand);
    return () => {
      cancelAnimationFrame(frame);
      editor.off("selectionUpdate", expand);
      editor.off("focus", expand);
      editor.view.dom.removeEventListener("compositionend", expand);
    };
  }, [editor]);
  useEffect(() => {
    if (!editor) return;
    const headingStyles = settings.v2
      ? Array.from({ length: 6 }, (_, level) =>
          styleDeclarations(clientHeadingTypography(settings, level + 1)),
        )
      : [];
    let previous: ProseMirrorNode | undefined;
    let decorations = DecorationSet.empty;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        decorations: chapterPosition || headingStyles.some(Boolean)
          ? ({ doc }) => {
              if (doc === previous) return decorations;
              previous = doc;
              const number = chapterPosition
                ? chapterHeadingNumberer(chapterPosition, reservedSections)
                : undefined;
              for (const level of priorHeadingLevels ?? []) number?.(level);
              const headings: Decoration[] = [];
              doc.descendants((node, position) => {
                if (node.type.name !== "heading") return !node.isTextblock;
                const headingNumber = number?.(node.attrs.level);
                const style = headingStyles[node.attrs.level - 1];
                if (headingNumber !== undefined || style) {
                  const attributes: Record<string, string> = {};
                  if (headingNumber !== undefined)
                    attributes["data-heading-number"] = headingNumber;
                  if (style) attributes.style = style;
                  headings.push(Decoration.node(position, position + node.nodeSize, attributes));
                }
                return false;
              });
              return (decorations = DecorationSet.create(doc, headings));
            }
          : undefined,
      },
    });
  }, [editor, settings, chapterPosition, reservedSections, priorHeadingLevels]);
  useEffect(() => {
    if (editor) {
      editor.setEditable(editable, false);
      editor.view.dom.setAttribute("aria-readonly", String(!editable));
    }
  }, [editor, editable]);
  useEffect(() => {
    if (editor && !pagesRef.current && (editorText.current !== content || loadedFeatures.current !== featureKey)) {
      loadedFeatures.current = featureKey;
      syncRichDocument(editor, parseContent(content));
      editorText.current = content;
    }
    // Shared buffers update sibling groups; local typing preserves the selection.
  }, [editor, revision, content, featureKey]);
  useLayoutEffect(() => {
    editor?.view.dom.querySelectorAll(".rich-extension-block, .rich-extension-inline").forEach((node) =>
      node.dispatchEvent(new Event("mdk-footnotes-change")),
    );
  }, [editor, noteKey]);
  useEffect(() => {
    onReady(editor);
    return () => onReady(null);
  }, [editor, onReady]);
  return <EditorContent editor={editor} />;
}
