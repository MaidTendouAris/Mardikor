# Mardikor MDX 完全体适配：权限层级、分层信任与 MDK 工程架构规划

规划日期：2026-12-14 · 状态：桌面端及 CLI 分阶段实现记录（开发版）

> 本文承接 [MDX 桌面端集成提案](<MDX Desktop Integration Proposal.md>)（首版 `mdk.mdx@1` 静态预览 + 投影沙箱）与 [MDK 文件格式规范 v2](<MDK Format Specification v2.md>)，面向 Mardikor **最终完整适配 MDX 全部能力**的长期目标，系统规划：
> 1. **L1–L4 权限层级与分层信任模型**（打破当前单文件 / 4 项白名单 / 投影沙箱限制）；
> 2. **MDK 对 MDX 工程结构的原生适配**（彻底将 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` / 离线依赖从 `markdown/` 中剥离）；
> 3. **前端界面与左侧目录体系重构**（解决编辑 `.tsx` / `.jsx` 等组件时左侧文稿目录无命中项、缺乏组件视图与双向联动的问题）。

---

## 1. 背景与当前限制诊断

首版 `mdk.mdx@1` 实现了安全静态预览与受限投影沙箱，但在向“完整 MDX 能力”演进时，暴露出三类结构性瓶颈：

| 维度 | 首版实现现状 | 向完整 MDX 演进时的核心痛点 |
| --- | --- | --- |
| **运行权限与能力** | 仅 L1 静态 + L2 投影 Worker；仅允许 4 个内置裸模块名（`react`、`react/jsx-runtime`、`@theme/Tabs`、`@theme/TabItem`），无真实 DOM / 完整 CSS / Canvas / WebGL / WASM / 第三方 npm 包 / 可控联网 | 无法运行 ECharts、Three.js、Tailwind/UI 库、KaTeX、动态 `import()`、自定义 `remark`/`rehype` 插件及外部工程工具链 |
| **MDK 目录归属** | 现行 `allowedMdxModule()` 允许 `.tsx` / `.jsx` / `.ts` / `.js` 分散存放在 `markdown/` 与 `resources/` 下（例如 `markdown/components/*.tsx`、`resources/other/mdx/*.ts`） | 代码与正文混杂、与普通媒体附件混杂；难以做独立代码校验、依赖打包、安全哈希计算与权限审计 |
| **前端目录与编辑体验** | 左侧「文稿目录（`outline`）」只渲染 `contents.toml` 中的阅读节点；「整体目录（`files`）」将所有控制文件、正文与资源平铺混合；编辑 `.tsx` / `.jsx` 时大纲空白且 `ProjectTree` 无专属图标与分组 | 打开或跳转编辑 `.tsx` / `.jsx` 组件时，**左侧「文稿目录」完全无命中高亮项**，找不到同级组件，也看不到组件被哪些 `.mdx` 引用 |

---

## 2. L1–L4 权限层级规划

MDX 编译产物本质上是标准 JavaScript（ESM）模块，因此其能力边界由**编译器 + 运行时宿主权限**决定。规划采用 **L1 → L4 四级渐进权限阶梯**，严守「默认安全、按需升级、Web 能力与系统权限严格分层」原则：

### 2.1 四级权限总览矩阵

| 权限等级 | 名称 | 执行环境与隔离机制 | 解锁的核心 MDX 能力 | 禁止 / 隔离边界 |
| --- | --- | --- | --- | --- |
| **L1** | **安全静态层**<br>（Static Safe，默认） | 纯 AST 静态解析，**零 JS 执行** | MDX 3 + GFM + Frontmatter、内置白名单静态组件（`@theme/Tabs` / `TabItem` / `<details>`）、相对 `.mdx` 片段展开、静态锚点与出版基线 | 不执行任何 JS/TS、不加载外部资源、无动态表达式 |
| **L2** | **受限逻辑沙箱层**<br>（Isolated Logic） | 独立 Worker + 投影式不透明源 `iframe`（现行 0.5.0 沙箱演进） | 执行受控 React 19、本地 `mdx/components` 与 `mdx/lib` 模块、基础行内样式与几何 SVG、受控交互事件、硬性 CPU/节点/内存配额 | 无真实 DOM、无自由 CSS、无 Canvas/WebGL/WASM、无第三方 npm、无网络、无持久化存储、无宿主/Node 访问 |
| **L3** | **完整 Web 运行时层**<br>（Full Web Runtime） | 独立 Chromium 渲染沙箱（独立自定义协议 Origin + 专属 Electron `session` Partition；`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`）+ 内存打包器（esbuild） | **覆盖 99% 开源 MDX 生态**：真实 DOM / `ref` / Portal / Shadow DOM、完整 CSS / CSS Modules / Tailwind、Canvas 2D / WebGL / WebGPU / 完整 SVG / Web Audio / WASM / Web Worker、离线 npm 包（`mdx/vendor/` + Import Map）、动态 `import()`、多 JSX 运行时、内置精选 `remark`/`rehype` 插件、全局 `MDXProvider` 标签覆写；**子权限可独立开关（存储 / 联网 / 设备）** | **严禁暴露任何 Electron IPC、Node API、宿主机文件系统或跨工程数据** |
| **L4** | **完全开放工程层**<br>（Full Host / Toolchain） | 受托本地构建进程（Trusted Toolchain Subprocess）+ 隔离预览视图（不向页面直接裸露 `nodeIntegration`） | 接入用户本地工作区的真实 `package.json` / `node_modules`、自定义 Node 侧 `remark` / `rehype` / `recma` 插件、本地 Vite / Docusaurus / Astro / Next.js 构建链或本地 Dev Server、受控工作区文件读写 | 仅限显式授予「工作区级完全信任」的本地目录或工程；执行边界与外部命令调用须可见、可中止、留审计日志 |

### 2.2 L3 细粒度子权限（避免“一刀切”全开）

进入 L3 后，按能力风险拆分为 4 个独立子权限开关（默认仅启用 `L3-Core`）：

1. **`L3-Core`（离线完整 Web，L3 默认开启）**\
   开放真实 DOM、完整 CSS、Canvas/WebGL/WebGPU、完整 SVG、WASM、Web Worker、动态 `import()`、工程内 `mdx/vendor/` 离线依赖包与内置 `remark`/`rehype` 插件。**严格保持离线（CSP 拒绝外部网络）**，既满足绝大多数富交互 MDX 需求，又杜绝数据外传。
2. **`L3-Storage`（工程独立持久化存储，默认关闭）**\
   为当前工程分配专属 Electron Session Partition 的 `localStorage` / `IndexedDB` / `OPFS`，与宿主及其他工程完全隔离；支持一键查看占用与清空；MDKP 加密工程锁定或关闭时自动销毁。
3. **`L3-Network`（受控网络访问，默认关闭）**\
   允许 `fetch` / `WebSocket` / SSE / 远程图片与字体 / 远程 ESM CDN。支持两档粒度：
   - **域名白名单模式（推荐）**：仅放行用户批准的 HTTPS 域名（如 `api.example.com`、`esm.sh`）；
   - **完全 HTTPS 模式**：放行公开 HTTPS 请求。\
   无论哪一档，默认阻止 `http://` 明文请求及对 `localhost` / `127.0.0.1` / `::1` / RFC1918 内网地址的 SSRF 探测（除非用户显式为本地调试放行特定端口）。
4. **`L3-Device`（敏感浏览器设备 API，默认关闭）**\
   剪贴板读写、麦克风/摄像头、全屏、WebMIDI/WebUSB/WebSerial、外部协议跳转，统一通过 Electron `setPermissionRequestHandler` 逐项弹窗确认，禁止静默授权。

#### 桌面端隔离实现边界

L3 在专用无 preload 的 Chromium 子窗口运行。Electron 45 没有公开的 Session 销毁入口，锁定、关闭、撤销和熔断时立即终止 Worker、销毁窗口、清空输出、撤销协议和网络通道，随后异步清理非持久分区。每次解锁都使用新的随机分区。Core 仅使用临时存储。启用网络时仅接受 443 上的 HTTPS/WSS，按域名检查，代理拒绝含非公网地址的解析结果并固定连接到已检查的地址。不支持内网调试例外。设备权限仅按需确认支持的类别，其余拒绝。

当前版本提供 React JSX、KaTeX、highlight.js 高亮和构建时 Tailwind 工具类。为复用现有依赖并保持离线运行，`code_highlight` 启用 highlight.js，未接入 Shiki 主题。动态 PDF 入口仅打印当前运行文稿，整书出版、EPUB 和兼容副本遵守静态预检。页面可将首屏数据加载的 Promise 赋给 `window.mdxReady`。CLI 不启动浏览器。

#### L4 工作区实现边界

L4 仅绑定用户选定的本地目录，归档不能提供宿主命令或 Node 插件。目录级授权完成后仍需手动启动。内置构建以独立 Node 子进程处理编辑缓冲、工作区依赖和 `package.json` 的 `mardikor.remarkPlugins`、`rehypePlugins`、`recmaPlugins`。选择开发服务时，以当前工作区为工作目录，核对清单摘要后调用用户选定的 npm 脚本，允许站点框架处理自己的配置。开发服务窗口使用独立临时分区，只接入已指定的 `127.0.0.1` 端口及对应 WebSocket，避免放宽 L3 的内网限制。两类预览窗口都不加载宿主 preload。

宿主以真实路径校验入口、配置、显式插件以及浏览器依赖。Node 插件和脚本本身以当前账户运行，具有完整主机权限。视图展示命令、进程资源和输出，用户配置目录的 `mdx-build.jsonl` 记录启动、清单摘要、进程号、终止和退出事件，不记录源码缓冲。关闭工作区、降级和撤销会结束受管进程树。独立于该进程树自行驻留的服务不受此控制。具体配置见[用户指南](USER_GUIDE.md#l4-本地工作区)。

### 2.3 打破当前单文件与白名单限制的关键机制

| 打破的旧限制 | 新架构实现机制 |
| --- | --- |
| **4 项裸模块白名单限制** | 引入工程内 **`mdx/import-map.json`** + **`mdx/vendor/`**（离线预构建 ESM 依赖），支持任意第三方库（如 `echarts`、`three`、`katex`、`lucide-react`）；L4 进一步直接解析工作区 `node_modules` |
| **单文件 / 无样式 / 无非 JS 导入** | 主进程/Worker 内置 **esbuild 内存打包管线**（虚拟文件系统插件直接从内存快照/MDK 流读取），支持 `.mdx`、`.tsx`、`.jsx`、`.ts`、`.js`、`.css`、`.module.css`、`.json`、`.svg?react`、`.wasm` 及动态 `import()` 分块 |
| **硬编码扩展名与相对路径** | 支持内置路径别名（`@components/*` → `mdx/components/*`，`@lib/*` → `mdx/lib/*`，`@styles/*` → `mdx/styles/*`）与无后缀解析（按 `.tsx` → `.ts` → `.jsx` → `.js` → `.mdx` 顺序确定性解析，拒绝越界） |
| **固定编译插件链** | 在 L3 提供内置精选插件声明表（如 `remark-math` + `rehype-katex`、`shiki` 代码高亮、`remark-directive` 等），由工程声明按需启用；L4 支持加载本地工作区自定义插件 |
| **65 模块 / 8 层 / 8 MiB 硬锁死** | L1/L2 保留严格静态配额作为安全基线；L3/L4 转为**可配置的软预算 + 实时内存/CPU 熔断保护**（单任务超时、内存水位告警与一键强制停止预览进程），不再因引入一个大型可视化库（如 Three.js / ECharts）直接报错拒载 |

---

## 3. 分层信任模型（Tiered Trust Model）

### 3.1 安全铁律（承接 MDK v2 §15）

1. **包内永不自授权**：`.mdk` 内的 `mdk.toml` 或 `mdx/mdx.config.toml` **只能声明“需要什么能力”（Requirement Declaration）**，绝对不能保存“已授权 / 自动信任”标志。
2. **默认降级打开**：任何未建立本机信任记录的 `.mdk` 或独立 `.mdx`，打开时一律默认进入 **L1 安全静态预览**。旧版全局交互偏好不构成授权，不能让未信任来源自动进入 L2、L3 或 L4。
3. **信任仅存本机**：信任记录保存在本机用户配置目录（如 `AppState` 下的独立 `trust-store.json`），不写入工程文件、不随导出或同步泄露。

### 3.2 信任绑定键与防篡改失效机制

为防止“先发干净文件骗取信任，再用同名同 `project_id` 恶意文件替换”的供应链攻击，信任记录按来源绑定复合指纹：

| 来源类型 | 信任绑定键 | 防篡改重验策略 |
| --- | --- | --- |
| **`.mdk` 工程文件** | `(project_id, 规范化真实路径, executable_digest)` | `executable_digest` 为工程内所有 `.mdx` 与 `mdx/` 下全部脚本/样式/import-map 的排序 SHA-256 摘要。**本窗口内由用户主动保存修改时**，自动更新该工程已授权的摘要；若**外部进程/新副本改变了摘要**，对 **L3-Network / L4** 自动撤销高危授权并降级回 L1 提示复核，对 **L3-Core** 提示“工程可执行代码已在外部变更，是否继续信任” |
| **独立 `.mdx` / 目录工作区** | `规范化真实目录路径（解析符号链接后）` | 类似 VS Code Workspace Trust：授权作用于选定根目录及其子目录；若发生符号链接逃逸到根外，直接阻断 |

### 3.3 信任生命周期与授权交互流程

- **信任时长选项**：
  - **仅本次会话（Session Only）**：关闭窗口或重启应用后自动失效（适合临时查看他人发来的交互文档）。
  - **记住此工程 / 目录（Persistent）**：写入本机信任库，可随时在顶栏盾牌或「应用设置 → 信任与沙箱」中查看、降级或撤销。
- **授权提示信息必须透明**：\
  当工程声明了高于当前运行等级的能力（例如声明需要 `L3-Core` + `L3-Network`）时，在预览顶栏展示非侵入式提示条，点击「查看权限并授权」弹出摘要卡片，明确列出：
  1. 工程请求的权限等级与子权限（例如：`完整 Web 渲染`、`访问域名 api.weather.gov`）；
  2. 工程实际包含的可执行资产统计（如：`6 个 TSX/JSX 组件`、`2 个离线依赖包（echarts, katex）`、`1 份自定义样式`）；
  3. 允许用户**部分授予**（例如只开 `L3-Core`，拒绝 `L3-Network`）或维持 L1/L2。
- **与 MDKP 加密工程联动**：按保护规范 §10，受保护工程仅接受会话授权，禁用持久存储。\
  受 MDKP 保护的工程在 L3 运行时，其内存打包产物、Session Partition、Storage 与临时解码缓存必须绑定会话生命周期；锁定或关闭工程时立刻销毁对应 Partition 与内存缓存，禁止在磁盘留下明文组件源码或预览缓存。

---

## 4. MDK 对 MDX 的工程结构适配（规范修订规划）

为彻底解决 `.tsx` / `.jsx` / `.ts` / `.js` 分散在 `markdown/` 与 `resources/other/` 下的问题，同时严格遵守 MDK v2 `format_version = 2` 与未知数据保留原则，规划引入 **标准 `mdx/` 顶级目录** 与 **`mdk.mdx@2` 能力声明**。

### 4.0 版本边界与实现约定

MDK v2 §9、§13.1 和首版集成提案 §6.1 的显式相对路径是 `mdk.mdx@1` 的互操作基线。新增的别名和省略后缀属于 `mdk.mdx@2` 扩展及本机工作区。静态展开仍只读取默认导入的 MDX 正文，脚本仅作静态分析。无声明的同名目录按 §13.2 作为不透明持久数据保留，不能赋予其可执行身份。升级遇到无法安全整理的其他附件或无法确定的动态路径时拒绝提交，保留原包。若已有未声明的同名模块、样式或配置，不能在迁移中隐式激活，须先核对冲突。未知文件参与摘要，保留原始字节，不提供给打包器执行。迁移备份直接复制原始容器，已有同名备份时停止。

CLI 使用 `mdx-plan` 查看映射，`mdx-upgrade --if-revision` 迁移并备份，`mdx-move --if-revision` 同步更新引用。兼容转换在报告列出将剔除的执行区，普通保存和基础交付保持持久数据。

### 4.1 标准化 `.mdk` 工程目录结构

```text
project.mdk                         # 仍为标准无压缩 STORE ZIP（format_version = 2）
├── mimetype                        # 物理首项（不变）
├── mdk.toml                        # 物理第二项；声明 mdk.mdx@2 及能力需求
├── contents.toml                   # 正文登记与阅读目录（仅登记 markdown/ 下的 .md / .mdx）
├── settings.toml                   # 可选，展示设置
├── publication.toml                # 可选，出版预设
├── markdown/                       # 【严格净化】仅存放正文文稿（.md、.mdx）及复用的 .mdx 片段
│   ├── 01-intro.mdx
│   ├── 02-appendix.md
│   └── parts/
│       └── _callout.mdx            # 未编排的复用 MDX 片段（仍属文稿）
├── mdx/                            # 【新增标准命名空间】所有 MDX 代码、样式与依赖资产
│   ├── mdx.config.toml             # 可选：JSX 运行时、路径别名、插件声明、能力需求说明
│   ├── import-map.json             # 可选：离线第三方依赖裸包名 -> ./vendor/... 映射
│   ├── components/                 # React/JSX/TSX 组件源码（允许自由建子目录）
│   │   ├── InteractiveLab.tsx
│   │   └── FormSandbox.jsx
│   ├── lib/                        # 纯逻辑脚本、Hooks、静态数据模块（.ts / .js / .json）
│   │   ├── math-utils.ts
│   │   └── dataset.js
│   ├── styles/                     # 样式表（.css / .module.css）
│   │   └── theme.css
│   └── vendor/                     # 离线自包含的预构建 ESM 依赖包（支持离线完整分发）
│       ├── echarts.mjs
│       └── katex/
├── resources/                      # 【回归纯净】静态媒体与普通附件（image/ video/ audio/ font/ other/）
├── meta/                           # 持久扩展资料（不变）
└── state/                          # 可重建应用状态（不变；禁止被 mdx/ 或 markdown/ 导入）
```

### 4.2 各目录职责边界

| 目录 | 允许文件类型 | 是否可被 `contents.toml` 编排 | 是否参与基础交付 | 变更要点 |
| --- | --- | --- | --- | --- |
| `markdown/` | 仅 `.md`、`.mdx`（含复用片段 `.mdx`） | 是（`.md` / `.mdx`） | 是 | **禁止**在 `mdk.mdx@2` 中继续存放 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` |
| `mdx/components/` | `.tsx`、`.jsx`（及同目录配套 `.module.css`） | 否（代码组件不是阅读章节） | 是（作为 MDX 工程资产） | 新增组件默认落地于此 |
| `mdx/lib/` | `.ts`、`.js`、`.mjs`、`.json` | 否 | 是 | 工具、Hooks、数据结构统一归口 |
| `mdx/styles/` | `.css`、`.module.css` | 否 | 是 | 组件与文稿样式归口 |
| `mdx/vendor/` | 预构建 `.js` / `.mjs` / `.css` / `.wasm` / `.json` | 否 | 是 | 解决第三方 npm 包在 `.mdk` 中的离线自包含问题 |
| `resources/` | 图片、音视频、字体、PDF 等静态媒体与普通附件 | 否 | 是 | 不再承担存放 `.ts` / `.js` 脚本的职责 |

### 4.3 能力声明与 `mdk.toml` / `mdx/mdx.config.toml` 设计

保持 `format_version = 2` 不变，仅限 `mode = "default"`（`00` 通用模式）启用；`book`（`01`）与 `comic`（`02`）继续禁止启用 MDX 正文与 `mdx/` 资产区。

```toml
# mdk.toml
format_version = 2
project_id = "6ab75b43-a5cc-40de-9495-7b73a63f1984"
mode = "default"

[features]
required = ["mdk.mdx@2"]

[extensions."mdk.mdx"]
# 仅作声明，不构成自动授权！宿主据此向用户展示权限申请摘要
recommended_level = "L3"
requested_capabilities = ["core", "storage"]
requested_network_hosts = []
```

```toml
# mdx/mdx.config.toml（可选，全部字段均有安全默认值）
jsx_runtime = "react"                 # 默认 react；未来可扩展 preact / vue / solid
import_map = "mdx/import-map.json"    # 可选，声明离线 vendor 映射
global_styles = ["mdx/styles/theme.css"]
provider_components = "mdx/components/MdxComponents.tsx"  # 可选：全局 MDXProvider 覆写映射

[aliases]
# 内置默认别名（不可指向 state/ 或包外）
"@components" = "mdx/components"
"@lib" = "mdx/lib"
"@styles" = "mdx/styles"
"@parts" = "markdown/parts"

[plugins]
# 仅限 L3 内置受控插件开关；自定义本地插件路径仅 L4 生效
math = true                           # remark-math + rehype-katex
code_highlight = true                 # 桌面端内置 highlight.js
directive = false                     # remark-directive
```

### 4.4 `mdk.mdx@1` 向后兼容与平滑迁移策略

- **读取兼容**：对于已有的 `mdk.mdx@1` 工程（如 `Mardikor-0.5.0-MDX上限与沙箱安全测试.mdk` 中位于 `markdown/components/` 和 `resources/other/mdx/` 的脚本），读取器继续按 v1 规则兼容解析，不破坏历史文件。
- **新建拦截**：在任何 MDX 工程中，应用内「新建组件 / 新建脚本 / 新建样式」或「导入组件文件」**一律写入 `mdx/` 对应子目录**，不再向 `markdown/` 或 `resources/other/` 写入代码文件。
- **一键迁移工具**：检测到 `mdk.mdx@1` 工程在 `markdown/` 或 `resources/` 下存在 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` 时，提供「升级为 `mdk.mdx@2` 并整理目录」向导：
  1. 预览迁移映射表（例如 `markdown/components/InteractiveLab.tsx` → `mdx/components/InteractiveLab.tsx`，`resources/other/mdx/math-utils.ts` → `mdx/lib/math-utils.ts`）；
  2. 基于 AST 精确重写所有 `.mdx` 及模块内部的相对 `import` 路径（保留代码块与注释原样）；
  3. 原子提交并更新 `mdk.toml` 能力声明为 `mdk.mdx@2`（同时保留原件备份选项）。

### 4.5 出版与转换策略调整（兼容动态 MDX）

| 出版目标 | L1 纯静态文稿 | 含 L2/L3 动态组件的文稿 |
| --- | --- | --- |
| **PDF 出版** | 沿用现有纯静态展开管线 | 新增可选 **「运行态快照打印（Chromium `printToPDF`）」**（仅在用户已授权 L2/L3 时可用）：等待组件首屏渲染稳定（支持自定义就绪信号或超时阈值）后输出高保真 PDF，完整呈现 ECharts / Three.js / KaTeX / CSS；未授权时继续走静态预检阻断或显式有损占位 |
| **EPUB 出版** | 沿用现有纯静态展开管线 | EPUB 阅读器生态普遍不支持复杂 React/JS 运行，保持**静态展开 / 有损占位 / 可选组件静态截图降级**三种明确模式，不把无法运行的 React 源码直接塞进 EPUB |
| **Markdown 兼容 `.mdk` 副本** | 沿用现有静态转换 | 剔除 `mdx/` 执行区，按需生成源码占位或静态摘要说明，保留纯 `.md` + `resources/` |

---

## 5. 前端界面与左侧目录体系设计

本节直接针对现有代码结构（[Workspace.tsx](file:///d:/github/Mardikor/Mardikor-Desktop/src/views/Workspace.tsx)、[ProjectTree.tsx](file:///d:/github/Mardikor/Mardikor-Desktop/src/components/ProjectTree.tsx)、[editor-groups.ts](file:///d:/github/Mardikor/Mardikor-Desktop/src/services/editor-groups.ts)），彻底解决「编辑 `.tsx` / `.jsx` 时左侧文稿目录无命中项」及组件管理不便的问题。

### 5.1 左侧边栏：文稿目录改为“分节逻辑树”（核心改造）

**问题根源**：当前 `ProjectTree` 在 `view === "outline"` 时只把 `project.contents.entries` 塞进树中，导致编辑未编排 `.mdx` 片段或 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` 时，`selectedId` 找不到任何节点。

**设计方案**：
- 保留顶部双页签结构（`文稿目录` + `整体目录`），**不增加过多碎片页签**；
- 在**未启用 MDX 的普通工程**（`.md` / `book` / `comic`）中，`文稿目录` 保持完全原样，零回归影响；
- 在**启用 MDX 的通用工程**中，`文稿目录`（逻辑工作区视图）升级为 **可独立折叠的分节视图**，每个文件都能被唯一归类并精准高亮命中：

```text
[ 文稿目录 ]  [ 整体目录 ]
[ 🔍 筛选目录…（同时匹配章节、片段与组件） ]

▼ 阅读目录 (12)                        [+文稿] [+MX] [导入] [+分组]
  ├── 📄 00 · 测试总览                    1
  ├── 📄 01 · React 与本地模块能力        2
  └── ...

▼ 复用片段 (3)                         [+片段]
  └── 🧩 parts/_reusable-callout.mdx      (未编排)

▼ 组件与模块 (8)                       [+组件] [+脚本/样式] [导入]
  ├── 📁 components
  │   ├── ⚛️ InteractiveLab.tsx          ◄ 当前编辑中（精准高亮 + 自动展开滚动可见）
  │   └── ⚛️ FormSandbox.jsx
  ├── 📁 lib
  │   ├── 📘 math-utils.ts
  │   └── 📒 dataset.js
  ├── 📁 styles
  │   └── 🎨 theme.css
  ├── 📁 vendor
  │   └── 📦 echarts.mjs
  └── ⚙️ mdx.config.toml / import-map.json

▼ 待迁移旧脚本 (仅 mdk.mdx@1 遗留时显示)  [一键迁移到 mdx/]
  └── ⚠️ markdown/components/Legacy.tsx
```

**关键交互规则**：
1. **100% 命中高亮与自动定位**：
   - 选中 ID 计算统一覆盖 `阅读目录`（优先匹配 `entryId`，否则匹配 `path`）、`复用片段`（按 `path`）、`组件与模块`（按 `path`）与 `待迁移旧脚本`（按 `path`）。
   - 当用户从 MDX 预览点击跳转、Ctrl+点击 `import` 路径、或切换分栏聚焦到任意 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` / 片段时，对应分组若处于折叠状态则**自动展开并滚动定位到该节点**。
   - 若用户打开的是仅属于物理工程层的文件（如 `mdk.toml` 或 `resources/image/cover.svg`）而当前停留在 `文稿目录`，在树顶部显示一行轻量提示条：`当前文件位于「整体目录」：resources/image/cover.svg [定位]`，点击即可一键切到 `整体目录` 并高亮该文件。
2. **「整体目录（`files`）」视图同步优化**：
   - 在启用 MDX 的工程中，与现有 `resources/` 虚拟固定目录机制一致，为 `mdx/` 及其推荐子目录（`mdx/components`、`mdx/lib`、`mdx/styles`、`mdx/vendor`）提供清晰展示与右键菜单（新建组件、新建文件夹、导入模块、重命名、删除、提取）。
   - 顶层目录按逻辑阅读顺序置顶排序：`markdown/` → `mdx/` → `resources/` → `meta/` → 控制文件（`mdk.toml` 等）。

### 5.2 文件类型与图标体系扩展

扩展 [editor-groups.ts](file:///d:/github/Mardikor/Mardikor-Desktop/src/services/editor-groups.ts) 中的 `editorFileKind()` 与 [ProjectTree.tsx](file:///d:/github/Mardikor/Mardikor-Desktop/src/components/ProjectTree.tsx) 的图标映射：

| 文件类型 | 新增 `editorFileKind` | 侧边栏图标/徽标区分 | Monaco 语言模式 | 允许的顶栏视图 |
| --- | --- | --- | --- | --- |
| `.md` | `"markdown"` | Markdown 图标 | `markdown` | 源码 / 编辑 / 预览 / 阅读 |
| `.mdx` | `"mdx"` | **独立 MDX 图标/徽标**（与 `.md` 视觉区分） | `mdx` | 源码 / （编辑禁用）/ 预览 / 阅读 |
| `.tsx` / `.jsx` | `"mdx-component"` | 组件图标（如 `Atom` / `Component` + `TSX`/`JSX` 色标） | `typescript` / `javascript`（启用 JSX） | **源码**（+ 快捷「关联预览」按钮） |
| `.ts` / `.js` / `.mjs` | `"mdx-script"` | 脚本代码图标（`FileCode2` + `TS`/`JS` 色标） | `typescript` / `javascript` | **源码** |
| `.css` | `"mdx-style"` | 样式图标（`Palette` / `FileCode` + `CSS` 色标） | `css` | **源码** |
| `import-map.json` / `mdx.config.toml` | `"mdx-config"` | 配置齿轮文件图标（`FileCog`） | `json` / `toml` | **源码** |

### 5.3 左下「大纲区」在编辑组件时的语义切换

当前左下角 `HeadingOutline` 在编辑非 Markdown 文件时不可用。改造为按当前文件类型自动切换面板：
- 编辑 `.md` / `.mdx`：继续显示 **标题大纲**；
- 编辑 `.tsx` / `.jsx` / `.ts` / `.js` / `.css`：自动切换为 **「模块符号与引用」面板**：
  1. **导出符号（Exports）**：列出当前文件导出的组件名、函数、常量，点击定位到定义行；
  2. **被引用位置（Used By）**：列出所有 `import` 了当前模块的 `.mdx` 文稿或其他组件（如 `01-React与本地模块能力.mdx:6`），点击可**直接在旁侧打开该主稿的实时预览或跳转到导入行**！

### 5.4 组件编辑 ↔ 主稿实时热预览（旁侧联动）

作者编辑 `mdx/components/Chart.tsx` 时，最核心的诉求是立刻看到引用它的 `.mdx` 效果：
- **关联预览保持（Pinned Preview）**：在源码编辑 `.tsx` / `.jsx` / `.ts` / `.js` / `.css` 时，若旁侧分栏已打开引用了该模块的 `.mdx` 预览窗格，**缓冲区每次编辑（防抖后）自动触发旁侧 MDX 预览增量重编译与刷新**，无需先保存落盘、也无需切回 `.mdx` 文件。
- **一键打开关联主稿预览**：若当前只有单栏正在编辑组件，顶栏提供「预览引用文稿」按钮（单引用直接右分栏打开预览；多引用弹出下拉列表选择目标 `.mdx`）。

### 5.5 顶栏权限盾牌与信任管理 UI

- **权限状态胶囊（位于预览/编辑顶栏）**：
  - `🛡️ L1 安全静态`（中性灰/绿）
  - `🧪 L2 受限沙箱`（蓝）
  - `⚡ L3 完整 Web`（琥珀/青，若开启了联网则显示联网角标 `🌐`）
  - `🔓 L4 工程工具链`（橙色警示，明确提示当前处于完全信任模式）
- **点击胶囊展开权限浮层**：
  - 一键在 L1 / L2 / L3（已信任时）间切换；
  - 展示 L3 四个子权限开关（离线 Web / 独立存储 / 域名白名单联网 / 设备权限）；
  - 展示当前工程的依赖模块数、内存/耗时状态、及「强制停止运行 / 重置沙箱 / 撤销本工程信任」按钮。
- **引用完整性联动**：
  - 在侧边栏对 `mdx/` 下的组件、脚本、样式执行**重命名、移动、删除**时，复用并扩展现有 AST 引用维护机制：
    - 重命名/移动时自动改写所有引用方的相对路径或别名；
    - 删除前列出受影响的 `.mdx` 与组件列表，禁止静默破坏依赖。

---

## 6. 独立 `.mdx` 文件与目录工作区的对齐设计

独立打开磁盘上的 `.mdx` 文件（非 `.mdk` 工程）时，同步遵循同一套权限与界面心智：
1. **目录浏览**：当独立 `.mdx` 处于已授权根目录中，或存在相对导入的本地 `.mdx` 片段 / `.tsx` / `.jsx` / `.css` 时，左侧边栏展示「入口与关联文件」树（入口文稿 + 关联片段 + 关联组件模块），彻底消除独立文件编辑关联组件时无侧边栏定位的问题。
2. **L3 / L4 升级路径**：独立文件同样默认 L1；用户授予目录级信任后，可在 L3 运行该目录下的任意相对组件与本地样式，或在 L4 接入该目录所属的 `package.json` / `node_modules` / Vite 配置。

---

## 7. 分阶段实施与验收范围

以下四个里程碑分别验收。实现边界见 §2.2 和 §4.0。

| 阶段 | 核心交付范围 | 关键涉及模块（参考路径） | 验收标志 |
| --- | --- | --- | --- |
| **Phase 1**<br>MDK `mdx/` 结构 + 侧边栏与组件编辑体验 | 1. 引入 `mdx/` 目录规范、`mdk.mdx@2` 声明及 `@components` / `@lib` / `@styles` 别名解析（保留 `mdk.mdx@1` 读取兼容与一键迁移）<br>2. `ProjectTree` 分节视图（阅读目录 / 复用片段 / 组件与模块），彻底修复编辑 `.tsx`/`.jsx` 左侧无命中项<br>3. 新文件类型图标、Monaco TS/JSX/CSS 语言支持、左下「符号与反向引用」面板、组件修改旁侧热更新与重命名/删除引用维护 | `shared/mdk-v2.ts`、`shared/mdx-runtime.ts`、`shared/workspace.ts`、`electron/mdk.ts`、`src/services/editor-groups.ts`、`src/components/ProjectTree.tsx`、`src/views/Workspace.tsx` | 新建/导入组件均落入 `mdx/`；编辑任意 `.tsx`/`.jsx`/`.ts`/`.js`/`.css`/片段时左侧均有准确选中高亮与展开；修改组件时旁侧 `.mdx` 预览即时刷新 |
| **Phase 2**<br>分层信任库 + 权限 UI 闭环 | 1. 本机 `trust-store`（绑定 `project_id` + 路径 + `executable_digest`）与外部变更自动降级<br>2. 顶栏 L1–L4 权限状态胶囊、授权弹窗与「应用设置 → 信任管理」页<br>3. `mdk.toml` 声明解析（仅声明不授权）与 MDKP 锁定清理联动 | `electron/state.ts`、新增 `electron/mdx-trust.ts`、`shared/mdx-runtime.ts`、`src/views/MdxSettings.tsx`、顶栏权限组件 | 陌生工程始终默认 L1；授权后可记入会话或本机；外部篡改 `mdx/` 代码后高危信任自动失效并弹窗复核 |
| **Phase 3**<br>L3 完整 Web 运行时 + 离线依赖与动态 PDF | 1. 独立 Origin / Session Partition 的真浏览器沙箱预览（严格无 Node/IPC）<br>2. 内置 `esbuild` 内存打包管线 + `mdx/import-map.json` + `mdx/vendor/` 离线 npm 依赖 + CSS/Tailwind/Canvas/WebGL/WASM + 动态 `import()`<br>3. L3 子权限拦截器（离线默认、独立 Storage、域名白名单 Network、设备权限回调）<br>4. 可选 Chromium 运行态 PDF 出版路径 | 新增 `electron/mdx-bundler.ts`、`electron/mdx-session.ts`、`src/components/MdxWebRuntime.tsx`、`electron/publication.ts` | 在离线 `.mdk` 中运行 ECharts、Three.js、Tailwind CSS、KaTeX 与真实 DOM 交互组件；无联网授权时外连请求 100% 被拦截；可导出高保真动态 PDF |
| **Phase 4**<br>L4 本地工具链与开发者工作区模式 | 1. 工作区级 L4 信任与受托本地构建子进程<br>2. 支持解析本地 `node_modules`、自定义 Node `remark`/`rehype`/`recma` 插件与本地 Dev Server 接入<br>3. 进程审计日志、资源监控与一键终止 | 新增 `electron/mdx-toolchain.ts`、工作区信任管理与构建日志视图 | 授权后的本地 Docusaurus / Vite / 自定义插件 MDX 项目可在 Mardikor 中完整预览与协作编辑 |

---

### 7.1 可复跑的验收入口

在 `Mardikor-Desktop` 运行 `npm run lint`、`npm run build`、`npm test` 和 `npm run test:mdx`。构建会先执行 `npm run typecheck`，再生成前端、主进程、Worker 和 CLI，Electron 测试使用这些实际产物。

- `tests/mdx.test.ts`、`tests/mdx-web.test.ts`、`tests/mdx-tools.test.ts` 覆盖格式、迁移、引用、信任指纹、网络边界、内存打包与工作区约束。
- `scripts/smoke-mdx.ts` 检查正文、关联文件、缓冲刷新、L2、CLI 和三种工程模式。
- `scripts/smoke-mdx-web.ts` 用离线 ECharts、Three.js 和动态导入检查真实页面、CSS、WASM、Web Worker、Web Audio、网络拦截、运行态 PDF 和加密锁定。
- `scripts/smoke-mdx-local.ts` 生成临时工作区，验证插件输出、本地依赖、Vite 刷新、进程监控、撤销及端口释放。
- 可另跑 `npm run test:mdk-v2` 和 `npm run test:envelopes` 验证通用容器及保护流程。无头测试不覆盖不同显卡、实体设备、外部站点环境或安装包。

## 8. 给后续实现会话的约束备忘

1. **绝不破坏现有非 MDX 工程与 `format_version = 2` 容器要求**：所有条目仍须保持 STORE、前两项物理顺序不变；`book`/`comic` 模式不暴露 `mdx/` 与组件入口。
2. **绝不把信任或权限状态写入 `.mdk` 文件**：工程内只存“能力需求声明”，授权状态仅存本机。
3. **坚持渐进增强**：L1 静态校验与 CLI `validate` 必须持续独立工作，不依赖浏览器运行时；L3/L4 运行失败或超时时，始终可安全回退到 L1 静态预览且不丢失源码缓冲。
