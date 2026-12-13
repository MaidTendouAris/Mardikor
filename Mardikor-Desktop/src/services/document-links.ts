import type { MouseEvent } from "react";
import { t } from "../../shared/i18n";
import { resolveReference } from "../../shared/references";
import { desktop } from "./desktop";

export function findPreviewFragment(root: ParentNode, fragment: string) {
  let id = fragment;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    return undefined;
  }
  return Array.from(root.querySelectorAll<HTMLElement>("[id]")).find(
    (node) =>
      node.id === id ||
      node.dataset.fragment === id ||
      node.dataset.authorFragment === id ||
      node.dataset.legacyFragment === id ||
      node.id.endsWith(`-${id}`),
  );
}

export function scrollToFragment(root: ParentNode, fragment: string) {
  const target = findPreviewFragment(root, fragment);
  target?.scrollIntoView({ block: "start" });
  return !!target;
}

export function handlePreviewCodeClick(
  event: MouseEvent<HTMLElement>,
  onError: (error: string) => void,
) {
  const button = (event.target as Element).closest<HTMLButtonElement>("button[data-code-action]");
  const block = button?.closest<HTMLElement>(".preview-code-block");
  if (!button || !block) return false;
  event.preventDefault();
  if (button.dataset.codeAction === "wrap") {
    const wrap = block.dataset.wrap !== "true";
    block.dataset.wrap = String(wrap);
    button.setAttribute("aria-pressed", String(wrap));
  } else {
    const code = block.querySelector("pre > code");
    if (code)
      void desktop()
        .edit("copy-text", code.textContent ?? "")
        .then(
          () => {
            button.dataset.copied = "true";
            button.setAttribute("aria-label", t("已复制"));
            setTimeout(() => {
              delete button.dataset.copied;
              button.setAttribute("aria-label", t("复制"));
            }, 1500);
          },
          (error) => onError(String(error)),
        );
  }
  return true;
}

export function followPreviewLink(
  event: MouseEvent<HTMLElement>,
  source: string,
  standalone: boolean,
  openFile: (path: string, fragment?: string) => void,
  onError: (error: string) => void,
) {
  if (handlePreviewCodeClick(event, onError)) return;
  const anchor = (event.target as Element).closest<HTMLAnchorElement>("a");
  if (!anchor) return;
  event.preventDefault();
  const href = anchor.dataset.mdkLink ?? anchor.getAttribute("href") ?? "";
  if (!href || href === "#") return;
  const root = anchor.closest("article") ?? event.currentTarget;
  if (href.startsWith("#")) {
    findPreviewFragment(root, href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const target = resolveReference(source, href);
  if (target.kind === "external") {
    void desktop()
      .openExternal(target.url)
      .catch((error) => onError(String(error)));
  } else if (target.kind === "local" && target.path === source) {
    const fragment = target.suffix.split("#")[1];
    if (fragment)
      findPreviewFragment(root, fragment)?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (standalone && target.kind === "local" && /\.mdx?$/i.test(target.path)) {
    openFile(target.path, target.suffix.split("#")[1]);
  } else if (standalone) {
    void desktop()
      .openMarkdownLink(href)
      .catch((error) => onError(String(error)));
  } else if (target.kind === "local") {
    const hash = target.suffix.indexOf("#");
    const fragment = hash < 0 ? undefined : target.suffix.slice(hash + 1);
    openFile(target.path, fragment);
  }
}
