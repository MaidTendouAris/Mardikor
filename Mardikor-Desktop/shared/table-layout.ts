export type TableLayoutUpdate = { document: string; table: string; widths: number[] };
export type TableLayouts = Record<string, Record<string, number[]>>;

export const maxTableColumns = 1024;
export const maxTableColumnWidth = 10000;

export function isTableLayoutUpdate(value: unknown): value is TableLayoutUpdate {
  if (!value || typeof value !== "object") return false;
  const { document, table, widths } = value as TableLayoutUpdate;
  return typeof document === "string" && document.length > 0 && document.length <= 4096 &&
    typeof table === "string" && /^[a-z0-9]{1,7}-\d{1,6}$/.test(table) &&
    Array.isArray(widths) && widths.length > 0 && widths.length <= maxTableColumns &&
    widths.every((width) => Number.isInteger(width) && width > 0 && width <= maxTableColumnWidth);
}
