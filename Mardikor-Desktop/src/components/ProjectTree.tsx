import { t } from "../../shared/i18n";
import { MAX_OUTLINE_DEPTH } from "../../shared/mdk-v2";
import { displayArchivePath } from "../../shared/schema";
import {
  canDeleteProjectPath,
  legacyModule,
  mdxFolders,
} from "../../shared/workspace";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Tree, type NodeRendererProps, type TreeApi } from "react-arborist";
import { useDragDropManager } from "react-dnd";
import {
  AlertTriangle,
  Atom,
  Blocks,
  BookOpen,
  ChevronDown,
  ChevronRight,
  File,
  FileCode,
  FileCode2,
  FileCog,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Palette,
  Puzzle,
} from "lucide-react";
import {
  buildFileTree,
  buildNodeOutline,
  type OutlineNode,
  type FileNode,
} from "../../shared/tree";
import {
  entryDisplayName,
  type MdkEntry,
  type ProjectFile,
} from "../../shared/mdk";
import { DocumentIcon } from "./DocumentIcon";
import {
  isFixedResourceFolder,
  isResourcePath,
  packagedResourceDragType,
  resourceCategories,
} from "../../shared/resources";

interface TreeItem {
  id: string;
  name: string;
  path?: string;
  position?: string;
  count?: number;
  entry?: MdkEntry;
  directory: boolean;
  exists?: boolean;
  children?: TreeItem[];
}
interface TreeActions {
  menu: (item: TreeItem, x: number, y: number) => void;
  upgrade?: () => void;
  mdx?: boolean;
  busy: boolean;
  resourceProject?: string;
  selection?: ReadonlyMap<string, { checked: boolean; mixed: boolean }>;
  toggleSelection?: (item: TreeItem) => void;
  findPaths?: ReadonlySet<string>;
  findPath?: string;
}
const Actions = createContext<TreeActions>({
  menu() {},
  busy: false,
});
function Row({ node, style, dragHandle }: NodeRendererProps<TreeItem>) {
  const actions = useContext(Actions),
    data = node.data;
  const children = !!data.children?.length;
  const selection = actions.selection?.get(data.id);
  const resource =
    actions.resourceProject &&
    data.exists &&
    !data.directory &&
    data.path?.startsWith("resources/")
      ? { project: actions.resourceProject, path: data.path }
      : undefined;
  const showMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    actions.menu(data, event.clientX, event.clientY);
  };
  const isSection = data.id.startsWith("section:");
  return (
    <div
      ref={resource ? undefined : dragHandle}
      style={style as CSSProperties}
      draggable={resource ? true : undefined}
      title={data.path && data.path !== data.name ? displayArchivePath(data.path) : undefined}
      className={`project-tree-row ${isSection ? "section-header" : ""} ${node.isSelected ? "selected" : ""} ${node.willReceiveDrop ? "drop-target" : ""}`}
      data-entry-id={data.entry?.id}
      data-path={data.path}
      data-find-match={
        data.path && actions.findPaths?.has(data.path) ? "" : undefined
      }
      data-find-current={
        data.path && data.path === actions.findPath ? "" : undefined
      }
      data-position={data.position}
      onClick={(event) => {
        if (actions.busy) return;
        if (selection) {
          actions.toggleSelection?.(data);
          return;
        }
        node.handleClick(event);
      }}
      onDoubleClick={() => {
        if (node.isInternal) node.toggle();
      }}
      onDragStart={
        resource
          ? (event) => {
              event.stopPropagation();
              event.dataTransfer.effectAllowed = "copy";
              event.dataTransfer.setData(
                packagedResourceDragType,
                JSON.stringify(resource),
              );
            }
          : undefined
      }
      onContextMenu={showMenu}
    >
      <button
        className="tree-expander"
        tabIndex={-1}
        aria-label={`${node.isOpen ? t("折叠") : t("展开")} ${displayArchivePath(data.name)}`}
        style={{
          visibility: children || data.directory ? "visible" : "hidden",
        }}
        onClick={(event) => {
          event.stopPropagation();
          node.toggle();
        }}
      >
        {node.isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {actions.selection && (
        <input
          type="checkbox"
          className="resource-select-checkbox"
          aria-label={t("选择文件 {0}", data.path)}
          checked={!!selection?.checked}
          ref={(input) => {
            if (input) input.indeterminate = !!selection?.mixed;
          }}
          disabled={actions.busy || !selection}
          onClick={(event) => event.stopPropagation()}
          onChange={() => actions.toggleSelection?.(data)}
        />
      )}
      {isSection ? (
        data.id === "section:read" ? (
          <BookOpen size={14} className="tree-section-icon" />
        ) : data.id === "section:parts" ? (
          <Puzzle size={14} className="tree-section-icon" />
        ) : data.id === "section:legacy" ? (
          <AlertTriangle size={14} className="tree-section-icon legacy" />
        ) : (
          <Blocks size={14} className="tree-section-icon" />
        )
      ) : data.directory ? (
        node.isOpen ? (
          <FolderOpen size={15} />
        ) : (
          <Folder size={15} />
        )
      ) : actions.mdx && data.path?.endsWith(".mdx") ? (
        <FileCode size={16} color="#14867e" />
      ) : actions.mdx && /\.[jt]sx$/.test(data.path ?? "") ? (
        <Atom size={16} color="#3698ba" />
      ) : actions.mdx && data.path?.endsWith(".css") ? (
        <Palette size={16} color="#9763c0" />
      ) : actions.mdx && /\.(?:[jt]s|mjs)$/.test(data.path ?? "") ? (
        <FileCode2 size={16} color="#407ed1" />
      ) : actions.mdx && /\.(toml|json)$/.test(data.path ?? "") ? (
        <FileCog size={16} />
      ) : /\.mdx?$/i.test(data.path ?? "") ? (
        <DocumentIcon mode="markdown" size={16} />
      ) : data.entry || /\.(toml|json)$/i.test(data.path ?? "") ? (
        <FileCode2 size={15} />
      ) : (
        <File size={15} />
      )}
      <span className="tree-item-name">{displayArchivePath(data.name)}</span>
      {data.id === "section:legacy" && actions.upgrade && (
        <button
          type="button"
          className="tree-section-action"
          disabled={actions.busy}
          onClick={(event) => {
            event.stopPropagation();
            actions.upgrade?.();
          }}
        >
          {t("迁移")}
        </button>
      )}
      {data.count !== undefined && <small className="tree-section-count">{data.count}</small>}
      {data.position && <small>{data.position}</small>}
      <button
        className="icon-button tree-item-menu"
        tabIndex={-1}
        aria-label={t(
          "操作 {0}",
          data.entry ? data.entry.path.split("/").pop() : data.name,
        )}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          event.preventDefault();
          event.stopPropagation();
          actions.menu(data, box.right - 160, box.bottom);
        }}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}
export type TreeAction =
  | "mdx-upgrade"
  | "mdx-component"
  | "mdx-script"
  | "mdx-style"
  | "mdx-move"
  | "mdx-fragment"
  | "mdx-folder"
  | "mdx-import"
  | "open-side"
  | "split-by-heading"
  | "child"
  | "group"
  | "index"
  | "rename"
  | "delete"
  | "delete-file"
  | "delete-document"
  | "up"
  | "down"
  | "indent"
  | "outdent"
  | "new-folder"
  | "import-files"
  | "import-folders"
  | "extract-resources"
  | "extract-file";
export const ProjectTree = memo(function ProjectTree({
  view,
  entries,
  files,
  selected,
  selectedEntryId,
  query,
  findPaths,
  findPath,
  busy,
  readOnly = false,
  mdxEnabled = false,
  legacy = false,
  standaloneMdx = false,
  onLocate,
  showResources = false,
  splitByHeading = false,
  resourceProject,
  fileSelection,
  onFileSelection,
  onExtractSelection,
  onDeleteSelection,
  onOpen,
  onMove,
  onAction,
}: {
  view: "outline" | "files";
  entries: MdkEntry[];
  files: ProjectFile[];
  selected: string;
  selectedEntryId?: string;
  query: string;
  findPaths?: ReadonlySet<string>;
  findPath?: string;
  busy: boolean;
  readOnly?: boolean;
  mdxEnabled?: boolean;
  legacy?: boolean;
  standaloneMdx?: boolean;
  onLocate?: () => void;
  showResources?: boolean;
  splitByHeading?: boolean;
  resourceProject?: string;
  fileSelection?: ReadonlySet<string>;
  onFileSelection?: (selection: Set<string>) => void;
  onExtractSelection?: (paths: string[]) => void;
  onDeleteSelection?: (paths: string[]) => void;
  onOpen: (path: string, entryId?: string) => void;
  onMove: (id: string, parent: string | null, before: string | null) => void;
  onAction: (action: TreeAction, path: string, entry?: MdkEntry) => void;
}) {
  const dndManager = useDragDropManager();
  const host = useRef<HTMLDivElement>(null),
    tree = useRef<TreeApi<TreeItem>>(null);
  const [height, setHeight] = useState(300);
  const [menu, setMenu] = useState<{
    item: TreeItem;
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver((entries) =>
      setHeight(Math.max(80, entries[0].contentRect.height)),
    );
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  const outlineData = useMemo(() => {
    if (view !== "outline") return [];
    const outline = (nodes: OutlineNode[]): TreeItem[] =>
      nodes.map((node) => ({
        id: node.entry?.id ?? "position:" + node.position,
        name: node.entry
          ? (entryDisplayName(node.entry) ??
            node.entry.path
              .split("/")
              .pop()!
              .replace(/\.mdx?$/, ""))
          : t("{0}（无文稿）", node.position),
        path: node.entry?.path || undefined,
        entry: node.entry,
        position: node.position,
        directory: node.entry?.kind === "group",
        children: outline(node.children),
      }));
    return outline(buildNodeOutline(entries));
  }, [view, entries]);
  const fileData = useMemo(() => {
    if (view !== "files" && !mdxEnabled) return [];
    const present = new Set(files.map(({ path }) => path));
    const physical = (nodes: FileNode[]): TreeItem[] =>
      nodes.map((node) => ({
        id: node.path,
        name: node.name,
        path: node.path,
        directory: node.directory,
        exists: present.has(node.path),
        ...(node.directory ? { children: physical(node.children) } : {}),
      }));
    const roots =
      showResources &&
      !files.some(
        ({ path, kind }) => path === "resources" && kind !== "directory",
      )
        ? [
            "resources",
            ...resourceCategories.map((kind) => "resources/" + kind),
          ]
            .filter((path) => !present.has(path))
            .map((path): ProjectFile => ({
              path,
              kind: "directory",
              bytes: 0,
              is_text: false,
            }))
        : [];
    if (mdxEnabled && !standaloneMdx)
      for (const path of mdxFolders)
        if (!present.has(path))
          roots.push({ path, kind: "directory", is_text: false, bytes: 0 });
    return physical(buildFileTree([...files, ...roots], mdxEnabled));
  }, [view, files, showResources, mdxEnabled, standaloneMdx]);
  const data = useMemo(() => {
    if (view === "files") return fileData;
    if (!mdxEnabled) return outlineData;
    function section(
      id: string,
      name: string,
      children: TreeItem[],
      path?: string,
      count?: number,
    ): TreeItem {
      return { id: "section:" + id, name, children, directory: true, path, count };
    }
    const indexed = new Set(entries.map((e) => e.path));
    const list = (
      test: (path: string) => boolean,
      label: (path: string) => string = (p) => p,
    ) =>
      files
        .filter(
          (f) => f.kind !== "directory" && !indexed.has(f.path) && test(f.path),
        )
        .map(({ path }) => ({
          id: path,
          path,
          name: label(path),
          exists: true,
          directory: false,
        }));
    const fragments = list(
      (p) => /\.mdx$/i.test(p) && (standaloneMdx || p.startsWith("markdown/")),
      (p) => (standaloneMdx ? p : p.replace(/^markdown\//, "")),
    );
    const modules = standaloneMdx
      ? list((p) => /\.(?:[jt]sx?|mjs|json|css)$/.test(p))
      : (fileData.find((item) => item.path === "mdx")?.children ?? []);
    const moduleCount = files.filter(
      (f) =>
        f.kind !== "directory" &&
        (standaloneMdx
          ? !indexed.has(f.path) && /\.(?:[jt]sx?|mjs|json|css)$/.test(f.path)
          : f.path.startsWith("mdx/")),
    ).length;
    const legacyFiles = legacy
      ? files.filter(
          (f) =>
            f.kind !== "directory" &&
            !indexed.has(f.path) &&
            legacyModule.test(f.path),
        )
      : [];
    const buildSubTree = (nodes: FileNode[]): TreeItem[] =>
      nodes.map((node) => ({
        id: node.directory ? "legacy:" + node.path : node.path,
        name: node.name,
        path: node.path,
        directory: node.directory,
        exists: !node.directory,
        ...(node.directory ? { children: buildSubTree(node.children) } : {}),
      }));
    const old = legacyFiles.length
      ? buildSubTree(buildFileTree(legacyFiles, false))
      : [];
    return [
      section(
        "read",
        standaloneMdx ? t("入口与关联文件") : t("阅读目录"),
        outlineData,
        undefined,
        entries.length,
      ),
      ...(!standaloneMdx || fragments.length
        ? [section("parts", t("复用片段"), fragments, undefined, fragments.length)]
        : []),
      ...(!standaloneMdx || moduleCount
        ? [
            section(
              "modules",
              t("组件与模块"),
              modules,
              standaloneMdx ? undefined : "mdx",
              moduleCount,
            ),
          ]
        : []),
      ...(old.length
        ? [section("legacy", t("待迁移旧脚本"), old, undefined, legacyFiles.length)]
        : []),
    ];
  }, [
    view,
    fileData,
    outlineData,
    mdxEnabled,
    entries,
    files,
    legacy,
    standaloneMdx,
  ]);
  const selection = useMemo(() => {
    if (view !== "files" || !fileSelection) return undefined;
    const states = new Map<string, { checked: boolean; mixed: boolean }>();
    function collect(
      item: TreeItem,
    ): { checked: boolean; mixed: boolean } | undefined {
      const children =
        item.children?.map(collect).filter((state) => state !== undefined) ??
        [];
      if (!children.length && !item.exists) return undefined;
      const checked = children.length
        ? children.every((child) => child.checked)
        : fileSelection!.has(item.id);
      const state = {
        checked,
        mixed:
          !checked && children.some((child) => child.checked || child.mixed),
      };
      states.set(item.id, state);
      return state;
    }
    data.forEach(collect);
    return states;
  }, [view, data, fileSelection]);
  const selectedPaths = fileSelection
    ? [...fileSelection].filter((id) => selection?.get(id)?.checked)
    : [];
  const deletableSelection = selectedPaths.filter(canDeleteProjectPath);
  function toggleSelection(item: TreeItem) {
    if (!fileSelection || !selection) return;
    const next = new Set(fileSelection);
    const checked = !selection.get(item.id)?.checked;
    function change(item: TreeItem) {
      const children =
        item.children?.filter((child) => selection!.has(child.id)) ?? [];
      if (children.length) children.forEach(change);
      else if (item.exists) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
    }
    change(item);
    onFileSelection?.(next);
  }
  const indexedId =
    entries.find((e) => e.id === selectedEntryId && e.path === selected)?.id ??
    entries.find((e) => e.path === selected)?.id;
  const logical =
    mdxEnabled &&
    !!selected &&
    (standaloneMdx ||
      selected.startsWith("mdx/") ||
      /^markdown\/.+\.mdx$/.test(selected) ||
      (legacy && legacyModule.test(selected)));
  const selectedId =
    view === "files"
      ? selected
      : (indexedId ?? (logical ? selected : undefined));
  useEffect(() => {
    const api = tree.current;
    if (!selectedId || !api || !mdxEnabled) return;
    api.openParents(selectedId);
    const frame = requestAnimationFrame(() => {
      api.select(selectedId, { focus: false });
      void api.scrollTo(selectedId, "auto");
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId, data, query, view, mdxEnabled]);
  const actions: TreeActions = {
    mdx: mdxEnabled,
    busy,
    upgrade:
      legacy && !readOnly ? () => onAction("mdx-upgrade", "") : undefined,
    resourceProject:
      view === "files" && showResources && !busy && !readOnly
        ? resourceProject
        : undefined,
    findPaths,
    findPath,
    selection,
    toggleSelection,
    menu: (item, x, y) =>
      setMenu({
        item,
        x: Math.min(x, window.innerWidth - 185),
        y: Math.min(y, window.innerHeight - 300),
      }),
  };
  return (
    <div className="project-tree" ref={host}>
      {mdxEnabled && view === "outline" && selected && !selectedId && (
        <button type="button" className="mdx-locate" onClick={onLocate} title={selected}>
          <span className="mdx-locate-path">{t("整体目录")} · {selected}</span>
          <span className="mdx-locate-go">{t("定位")}</span>
        </button>
      )}
      <Actions.Provider value={actions}>
        <Tree
          dndManager={dndManager}
          key={view}
          ref={tree}
          data={data}
          height={
            height -
            (mdxEnabled && view === "outline" && selected && !selectedId
              ? 30
              : 0)
          }
          width="100%"
          rowHeight={30}
          indent={16}
          padding={4}
          openByDefault
          disableMultiSelection
          disableEdit
          disableDrag={(data) =>
            busy || readOnly || view === "files" || !data.entry
          }
          selection={selectedId}
          aria-label={view === "files" ? t("工程文件管理器") : t("文稿目录树")}
          searchTerm={query}
          searchMatch={(node, query) =>
            node.data.name.toLowerCase().includes(query.toLowerCase())
          }
          disableDrop={({ parentNode, dragNodes }) =>
            busy ||
            readOnly ||
            view === "files" ||
            (mdxEnabled &&
              !parentNode?.data.entry &&
              parentNode?.id !== "section:read") ||
            (!!parentNode?.data.position &&
              parentNode.data.position.split(".").length +
                Math.max(...dragNodes.map((n) => maxDepth(n.data))) >
                MAX_OUTLINE_DEPTH)
          }
          onMove={({ dragIds, parentId, parentNode, index }) => {
            const siblings =
              parentNode?.children ?? tree.current?.root.children;
            if (dragIds[0])
              onMove(
                dragIds[0],
                parentId === "section:read" ? null : parentId,
                siblings?.[index]?.data.entry?.id ?? null,
              );
          }}
          onActivate={(node) => {
            if (busy) return;
            if (selection?.has(node.data.id)) toggleSelection(node.data);
            else if (node.data.path && !node.data.directory)
              onOpen(node.data.path, node.data.entry?.id);
            else node.toggle();
          }}
        >
          {Row}
        </Tree>
      </Actions.Provider>
      {!data.length && (
        <p className="outline-hint">
          {view === "outline"
            ? t("暂无文稿。点击 + 新建文稿。")
            : t("暂无文件。")}
        </p>
      )}
      {menu && (
        <>
          <button
            className="menu-dismiss"
            aria-label={t("关闭目录菜单")}
            onClick={() => setMenu(null)}
          />
          <div
            className="entry-menu project-context-menu"
            role="menu"
            style={{
              left: menu.x,
              top: menu.y,
              maxHeight: window.innerHeight - menu.y - 8,
              overflowY: "auto",
            }}
          >
            {selectedPaths.length &&
            (selection?.get(menu.item.id)?.checked ||
              selection?.get(menu.item.id)?.mixed) ? (
              <button
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setMenu(null);
                  onExtractSelection?.(selectedPaths);
                }}
              >
                {t("提取所选项（{0}）", selectedPaths.length)}
              </button>
            ) : null}
            {!!deletableSelection.length &&
              (selection?.get(menu.item.id)?.checked ||
                selection?.get(menu.item.id)?.mixed) && (
                <button
                  role="menuitem"
                  className="danger-text"
                  disabled={busy || readOnly}
                  onClick={() => {
                    setMenu(null);
                    onDeleteSelection?.(deletableSelection);
                  }}
                >
                  {t("删除所选项（{0}）", deletableSelection.length)}
                </button>
              )}
            {(menu.item.id === "section:read"
              ? [["group", t("新建分组")]]
              : menu.item.id === "section:parts"
                ? [["mdx-fragment", t("新建复用片段")]]
                : menu.item.id === "section:legacy"
                  ? [["mdx-upgrade", t("升级为 mdk.mdx@2 并整理目录")]]
                  : view === "outline" && menu.item.entry
                    ? [
                        ...(menu.item.path
                          ? [["open-side", t("在旁侧打开")]]
                          : []),
                        ["child", t("新建子文稿")],
                        ["group", t("新建分组")],
                        ["rename", t("重命名")],
                        ...(splitByHeading && menu.item.path
                          ? [["split-by-heading", t("按标题拆分")]]
                          : []),
                        ["up", t("上移")],
                        ["down", t("下移")],
                        ["indent", t("增加层级")],
                        ["outdent", t("减少层级")],
                        ...(menu.item.path
                          ? [["delete-document", t("删除文稿")]]
                          : []),
                        ["delete", t("删除目录项")],
                      ]
                    : [
                        ...(mdxEnabled &&
                        !standaloneMdx &&
                        menu.item.path &&
                        (menu.item.path === "mdx" ||
                          menu.item.path.startsWith("mdx/"))
                          ? legacy
                            ? [["mdx-upgrade", t("升级为 mdk.mdx@2 并整理目录")]]
                            : [
                                ...(menu.item.directory
                                  ? [
                                      ["mdx-component", t("新建组件")],
                                      ["mdx-script", t("新建脚本")],
                                      ["mdx-style", t("新建样式")],
                                      ["mdx-import", t("导入模块")],
                                      ...(menu.item.path !== "mdx"
                                        ? [["mdx-folder", t("新建文件夹")]]
                                        : []),
                                    ]
                                  : []),
                                ...(!mdxFolders.includes(menu.item.path)
                                  ? [["mdx-move", t("重命名或移动")]]
                                  : []),
                                ...(menu.item.directory &&
                                files.some((f) =>
                                  f.path.startsWith(menu.item.path + "/"),
                                )
                                  ? [["extract-file", t("提取目录")]]
                                  : []),
                              ]
                          : []),
                        ...(!menu.item.directory
                          ? [["open-side", t("在旁侧打开")]]
                          : []),
                        ...(showResources &&
                        menu.item.path &&
                        !isResourcePath(menu.item.path) &&
                        !menu.item.directory
                          ? [["extract-file", t("提取文件")]]
                          : []),
                        ...(!menu.item.directory &&
                        menu.item.path?.startsWith("markdown/") &&
                        (menu.item.path.endsWith(".md") ||
                          (mdxEnabled && menu.item.path.endsWith(".mdx")))
                          ? [
                              [
                                "index",
                                entries.some(
                                  (entry) => entry.path === menu.item.path,
                                )
                                  ? t("新增目录引用")
                                  : t("加入文稿目录"),
                              ],
                            ]
                          : []),
                        ...(showResources &&
                        menu.item.path &&
                        isResourcePath(menu.item.path)
                          ? [
                              ...(menu.item.directory
                                ? [
                                    ["new-folder", t("新建文件夹")],
                                    ["import-files", t("导入资源文件")],
                                    ["import-folders", t("导入资源文件夹")],
                                  ]
                                : []),
                              [
                                "extract-resources",
                                menu.item.directory
                                  ? t("提取资源目录")
                                  : t("提取资源文件"),
                              ],
                              ...(!isFixedResourceFolder(menu.item.path)
                                ? [["rename", t("重命名")]]
                                : []),
                            ]
                          : []),
                        ...(showResources &&
                        menu.item.path &&
                        !(mdxEnabled && mdxFolders.includes(menu.item.path)) &&
                        canDeleteProjectPath(menu.item.path)
                          ? [["delete-file", t("删除")]]
                          : []),
                      ]
            ).map(([action, label]) => (
              <button
                key={action}
                role="menuitem"
                disabled={
                  busy ||
                  (readOnly &&
                    action !== "open-side" &&
                    action !== "extract-resources" &&
                    action !== "extract-file")
                }
                className={action.startsWith("delete") ? "danger-text" : ""}
                onClick={() => {
                  setMenu(null);
                  onAction(
                    action as TreeAction,
                    menu.item.path ?? "",
                    menu.item.entry,
                  );
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
});
function maxDepth(item: TreeItem): number {
  return 1 + Math.max(0, ...(item.children ?? []).map(maxDepth));
}
