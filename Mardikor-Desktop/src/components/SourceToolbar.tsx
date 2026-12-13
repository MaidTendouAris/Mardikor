import { useRibbonScroll } from "../services/use-ribbon-scroll";
import {
  Bold,
  Code,
  FileInput,
  FolderInput,
  Heading2,
  ImagePlus,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  SquareCode,
  Strikethrough,
  Table2,
  PanelsTopLeft,
  ListCollapse,
  Plus,
  Pencil,
  Star,
  ArrowLeft,
  ArrowRight,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { t } from "../../shared/i18n";
import type { MdxAction, TabRange } from "../../shared/mdx";
import type { SourceFormat } from "../services/source-format";

interface Props {
  disabled: boolean;
  mdx: boolean;
  stale: boolean;
  pending: boolean;
  groups?: TabRange[];
  cursor: { line: number; column: number; selected: boolean };
  onFormat: (action: SourceFormat) => void;
  onMdx: (action: MdxAction) => void;
  onImport: () => void;
}

export function SourceToolbar({
  disabled,
  mdx,
  stale,
  pending,
  groups,
  cursor,
  onFormat,
  onMdx,
  onImport,
}: Props) {
  const ribbonScroll = useRibbonScroll();
  // Monaco normalizes line endings. Compare positions, not raw source offsets.
  const compare = (p: TabRange["start"]) => cursor.line - p.line || cursor.column - p.column;
  const contains = (r: Pick<TabRange, "start" | "end">) => compare(r.start) >= 0 && compare(r.end) <= 0;
  const group = groups?.filter(contains).at(-1);
  const index = group?.items.findIndex(contains) ?? -1;
  const reason = disabled ? t("当前文稿只读或正在处理") : "";
  function mdxReason(action: MdxAction) {
    if (!mdx) return t("仅 MDX 文稿可用");
    if (reason) return reason;
    if (stale) return t("请先修复 MDX 源码错误");
    if (pending) return t("正在检查 MDX 源码");
    if (cursor.selected) return t("请先取消选区，使用单个插入点");
    if (["tabs", "details", "include"].includes(action)) return "";
    if (!group) return t("请将光标置于 Tabs 内");
    if (!group.items.length) return t("此标签组无法安全修改，请检查静态属性");
    if (action === "add") return "";
    if (index < 0) return t("请将光标置于 TabItem 内");
    if (action === "remove" && group.items.length === 1) return t("至少保留一个标签");
    if (action === "earlier" && index === 0) return t("已是首个标签");
    if (action === "later" && index === group.items.length - 1) return t("已是最后一个标签");
    return "";
  }
  const button = (
    label: string,
    Icon: LucideIcon,
    click: () => void,
    why = reason,
    action?: MdxAction,
  ) => (
    <button
      type="button"
      className="icon-button"
      data-mdx-action={action}
      aria-label={label}
      disabled={!!why}
      title={why ? label + " · " + why : label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={click}
    >
      <Icon size={16} />
    </button>
  );
  const tool = (action: SourceFormat, label: string, Icon: LucideIcon) =>
    button(label, Icon, () => onFormat(action));
  const component = (action: MdxAction, label: string, Icon: LucideIcon) =>
    button(label, Icon, () => onMdx(action), mdxReason(action), action);
  return (
    <div ref={ribbonScroll} className="rich-toolbar-container source-toolbar">
      <div className="format-toolbar markdown-ribbon" role="toolbar" aria-label={t("源码工具")}>
        <section className="ribbon-group">
          <div>
            {tool("heading", t("二级标题"), Heading2)}
            {tool("bold", t("加粗"), Bold)}
            {tool("italic", t("斜体"), Italic)}
            {tool("strike", t("删除线"), Strikethrough)}
            {tool("inline", t("行内代码"), Code)}
          </div>
          <small>{t("文本")}</small>
        </section>
        <section className="ribbon-group">
          <div>
            {tool("quote", t("引用"), Quote)}
            {tool("bullet", t("无序列表"), List)}
            {tool("ordered", t("有序列表"), ListOrdered)}
            {tool("task", t("任务列表"), ListChecks)}
            {tool("code", t("代码块"), SquareCode)}
          </div>
          <small>{t("段落")}</small>
        </section>
        <section className="ribbon-group">
          <div>
            {tool("link", t("链接"), Link)}
            {tool("image", t("图片"), ImagePlus)}
            {button(t("导入资源"), FolderInput, onImport)}
            {tool("table", t("表格"), Table2)}
            {tool("divider", t("分隔线"), Minus)}
          </div>
          <small>{t("插入")}</small>
        </section>
        <section className="ribbon-group">
          <div>
            {component("tabs", t("插入标签页"), PanelsTopLeft)}
            {component("details", t("插入折叠区"), ListCollapse)}
            {component("include", t("引用文稿"), FileInput)}
          </div>
          <small>{t("MDX 组件")}</small>
        </section>
        <section className="ribbon-group">
          <div>
            {component("add", t("添加标签"), Plus)}
            {component("rename", t("重命名标签"), Pencil)}
            {component("default", t("设为默认标签"), Star)}
            {component("earlier", t("标签前移"), ArrowLeft)}
            {component("later", t("标签后移"), ArrowRight)}
            {component("remove", t("删除标签"), Trash2)}
          </div>
          <small>{t("标签管理")}</small>
        </section>
      </div>
    </div>
  );
}
