import { t } from "./i18n";
import type { EntryPositionUpdate, MdkEntry, OutlineNodeUpdate, ProjectFile } from "./mdk";
import { comparePosition } from "./outline";
import { MAX_ORDER, MAX_OUTLINE_DEPTH } from "./mdk-v2";

export interface OutlineNode {
  position: string;
  entry?: MdkEntry;
  children: OutlineNode[];
}
export type DropPlacement = "before" | "inside" | "after";

type Siblings = Map<string | null, MdkEntry[]>;
const outlineIndexes = new WeakMap<MdkEntry[], {
  byId: Map<string, MdkEntry>;
  children: Siblings;
}>();

// Validated v2 entries arrive in display order. Views and moves share the
// index for each immutable version of that list.
function outlineIndex(entries: MdkEntry[]) {
  const cached = outlineIndexes.get(entries);
  if (cached) return cached;
  const byId = new Map<string, MdkEntry>(), children: Siblings = new Map();
  for (const entry of entries) {
    byId.set(entry.id, entry);
    const parent = entry.parent ?? null;
    const siblings = children.get(parent) ?? [];
    siblings.push(entry);
    children.set(parent, siblings);
  }
  const index = { byId, children };
  outlineIndexes.set(entries, index);
  return index;
}

export function buildNodeOutline(entries: MdkEntry[]): OutlineNode[] {
  if (entries.some(({ order }) => order === undefined)) return buildOutline(entries);
  const { children } = outlineIndex(entries);
  const build = (parent: string | null): OutlineNode[] =>
    (children.get(parent) ?? []).map((entry) => ({
      position: entry.position, entry, children: build(entry.id),
    }));
  return build(null);
}

function positionedEntries(children: Siblings): MdkEntry[] {
  const entries: MdkEntry[] = [];
  function visit(parent: string | null, prefix: string) {
    (children.get(parent) ?? []).forEach((entry, index) => {
      const position = prefix + (index + 1);
      entries.push(entry.position === position ? entry : { ...entry, position });
      visit(entry.id, position + ".");
    });
  }
  visit(null, "");
  return entries;
}

function spaceOrders(siblings: MdkEntry[]) {
  const step = Math.max(1, Math.min(1024, Math.floor(MAX_ORDER / (siblings.length + 1))));
  return siblings.map((entry, index) => ({ ...entry, order: (index + 1) * step }));
}

export function moveOutlineNode(
  entries: MdkEntry[], id: string, parent: string | null, before: string | null,
): MdkEntry[] {
  const { byId, children } = outlineIndex(entries);
  const source = byId.get(id);
  const neighbour = before === null ? undefined : byId.get(before);
  const target = parent === null ? undefined : byId.get(parent);
  if (!source || (parent !== null && !target) ||
      (before !== null && (!neighbour || (neighbour.parent ?? null) !== parent)))
    throw new Error(t("目录项不存在。"));
  if (before === id) return entries;
  for (let ancestor = target; ancestor; ancestor = byId.get(ancestor.parent ?? ""))
    if (ancestor.id === id) throw new Error(t("不能将文稿移入自身或其子目录。"));
  function height(node: string): number {
    let result = 1;
    for (const child of children.get(node) ?? [])
      result = Math.max(result, 1 + height(child.id));
    return result;
  }
  if ((target?.position.split(".").length ?? 0) + height(id) > MAX_OUTLINE_DEPTH)
    throw new Error(t("目录超过实现支持的 128 层。"));

  const origin = source.parent ?? null;
  const oldSiblings = children.get(origin)!;
  const oldIndex = oldSiblings.indexOf(source);
  if (origin === parent && (oldSiblings[oldIndex + 1]?.id ?? null) === before)
    return entries;
  const remaining = oldSiblings.filter((entry) => entry.id !== id);
  const destination = origin === parent ? remaining : [...(children.get(parent) ?? [])];
  const index = neighbour ? destination.indexOf(neighbour) : destination.length;
  const lower = destination[index - 1]?.order ?? 0;
  const upper = destination[index]?.order ?? MAX_ORDER + 1;
  const order = index === destination.length
    ? lower + Math.min(1024, upper - lower - 1)
    : Math.floor((lower + upper) / 2);
  destination.splice(index, 0, { ...source, parent: parent ?? undefined, order });
  const next = new Map(children);
  if (origin !== parent) next.set(origin, remaining);
  next.set(parent, order > lower ? destination : spaceOrders(destination));
  return positionedEntries(next);
}

export function adjustOutlineNode(
  entries: MdkEntry[], id: string, action: "up" | "down" | "indent" | "outdent",
) {
  const { byId, children } = outlineIndex(entries);
  const node = byId.get(id);
  if (!node) throw new Error(t("目录项不存在。"));
  const parent = node.parent ?? null;
  const siblings = children.get(parent)!;
  const index = siblings.indexOf(node);
  if (action === "up") return index ? moveOutlineNode(entries, id, parent, siblings[index - 1].id) : entries;
  if (action === "down") return index + 1 < siblings.length ? moveOutlineNode(entries, id, parent, siblings[index + 2]?.id ?? null) : entries;
  if (action === "indent") return index ? moveOutlineNode(entries, id, siblings[index - 1].id, null) : entries;
  if (parent === null) return entries;
  const previousParent = byId.get(parent)!;
  const grandparent = previousParent.parent ?? null;
  const group = children.get(grandparent)!;
  return moveOutlineNode(entries, id, grandparent, group[group.indexOf(previousParent) + 1]?.id ?? null);
}

export function changedOutlineNodes(saved: MdkEntry[], entries: MdkEntry[]): OutlineNodeUpdate[] {
  const { byId } = outlineIndex(saved);
  return entries.flatMap(({ id, parent, order }) => {
    const previous = byId.get(id);
    return order !== previous?.order || parent !== previous?.parent
      ? [{ id, parent: parent ?? null, order: order! }]
      : [];
  });
}

// Recovery snapshots retain the displayed positions for all IDs, including
// drafts written by older versions. Other windows may have added or removed
// nodes. Keep remaining IDs and attach them to their nearest surviving parent.
export function recoverOutline(entries: MdkEntry[], updates: EntryPositionUpdate[]) {
  const original = outlineIndex(entries).byId;
  const positions = new Map(updates.map(({ id, position }) => [id, position]));
  const ordered = entries.map((entry) => ({ ...entry, position: positions.get(entry.id) ?? entry.position }))
    .sort((a, b) => comparePosition(a.position, b.position));
  const byPosition = new Map<string, string>(), groups: Siblings = new Map();
  for (const entry of ordered) {
    if (positions.has(entry.id) || !byPosition.has(entry.position))
      byPosition.set(entry.position, entry.id);
    const segments = entry.position.split(".");
    let parent: string | null = null;
    while (segments.length > 1 && parent === null) {
      segments.pop();
      parent = byPosition.get(segments.join(".")) ?? null;
    }
    const children = groups.get(parent) ?? [];
    children.push({ ...entry, parent: parent ?? undefined });
    groups.set(parent, children);
  }
  for (const [parent, siblings] of groups) {
    let last = 0;
    const stable = siblings.every(({ id, order }) => {
      if ((original.get(id)?.parent ?? null) !== parent || order === undefined || order <= last) return false;
      last = order;
      return true;
    });
    if (!stable) groups.set(parent, spaceOrders(siblings));
  }
  return positionedEntries(groups);
}
export function buildOutline(entries: MdkEntry[]): OutlineNode[] {
  const roots: OutlineNode[] = [],
    nodes = new Map<string, OutlineNode>();
  for (const entry of [...entries].sort((a, b) =>
    comparePosition(a.position, b.position),
  )) {
    const parts = entry.position.split(".");
    let children = roots;
    for (let i = 1; i <= parts.length; i++) {
      const position = parts.slice(0, i).join(".");
      let node = nodes.get(position);
      if (!node) {
        node = { position, children: [] };
        nodes.set(position, node);
        children.push(node);
      }
      if (i === parts.length) node.entry = { ...entry };
      children = node.children;
    }
  }
  return roots;
}
export function serializeOutline(
  nodes: OutlineNode[],
  parent = "",
): MdkEntry[] {
  return nodes.flatMap((node, index) => {
    const position = parent ? `${parent}.${index + 1}` : String(index + 1);
    return [
      ...(node.entry ? [{ ...node.entry, position }] : []),
      ...serializeOutline(node.children, position),
    ];
  });
}

export function removeOutlineEntries(entries: MdkEntry[], ids: ReadonlySet<string>): MdkEntry[] {
  const remove = (nodes: OutlineNode[]): OutlineNode[] => nodes.flatMap((node) => {
    const children = remove(node.children);
    return node.entry && ids.has(node.entry.id) ? children : [{ ...node, children }];
  });
  return serializeOutline(remove(buildOutline(entries)));
}

export function removeOutline(entries: MdkEntry[], id: string): MdkEntry[] {
  return removeOutlineEntries(entries, new Set([id]));
}
export function moveOutline(
  entries: MdkEntry[],
  sourceId: string,
  targetPosition: string,
  placement: DropPlacement,
): MdkEntry[] {
  const roots = buildOutline(entries);
  const locate = (
    nodes: OutlineNode[],
    predicate: (node: OutlineNode) => boolean,
    parent?: OutlineNode,
  ):
    | { node: OutlineNode; siblings: OutlineNode[]; parent?: OutlineNode }
    | undefined => {
    for (const node of nodes) {
      if (predicate(node)) return { node, siblings: nodes, parent };
      const found = locate(node.children, predicate, node);
      if (found) return found;
    }
  };
  const source = locate(roots, (n) => n.entry?.id === sourceId),
    target = locate(roots, (n) => n.position === targetPosition);
  if (!source || !target) throw new Error(t("目录项不存在。"));
  if (
    source.node === target.node ||
    target.node.position.startsWith(source.node.position + ".")
  )
    throw new Error(t("不能将文稿移入自身或其子目录。"));
  const height = (node: OutlineNode): number =>
    1 + Math.max(0, ...node.children.map(height));
  const depth =
    target.node.position.split(".").length + (placement === "inside" ? 1 : 0);
  if (depth + height(source.node) - 1 > MAX_OUTLINE_DEPTH)
    throw new Error(t("目录最多允许 6 层。"));
  source.siblings.splice(source.siblings.indexOf(source.node), 1);
  const destination =
    placement === "inside" ? target.node.children : target.siblings;
  const index =
    placement === "inside"
      ? destination.length
      : destination.indexOf(target.node) + (placement === "after" ? 1 : 0);
  destination.splice(index, 0, source.node);
  const prune = (nodes: OutlineNode[]): OutlineNode[] =>
    nodes
      .map((n) => ({ ...n, children: prune(n.children) }))
      .filter((n) => n.entry || n.children.length);
  return serializeOutline(prune(roots));
}
export function adjustOutline(
  entries: MdkEntry[],
  id: string,
  action: "up" | "down" | "indent" | "outdent",
): MdkEntry[] {
  const entry = entries.find((e) => e.id === id);
  if (!entry) throw new Error(t("目录项不存在。"));
  const parent = entry.position.split(".").slice(0, -1).join(".");
  const siblings = [...entries]
    .filter((e) => e.position.split(".").slice(0, -1).join(".") === parent)
    .sort((a, b) => comparePosition(a.position, b.position));
  const index = siblings.findIndex((e) => e.id === id);
  if (action === "outdent")
    return parent ? moveOutline(entries, id, parent, "after") : entries;
  const target = siblings[index + (action === "down" ? 1 : -1)];
  if (!target) return entries;
  return moveOutline(
    entries,
    id,
    target.position,
    action === "indent" ? "inside" : action === "down" ? "after" : "before",
  );
}

export function moveOutlineToIndex(
  entries: MdkEntry[],
  id: string,
  parentPosition: string | null,
  index: number,
): MdkEntry[] {
  const roots = buildOutline(entries);
  const find = (nodes: OutlineNode[]): OutlineNode | undefined => {
    for (const n of nodes) {
      if (n.position === parentPosition) return n;
      const found = find(n.children);
      if (found) return found;
    }
  };
  const siblings = parentPosition ? find(roots)?.children : roots;
  if (!siblings) throw new Error(t("父目录不存在。"));
  const oldIndex = siblings.findIndex((n) => n.entry?.id === id);
  const remaining = siblings.filter((n) => n.entry?.id !== id);
  const nextIndex = Math.max(
    0,
    index - (oldIndex >= 0 && oldIndex < index ? 1 : 0),
  );
  if (remaining[nextIndex])
    return moveOutline(entries, id, remaining[nextIndex].position, "before");
  if (parentPosition) return moveOutline(entries, id, parentPosition, "inside");
  return remaining.length
    ? moveOutline(
        entries,
        id,
        remaining[remaining.length - 1].position,
        "after",
      )
    : entries;
}

export interface FileNode {
  name: string;
  path: string;
  file?: ProjectFile;
  directory: boolean;
  children: FileNode[];
}
export function buildFileTree(files: ProjectFile[],mdx=false): FileNode[] {
  const roots: FileNode[] = [];
  for (const file of files) {
    const parts = file.path.replace(/\/$/, "").split("/");
    let children = roots;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join("/");
      let node = children.find((n) => n.path === path);
      if (!node) {
        node = {
          name,
          path,
          directory: index < parts.length - 1 || file.kind === "directory",
          children: [],
        };
        children.push(node);
      }
      if (index === parts.length - 1) node.file = file;
      children = node.children;
    });
  }
  const sort = (nodes: FileNode[]) => {
    nodes.sort(
      (a, b) =>
        Number(b.directory) - Number(a.directory) ||
        a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
    );
    nodes.forEach((n) => sort(n.children));
  };
  sort(roots);
  if(mdx){
    const rank=(node:FileNode)=>["markdown","mdx","resources","meta"].indexOf(node.name);
    roots.sort((a,b)=>(rank(a)<0?4:rank(a))-(rank(b)<0?4:rank(b)));
  }
  return roots;
}
