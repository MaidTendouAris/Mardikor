import { t } from "../../shared/i18n";
import { maxTableColumns, maxTableColumnWidth, type TableLayouts, type TableLayoutUpdate } from "../../shared/table-layout";

type LayoutAccess = (change?: TableLayoutUpdate) => Promise<TableLayouts>;

const tableSelector = ".mdk-table-container > table";
const minWidth = 32;

function tableKey(cells: HTMLTableCellElement[]) {
  const headings = cells.map((cell) => {
    const content = cell.cloneNode(true) as HTMLTableCellElement;
    for (const math of content.querySelectorAll(".katex"))
      math.replaceWith(math.querySelector("annotation")?.textContent ?? math.textContent ?? "");
    return (content.textContent ?? "").trim().replace(/\s+/g, " ");
  });
  let hash = 2166136261;
  for (const character of JSON.stringify(headings))
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  return (hash >>> 0).toString(36);
}

function applyWidths(table: HTMLTableElement, widths?: number[]) {
  let columns = table.querySelector<HTMLTableColElement>(":scope > colgroup[data-manual-columns]");
  if (!widths) {
    columns?.remove();
    table.removeAttribute("data-manual-columns");
    table.style.removeProperty("--mdk-manual-table-width");
    return;
  }
  if (!columns) {
    columns = document.createElement("colgroup");
    columns.dataset.manualColumns = "";
    table.prepend(columns);
  }
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (columns.childElementCount !== widths.length)
    columns.replaceChildren(...widths.map(() => document.createElement("col")));
  for (const [index, column] of Array.from(columns.children).entries())
    (column as HTMLTableColElement).style.width = widths[index] / total * 100 + "%";
  table.dataset.manualColumns = "";
  table.style.setProperty("--mdk-manual-table-width", total + "px");
}

function attachResizeControls(
  table: HTMLTableElement,
  cells: HTMLTableCellElement[],
  onChange: (widths: number[]) => void,
) {
  const container = table.parentElement!;
  const handles = document.createElement("div");
  handles.className = "table-column-handles";
  handles.contentEditable = "false";
  const scale = () => table.getBoundingClientRect().width / Math.max(1, table.offsetWidth) || 1;
  const measure = () => cells.map((cell) =>
    Math.max(1, Math.min(maxTableColumnWidth, Math.round(cell.getBoundingClientRect().width / scale()))));
  const existing = () => {
    const columns = table.querySelectorAll<HTMLTableColElement>(":scope > colgroup[data-manual-columns] > col");
    const total = parseFloat(table.style.getPropertyValue("--mdk-manual-table-width"));
    if (columns.length === cells.length && Number.isFinite(total))
      return Array.from(columns, (column) => Math.round(parseFloat(column.style.width) / 100 * total));
  };
  const resizeColumn = (widths: number[], index: number, delta: number) => {
    const next = widths.slice();
    next[index] = Math.max(minWidth, Math.min(maxTableColumnWidth, Math.round(widths[index] + delta)));
    return next;
  };
  let cancelDrag: (() => void) | undefined;
  for (const [index] of cells.entries()) {
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "table-column-handle";
    const label = t("调整第 {0} 列的宽度", index + 1);
    handle.ariaLabel = label;
    handle.title = label;
    handles.append(handle);
    handle.onpointerdown = (event) => {
      if (event.button !== 0 || cancelDrag) return;
      event.preventDefault();
      const pointer = event.pointerId;
      const start = event.clientX;
      const ratio = scale();
      const previous = existing();
      const widths = measure();
      if (!widths.every((width) => width > 1)) return;
      let next: number[] | undefined;
      const drag = (move: PointerEvent) => {
        if (move.pointerId !== pointer || move.clientX === start && !next) return;
        next = resizeColumn(widths, index, (move.clientX - start) / ratio);
        applyWidths(table, next);
        position();
      };
      const stop = (end?: PointerEvent) => {
        if (end && end.pointerId !== pointer) return;
        handle.onpointermove = null;
        handle.onpointerup = null;
        handle.onlostpointercapture = null;
        handle.onpointercancel = null;
        cancelDrag = undefined;
        if (!next) return;
        if (end?.type === "pointerup") onChange(next);
        else applyWidths(table, previous);
        position();
      };
      handle.setPointerCapture(pointer);
      cancelDrag = () => stop();
      handle.onpointermove = drag;
      handle.onpointerup = stop;
      handle.onpointercancel = stop;
      handle.onlostpointercapture = stop;
    };
    handle.onkeydown = (event) => {
      if (event.key === "Escape" && cancelDrag) {
        cancelDrag();
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        onChange(resizeColumn(measure(), index, event.key === "ArrowRight" ? 12 : -12));
      } else return;
      event.stopPropagation();
      event.preventDefault();
    };
  }
  function position() {
    const ratio = scale();
    const tableRect = table.getBoundingClientRect();
    const region = container.getBoundingClientRect();
    const left = (tableRect.left - region.left) / ratio + container.scrollLeft;
    const top = (tableRect.top - region.top) / ratio;
    const height = cells[0].getBoundingClientRect().height / ratio;
    handles.style.top = top + "px";
    handles.style.height = height + "px";
    cells.forEach((cell, index) => {
      const edge = left + (cell.getBoundingClientRect().right - tableRect.left) / ratio;
      const handle = handles.children[index] as HTMLElement;
      handle.style.left = edge + "px";
    });
  }
  container.append(handles);
  const observer = new ResizeObserver(position);
  observer.observe(table);
  for (const cell of cells) observer.observe(cell);
  position();
  return () => {
    observer.disconnect();
    cancelDrag?.();
    handles.remove();
  };
}

type MountedTable = {
  cells: HTMLTableCellElement[];
  editable: boolean;
  key: string;
  documentPath: string;
  stop?: () => void;
};

export function watchTableLayouts(root: HTMLElement, activePath: string, access: LayoutAccess) {
  const mounted = new Map<HTMLTableElement, MountedTable>();
  const changed: TableLayouts = Object.create(null);
  let saved: TableLayouts = {};
  let disposed = false;
  const widthsFor = (documentPath: string, key: string, columns: number) => {
    const widths = changed[documentPath]?.[key] ?? saved[documentPath]?.[key];
    return widths?.length === columns ? widths : undefined;
  };

  function scan() {
    const seen = new Map<Element, Map<string, number>>();
    for (const table of mounted.keys()) {
      if (root.contains(table)) continue;
      mounted.get(table)?.stop?.();
      mounted.delete(table);
    }
    const tables = root.querySelectorAll<HTMLTableElement>(tableSelector);
    for (const table of tables) {
      const cells = Array.from(table.rows[0]?.cells ?? []);
      const old = mounted.get(table);
      if (!cells.length || cells.length > maxTableColumns || cells.some((cell) => cell.colSpan !== 1)) {
        old?.stop?.();
        mounted.delete(table);
        if (old) applyWidths(table);
        continue;
      }
      const surface = table.closest(".document-body, .preview-body") ?? root;
      const documentPath = table.closest<HTMLElement>("[data-source-path]")?.dataset.sourcePath ?? activePath;
      const counts = seen.get(surface) ?? new Map<string, number>();
      seen.set(surface, counts);
      const signature = tableKey(cells);
      const occurrence = counts.get(signature) ?? 0;
      counts.set(signature, occurrence + 1);
      const key = signature + "-" + occurrence;
      const editable = surface.matches(".document-body[contenteditable=true]");
      if (old?.key === key && old.documentPath === documentPath && old.editable === editable &&
          old.cells.length === cells.length && old.cells.every((cell, index) => cells[index] === cell)) continue;
      old?.stop?.();
      applyWidths(table, widthsFor(documentPath, key, cells.length));
      const stop = editable ? attachResizeControls(table, cells, (widths) => {
        (changed[documentPath] ??= Object.create(null))[key] = widths;
        for (const [candidate, info] of mounted)
          if (info.documentPath === documentPath && info.key === key && info.cells.length === widths.length)
            applyWidths(candidate, widths);
        void access({ document: documentPath, table: key, widths }).catch(console.error);
      }) : undefined;
      mounted.set(table, { cells, editable, key, documentPath, stop });
    }
  }

  const observer = new MutationObserver((records) => {
    if (records.some(({ target, addedNodes, removedNodes, type }) => {
      const element = target instanceof Element ? target : target.parentElement;
      return type === "attributes" ? element?.matches(".document-body") :
        element?.closest("thead, tr:first-child") || element?.matches("tbody") ||
        [...addedNodes, ...removedNodes].some((node) => node instanceof Element &&
          (node.matches("table, .mdk-table-container") || node.querySelector(tableSelector)));
    })) scan();
  });
  observer.observe(root, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["contenteditable"],
  });
  scan();
  void access().then((layouts) => {
    if (disposed) return;
    saved = layouts;
    for (const [table, { documentPath, key, cells }] of mounted)
      applyWidths(table, widthsFor(documentPath, key, cells.length));
  }).catch(console.error);
  return () => {
    disposed = true;
    observer.disconnect();
    for (const [table, info] of mounted) {
      info.stop?.();
      applyWidths(table);
    }
  };
}
