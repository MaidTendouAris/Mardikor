import { t } from "../../shared/i18n";
import {
  createMarkdownParser,
  createMdkMarkdownParser,
} from "../../shared/markdown-parser";
import { explicitHeadingId, headingText, legacyHeadingAnchor, v2HeadingAnchors } from "../../shared/mdk-anchors";
import {
  applyV2Typography,
  bodyTypography,
  imageStyleMarkup,
  tableTypography,
} from "../../shared/v2-typography";
import { resolveReference } from "../../shared/references";
import { chapterHeadingNumberer } from "../../shared/heading-numbering";

import type { MdkSettings } from "./mdk";
import Token from "markdown-it/lib/token.mjs";
import type katex from "katex";
import type { KatexOptions } from "katex";
import type mathPlugin from "@vscode/markdown-it-katex";
import type { DocumentPages } from "./document-pages";

function createPreviewParser(
  containers: boolean,
  standalone = false,
  v2 = false,
) {
  const parser = v2
    ? createMdkMarkdownParser()
    : createMarkdownParser(containers, true, standalone);
  if (v2) parser.normalizeLink = (url) => url;
  parser.renderer.rules.mdk_heading_prefix = (tokens, index) =>
    "<span data-find-generated>" +
    parser.utils.escapeHtml(tokens[index].content) +
    "</span>";
  if (standalone) {
    const validate = parser.validateLink;
    parser.validateLink = (href) => /^file:\/\//i.test(href) || validate(href);
  }
  parser.renderer.rules.image = (tokens, index) => {
    const token = tokens[index],
      source = token.attrGet("src") ?? "",
      alt = parser.renderer.renderInlineAsText(
        token.children ?? [],
        parser.options,
        {},
      );
    const { attributes, caption } = imageStyleMarkup(
      token,
      alt,
      parser.utils.escapeHtml,
    );
    return (
      '<img data-mdk-ref="' +
      parser.utils.escapeHtml(source) +
      '" alt="' +
      parser.utils.escapeHtml(alt) +
      '"' +
      attributes +
      " />" +
      caption
    );
  };
  const link =
    parser.renderer.rules.link_open ??
    ((tokens, index, options, _env, renderer) =>
      renderer.renderToken(tokens, index, options));
  parser.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index],
      href = token.attrGet("href") ?? "";
    if (
      standalone ||
      resolveReference(env.sourcePath ?? "markdown/document.md", href).kind !==
        "unsafe"
    )
      token.attrSet("data-mdk-link", href);
    token.attrs = token.attrs?.filter(([key]) => key !== "href") ?? [];
    token.attrSet("href", "#");
    return link(tokens, index, options, env, renderer);
  };
  parser.renderer.rules.table_open = (tokens, index, options, _env, renderer) =>
    '<div class="mdk-table-container">' + renderer.renderToken(tokens, index, options);
  parser.renderer.rules.table_close = (tokens, index, options, _env, renderer) =>
    renderer.renderToken(tokens, index, options) + "</div>\n";
  for (const rule of ["fence", "code_block"] as const) {
    const render = parser.renderer.rules[rule]!;
    parser.renderer.rules[rule] = (...args) => {
      const escape = parser.utils.escapeHtml;
      const copy = escape(t("复制"));
      const wrap = escape(t("自动换行"));
      return '<div class="preview-code-block" data-wrap="false">' +
        '<div class="preview-code-tools" data-find-generated>' +
        '<button type="button" data-code-action="wrap" aria-pressed="false" title="' + wrap + '" aria-label="' + wrap + '"></button>' +
        '<button type="button" data-code-action="copy" title="' + copy + '" aria-label="' + copy + '"></button>' +
        "</div>" + render(...args) + "</div>\n";
    };
  }
  return parser;
}
const md = createPreviewParser(true),
  plain = createPreviewParser(false),
  mdkV2 = createPreviewParser(false, false, true),
  standaloneParser = createPreviewParser(true, true),
  standalonePlain = createPreviewParser(false, true);

export function mayContainMath(markdown: string) {
  return /\$[^\s$]|\$\$/.test(markdown);
}

let mathEnabled = false;
export function enablePreviewMath(
  module: typeof mathPlugin | { default: typeof mathPlugin },
  renderer: typeof katex,
) {
  if (mathEnabled) return;
  const plugin = typeof module === "function" ? module : module.default;
  const previewKatex = {
    ...renderer,
    renderToString(source: string, options?: KatexOptions) {
      // Chromium does not stretch the MathML equals operator. KaTeX's HTML
      // reserves the label width and draws the long relation with bundled SVG.
      const html = /\\(?:ce|pu|xlongequal)(?![a-zA-Z])/.test(source);
      return renderer.renderToString(
        source, html ? { ...options, output: "htmlAndMathml" } : options,
      );
    },
  };
  const options = {
    output: "mathml",
    trust: false,
    strict: "ignore",
    maxExpand: 100,
    maxSize: 20,
    throwOnError: false,
  } as const;
  for (const parser of [md, plain, standaloneParser, standalonePlain]) {
    parser.use(plugin, { ...options, katex: previewKatex });
    for (const rule of ["math_inline", "math_inline_block", "math_block"]) {
      const render = parser.renderer.rules[rule]!;
      parser.renderer.rules[rule] = (tokens, index, opts, env, renderer) => {
        env.mathCount = (env.mathCount ?? 0) + 1;
        const token = tokens[index];
        if (env.mathCount <= 500 && token.content.length <= 4000)
          return render(tokens, index, opts, env, renderer);
        return `<code>${parser.utils.escapeHtml(token.content)}</code>`;
      };
    }
  }
  for (const kind of ["math_inline", "math_block"]) {
    mdkV2.renderer.rules[kind] = (tokens, index, _opts, env) => {
      const token = tokens[index];
      try {
        env.mathCount = (env.mathCount ?? 0) + 1;
        if (env.mathCount > 500 || token.content.length > 4000) throw new Error("公式超过显示限额");
        const html = previewKatex.renderToString(token.content, { ...options, throwOnError: true, displayMode: kind === "math_block" });
        return kind === "math_block" ? `<p class="katex-block">${html}</p>` : html;
      } catch (error) {
        return `<code class="mdk-math-source" title="${mdkV2.utils.escapeHtml(String(error))}">${mdkV2.utils.escapeHtml(token.content)}</code>`;
      }
    };
  }
  mathEnabled = true;
}

export function renderOutlineMath(source: string, v2: boolean) {
  const parser = v2 ? mdkV2 : md;
  const token = new Token("math_inline", "math", 0);
  token.content = source;
  return parser.renderer.renderInline([token], parser.options, {});
}

export type PreviewContext = {
  headingOffset: number;
  headingAnchors?: (string | undefined)[];
  priorHeadingLevels: number[];
  continuedPage?: boolean;
  pageNumber?: number;
  references?: DocumentPages["references"];
  notes?: string;
  footnoteNumbers?: Record<string, number>;
  visualFootnotes?: Record<string, number>;
  literal?: boolean;
};

export function renderPreview(
  markdown: string,
  settings?: MdkSettings,
  position = "",
  mode = "00",
  prefix = "",
  sourcePath = "markdown/document.md",
  standalone = false,
  reservedSections?: ReadonlySet<string>,
  page?: PreviewContext,
  headingFragments = standalone,
  mapSource = false,
) {
  const isV2 = !standalone && !!settings?.v2;
  const parser = isV2
    ? mdkV2
    : standalone
      ? settings?.preview.render_containers === false
        ? standalonePlain
        : standaloneParser
      : settings?.preview.render_containers === false
        ? plain
        : md;
  if (page?.literal)
    return (
      '<pre class="preview-literal"' +
      (mapSource ? ' data-source-lines="0:-1"' : "") +
      ">" +
      parser.utils.escapeHtml(markdown) +
      "</pre>"
    );
  const env = {
    markdownFeatures: isV2 || standalone ? settings?.markdownFeatures : undefined,
    footnoteLabel: t("返回脚注引用"),
    sourcePath,
    docId:
      (prefix || "preview") +
      (page?.pageNumber === undefined ? "" : "page-" + page.pageNumber),
    references: page?.references && { ...page.references },
    continuedPage: page?.continuedPage,
    footnoteNumbers: page?.footnoteNumbers,
    visualFootnotes: page?.visualFootnotes,
    preserveNoteDefinitions: !!page?.visualFootnotes,
  };
  const tokens = parser.parse(
      markdown +
        (page?.notes && markdown.includes("[^") ? "\n\n" + page.notes : ""),
      env,
    ),
    headings: { level: number; title: string; id: string }[] = [];
  const anchors = isV2 || standalone ? v2HeadingAnchors(tokens) : undefined;
  if (isV2 && settings) applyV2Typography(tokens, settings);
  const numberHeading = chapterHeadingNumberer(position, reservedSections);
  for (const level of page?.priorHeadingLevels ?? []) numberHeading(level);
  let removedTitle = page?.priorHeadingLevels.includes(1) ?? false;
  let headingNumber = page?.headingOffset ?? 0;
  const legacyAnchor = legacyHeadingAnchor();
  if (mapSource) {
    for (const token of tokens)
      if (token.map && token.tag && token.type !== "inline" && !token.hidden)
        token.attrSet("data-source-lines", token.map.join(":"));
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== "heading_open") continue;
    const level = Number(token.tag.slice(1)),
      inline = tokens[index + 1],
      id = `${prefix}mdk-heading-${++headingNumber}`;
    token.attrSet("id", id);
    const authorId = explicitHeadingId(token);
    if (authorId) token.attrSet("data-author-fragment", authorId);
    if (standalone && headingFragments) token.attrSet("data-legacy-fragment", legacyAnchor(headingText(inline.children ?? [])));
    if (anchors)
      token.attrSet(
        "data-fragment",
        page?.headingAnchors?.[headingNumber - 1 - page.headingOffset] ??
          anchors.get(index) ??
          "",
      );
    else if (headingFragments) {
      const title = parser.renderer.renderInlineAsText(inline.children ?? [], parser.options, env);
      token.attrSet("data-fragment", legacyAnchor(title));
    }
    if (
      settings?.preview.show_title === false &&
      level === 1 &&
      !removedTitle
    ) {
      token.hidden = true;
      inline.hidden = true;
      inline.content = "";
      inline.children = [];
      tokens[index + 2].hidden = true;
      removedTitle = true;
      numberHeading(level);
      continue;
    }
    let title = headingText(inline.children ?? []);
    if (!isV2 && settings?.mode.book.chapter_numbering && mode === "01") {
      const prefix = numberHeading(level);
      const text = new Token(
        mapSource && prefix ? "mdk_heading_prefix" : "text",
        "",
        0,
      );
      text.content = prefix ? prefix + " " : "";
      inline.children?.unshift(text);
      title = text.content + title;
    }
    headings.push({ level, title, id });
  }
  const depth = mode === "01" ? (settings?.mode.book.toc_depth ?? 6) : 6;
  const toc =
    settings?.preview.show_toc &&
    headings.length &&
    (!page || headings.length <= 1000)
      ? t(
          '<nav class="preview-toc" aria-label="文稿目录"><strong>目录</strong>{0}</nav>',
          headings
            .filter((h) => h.level <= depth)
            .map(
              (h) =>
                `<a href="#${h.id}" style="padding-left:${(h.level - 1) * 12}px">${parser.utils.escapeHtml(h.title)}</a>`,
            )
            .join(""),
        )
      : "";
  if (tokens.length < 800 || page)
    return toc + parser.renderer.render(tokens, parser.options, env);
  // Split only between top-level blocks, after parsing the whole document.
  // References, lists, footnotes and heading anchors keep their original scope.
  const sections: string[] = [];
  let start = 0;
  for (let end = 0; end <= tokens.length; end++) {
    if (
      end === tokens.length ||
      (end - start >= 160 &&
        tokens[end].level === 0 &&
        tokens[end].nesting !== -1)
    ) {
      const part = tokens.slice(start, end);
      const html = parser.renderer.render(part, parser.options, env);
      sections.push('<div class="preview-section">' + html + "</div>");
      start = end;
    }
  }
  return toc + sections.join("");
}

export function settingsToCss(settings: MdkSettings) {
  const tableStyles = settings.v2 && tableTypography(settings);
  const note = {
    border: "#2563eb",
    background: "#eff6ff",
    text: "#1e3a8a",
  };
  const warning = {
    border: "#d97706",
    background: "#fffbeb",
    text: "#78350f",
  };
  const tip = {
    border: "#4f80d8",
    background: "#eff4fe",
    text: "#31548c",
  };

  return {
    ...(tableStyles && Object.fromEntries(
      (["table", "cell", "header"] as const).flatMap((part) =>
        Object.entries(tableStyles[part]).map(([property, value]) => [
          `--mdk-${part}-${property}`,
          value,
        ]),
      ),
    )),
    "--mdk-table-stripe":
      tableStyles && typeof tableStyles.stripe === "string" && tableStyles.stripe !== "none"
        ? tableStyles.stripe
        : "transparent",
    ...Object.fromEntries(
      Object.entries(bodyTypography(settings)).map(([property, value]) => [
        "--v2-" + property,
        value,
      ]),
    ),
    "--preview-font-family":
      settings.appearance.font_family === "system"
        ? '"Segoe UI", "Microsoft YaHei", sans-serif'
        : settings.v2 &&
            settings.appearance.font_family.startsWith("resources/")
          ? settings.v2.fontFamily
          : settings.appearance.font_family,
    "--preview-font-size": `${settings.appearance.font_size}px`,
    "--preview-line-height": String(settings.appearance.line_height),
    "--preview-paragraph-spacing": `${settings.appearance.paragraph_spacing}em`,
    "--preview-text": settings.colors.text,
    "--preview-bg": settings.colors.background,
    "--preview-link": settings.colors.link,
    "--preview-quote": settings.colors.quote,
    "--preview-width": `${settings.layout.page_width}px`,
    "--preview-margin-top": `${settings.layout.margin_top}px`,
    "--preview-margin-bottom": `${settings.layout.margin_bottom}px`,
    "--preview-margin-left": `${settings.layout.margin_left}px`,
    "--preview-margin-right": `${settings.layout.margin_right}px`,
    "--note-border": note.border,
    "--note-bg": note.background,
    "--note-text": note.text,
    "--warning-border": warning.border,
    "--warning-bg": warning.background,
    "--warning-text": warning.text,
    "--tip-border": tip.border,
    "--tip-bg": tip.background,
    "--tip-text": tip.text,
  } as Record<string, string>;
}
