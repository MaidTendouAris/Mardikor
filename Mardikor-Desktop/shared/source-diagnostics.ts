import { parse as parseJson, type ParseError } from "jsonc-parser";
import { t } from "./i18n";
import type { ValidationIssue } from "./mdk";
import { inspectManifest, inspectOutline } from "./mdk-v2";
import { inspectV2Settings } from "./settings-v2";
import { inspectV2Publication } from "./publication-v2";
import { parseToml, validateSourceText } from "./schema";
import { fieldLocation, sourceLocation } from "./diagnostic-location";

export function sourceIssue(
  path: string,
  text: string,
  mode?: string,
  mdx = false,
): ValidationIssue | undefined {
  if (path !== "mimetype" && !/\.(toml|json)$/i.test(path)) return;
  try {
    if (
      mode &&
      [
        "mdk.toml",
        "contents.toml",
        "settings.toml",
        "publication.toml",
      ].includes(path)
    ) {
      if (text.startsWith("\uFEFF")) {
        return {
          path,
          code: "mdk.core.invalid",
          severity: "error",
          message: t("MDK v2 控制文件必须使用无 BOM 的 UTF-8。"),
          location: sourceLocation(path, text.split(/\r?\n/, 1)[0], 1, 1, 2),
        };
      }
      const raw = parseToml(text);
      if (path === "mdk.toml") inspectManifest(raw);
      else if (path === "contents.toml") inspectOutline(raw, mdx);
      else if (path === "settings.toml") {
        const problem = inspectV2Settings(raw, mode).problems[0];
        if (problem)
          return {
            ...problem,
            path,
            code: "mdk.settings.invalid",
            severity: "error",
            location: fieldLocation(path, text, problem.field),
          };
      } else {
        const report = inspectV2Publication(raw, {}, mode,mdx);
        const issue = [
          ...report.issues,
          ...report.presets.flatMap((preset) => preset.issues),
        ].find((item) => item.status === "fail");
        if (issue)
          return {
            ...issue,
            location: issue.field
              ? fieldLocation(path, text, issue.field)
              : undefined,
          };
      }
    } else validateSourceText(path, text);
  } catch (error) {
    const issue = error as Error & {
      line?: number;
      column?: number;
      field?: string;
      code?: string;
    };
    const message = issue.message;
    const lines = text.split(/\r\n|\n|\r/);
    let line = issue.line,
      column = issue.column ?? 1,
      length = 1;
    if (line === 1 && text.startsWith("\uFEFF") && /\.toml$/i.test(path)) column++;
    if (/\.json$/i.test(path)) {
      const errors: ParseError[] = [];
      parseJson(text, errors, {
        disallowComments: true,
        allowTrailingComma: false,
      });
      if (text.startsWith("\uFEFF")) {
        line = 1;
        column = 1;
      } else if (errors.length) {
        const prefix = text.slice(0, errors[0].offset).split(/\r\n|\n|\r/);
        line = prefix.length;
        column = prefix[prefix.length - 1].length + 1;
        length = errors[0].length;
      }
    }
    const location =
      line && lines[line - 1] !== undefined
        ? sourceLocation(path, lines[line - 1], line, column, column + length)
        : issue.field
          ? fieldLocation(path, text, issue.field)
          : path === "mimetype"
            ? sourceLocation(path, lines[0], 1)
            : undefined;
    return {
      path,
      field: issue.field,
      code: issue.code ?? "E_SOURCE_INVALID",
      message,
      severity: "error",
      location,
    };
  }
}
